import {
  ItemView,
  Keymap,
  MarkdownRenderer,
  Notice,
  setIcon,
  TFile,
  ViewStateResult,
  WorkspaceLeaf,
} from "obsidian";
import type ObsaudePlugin from "../main";
import { coalesce, keyToTmux, TmuxInput } from "../keys";
import { splitAttachments, withAttachments } from "../prompt";
import { BUILTIN_COMMANDS, filterCommands, SlashCommand, slashQuery } from "../slash";
import type { PaneState, SessionRecord } from "../sessions";
import { ChatItem, JsonlTailer, TranscriptModel } from "../transcript";

export const CHAT_VIEW = "obsaude-chat";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

interface ChatState {
  sessionId?: string;
}

interface PendingAttachment {
  /** Vault-relative path. */
  path: string;
  name: string;
}

/** Chat panel bound to one Claude Code session. */
export class ChatView extends ItemView {
  sessionId: string | null = null;
  private model = new TranscriptModel();
  private tailer: JsonlTailer | null = null;
  private rendered = new Map<string, { el: HTMLElement; sig: string }>();
  private pending: { text: string; el: HTMLElement }[] = [];
  private attachments: PendingAttachment[] = [];
  private paneState: PaneState = "unknown";
  private terminalOpen = false;
  private terminalAuto = false;
  private lastPaneCheck = 0;
  private initialLoad = true;
  private ticking = false;

  private headerEl!: HTMLElement;
  private messagesEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private terminalEl!: HTMLElement;
  private terminalPre!: HTMLElement;
  /** Serialises terminal input so keystrokes reach tmux in order. */
  private terminalInput: Promise<unknown> = Promise.resolve();
  private terminalQueue: TmuxInput[] = [];
  private terminalRefreshTimer = 0;
  private attachEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private suggestEl!: HTMLElement;
  /** Known slash commands (built-ins until Claude Code's own list has loaded). */
  private slashList: SlashCommand[] = BUILTIN_COMMANDS;
  private slashLoading = false;
  private suggestions: SlashCommand[] = [];
  private suggestIndex = 0;

  constructor(leaf: WorkspaceLeaf, private plugin: ObsaudePlugin) {
    super(leaf);
  }

  getViewType() {
    return CHAT_VIEW;
  }
  getIcon() {
    return "message-square";
  }
  getDisplayText() {
    const rec = this.session;
    return rec ? `Claude: ${rec.name}` : "Claude chat";
  }

  get session(): SessionRecord | undefined {
    return this.sessionId ? this.plugin.sessions.get(this.sessionId) : undefined;
  }

  getState(): Record<string, unknown> {
    return { sessionId: this.sessionId ?? undefined };
  }

  async setState(state: ChatState, result: ViewStateResult): Promise<void> {
    if (state?.sessionId && state.sessionId !== this.sessionId) this.bind(state.sessionId);
    await super.setState(state, result);
  }

  /** Switch the view to another session and reload its transcript. */
  bind(sessionId: string | null) {
    this.sessionId = sessionId;
    this.model = new TranscriptModel();
    this.tailer = null;
    this.rendered.clear();
    this.pending = [];
    this.initialLoad = true;
    this.terminalOpen = false;
    this.terminalAuto = false;
    if (this.messagesEl) {
      this.build();
      this.tick();
    }
    // Update the tab title.
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
  }

  async onOpen() {
    this.build();
    this.registerEvent(
      this.plugin.sessions.on("changed", () => {
        this.renderHeader();
        (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
      }),
    );
    this.registerInterval(window.setInterval(() => this.tick(), 700));
    this.tick();
  }

  // ---------------------------------------------------------------- layout

  private build() {
    const root = this.contentEl;
    root.empty();
    root.addClass("obsaude-chat");
    this.headerEl = root.createDiv("obsaude-chat-header");
    this.messagesEl = root.createDiv("obsaude-messages");
    this.messagesEl.on("click", "a.internal-link", (e, a) => {
      e.preventDefault();
      const href = a.getAttribute("data-href") || a.getAttribute("href") || "";
      this.app.workspace.openLinkText(href, "", Keymap.isModEvent(e) || "tab");
    });
    this.terminalEl = root.createDiv("obsaude-terminal");
    this.buildTerminal();
    this.statusEl = root.createDiv("obsaude-status");
    this.buildComposer(root.createDiv("obsaude-composer"));
    this.renderHeader();
    this.renderTerminalVisibility();
    if (!this.session) this.renderEmpty();
  }

  private renderHeader() {
    const h = this.headerEl;
    if (!h) return;
    h.empty();
    const select = h.createEl("select", { cls: "dropdown obsaude-session-select" });
    const sessions = this.plugin.sessions;
    select.createEl("option", { text: "— select session —", value: "" });
    for (const s of sessions.active) {
      select.createEl("option", { text: `${sessions.isAlive(s) ? "●" : "○"} ${s.name}`, value: s.id });
    }
    const cur = this.session;
    if (cur && cur.status === "archived") select.createEl("option", { text: `🗄 ${cur.name}`, value: cur.id });
    select.createEl("option", { text: "+ New session…", value: "__new__" });
    select.value = this.sessionId ?? "";
    select.addEventListener("change", () => {
      if (select.value === "__new__") {
        select.value = this.sessionId ?? "";
        this.plugin.promptNewSession((rec) => this.bind(rec.id));
      } else {
        this.bind(select.value || null);
      }
    });

    const btns = h.createDiv("obsaude-row-actions");
    const btn = (icon: string, label: string, fn: () => void, cls = "") => {
      const b = btns.createEl("button", { cls: `clickable-icon ${cls}`, attr: { "aria-label": label } });
      setIcon(b, icon);
      b.addEventListener("click", fn);
      return b;
    };
    if (!cur) return;
    const alive = sessions.isAlive(cur);
    if (!alive) btn("play", "Resume session", () => this.resume());
    btn("terminal", "Toggle terminal", () => {
      this.terminalOpen = !this.terminalOpen;
      this.terminalAuto = false;
      this.renderTerminalVisibility();
    }, this.terminalOpen ? "is-active" : "");
    btn("square", "Interrupt (Esc)", () => alive && sessions.interrupt(cur));
    if (cur.status === "active") btn("archive", "Close & archive", () => this.plugin.confirmArchive(cur));
    else if (cur.archiveNote) btn("file-text", "Open transcript note", () => this.app.workspace.openLinkText(cur.archiveNote!, "", true));
  }

  private renderEmpty() {
    const box = this.messagesEl.createDiv("obsaude-empty");
    box.createEl("p", { text: "Pick a session above or start a new one." });
    const b = box.createEl("button", { cls: "mod-cta", text: "New session" });
    b.addEventListener("click", () => this.plugin.promptNewSession((rec) => this.bind(rec.id)));
    for (const s of this.plugin.sessions.active) {
      const row = box.createEl("button", { cls: "obsaude-empty-session", text: s.name });
      row.addEventListener("click", () => this.bind(s.id));
    }
  }

  // ---------------------------------------------------------------- composer

  private buildComposer(el: HTMLElement) {
    this.attachEl = el.createDiv("obsaude-attachments");
    this.suggestEl = el.createDiv("obsaude-suggest");
    const row = el.createDiv("obsaude-input-row");
    this.inputEl = row.createEl("textarea", {
      cls: "obsaude-input",
      attr: { placeholder: "Message Claude…  (Enter to send, Shift+Enter for newline, paste/drop images)", rows: "3" },
    });
    this.inputEl.addEventListener("input", () => this.updateSuggestions());
    this.inputEl.addEventListener("blur", () => window.setTimeout(() => this.closeSuggestions(), 150));
    this.inputEl.addEventListener("keydown", (e) => {
      if (this.suggestions.length && this.onSuggestKey(e)) return;
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.send();
      }
    });
    this.inputEl.addEventListener("paste", (e) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) {
        e.preventDefault();
        this.addFiles(files);
      }
    });
    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      el.addClass("is-dragover");
    });
    el.addEventListener("dragleave", () => el.removeClass("is-dragover"));
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      el.removeClass("is-dragover");
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) return this.addFiles(files);
      // Files dragged from Obsidian's file explorer arrive as obsidian:// URLs or link text.
      const text = e.dataTransfer?.getData("text/plain") ?? "";
      for (const line of text.split("\n")) this.addVaultLink(line.trim());
    });

    const tools = row.createDiv("obsaude-input-tools");
    const fileInput = tools.createEl("input", { attr: { type: "file", multiple: "true" } });
    fileInput.style.display = "none";
    fileInput.addEventListener("change", () => {
      this.addFiles(Array.from(fileInput.files ?? []));
      fileInput.value = "";
    });
    const tool = (icon: string, label: string, fn: () => void) => {
      const b = tools.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(b, icon);
      b.addEventListener("click", fn);
    };
    tool("paperclip", "Attach files", () => fileInput.click());
    tool("file-plus", "Attach current note", () => {
      const f = this.app.workspace.getActiveFile();
      if (f) this.addAttachment({ path: f.path, name: f.name });
      else new Notice("No active note");
    });
    tool("send", "Send", () => this.send());
  }

  private addAttachment(a: PendingAttachment) {
    if (this.attachments.some((x) => x.path === a.path)) return;
    this.attachments.push(a);
    this.renderAttachments();
  }

  private addVaultLink(text: string) {
    if (!text) return;
    let path = text;
    const m = /^obsidian:\/\/open\?.*file=([^&]+)/.exec(text);
    if (m) path = decodeURIComponent(m[1]);
    path = path.replace(/^\[\[|\]\]$/g, "");
    const file =
      this.app.vault.getFileByPath(path) ??
      this.app.vault.getFileByPath(`${path}.md`) ??
      this.app.metadataCache.getFirstLinkpathDest(path, "");
    if (file) this.addAttachment({ path: file.path, name: file.name });
  }

  private async addFiles(files: File[]) {
    const folder = this.plugin.settings.attachmentFolder || "Claude/attachments";
    await this.plugin.ensureFolder(folder);
    for (const f of files) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const clean = (f.name || "pasted.png").replace(/[\\/:*?"<>|#^[\]]+/g, "_");
      let path = `${folder}/${stamp}-${clean}`;
      for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = `${folder}/${stamp}-${i}-${clean}`;
      try {
        const tf = await this.app.vault.createBinary(path, await f.arrayBuffer());
        this.addAttachment({ path: tf.path, name: f.name || tf.name });
      } catch (e) {
        new Notice(`Could not save attachment: ${(e as Error).message}`);
      }
    }
  }

  private renderAttachments() {
    const el = this.attachEl;
    el.empty();
    for (const a of this.attachments) {
      const chip = el.createDiv("obsaude-chip");
      if (IMAGE_EXT.test(a.path)) {
        const f = this.app.vault.getFileByPath(a.path);
        if (f) chip.createEl("img", { attr: { src: this.app.vault.getResourcePath(f) } });
      } else {
        setIcon(chip.createSpan(), "file");
      }
      chip.createSpan({ text: a.name });
      const x = chip.createSpan({ cls: "obsaude-chip-x" });
      setIcon(x, "x");
      x.addEventListener("click", () => {
        this.attachments = this.attachments.filter((b) => b !== a);
        this.renderAttachments();
      });
    }
  }

  async send(textOverride?: string) {
    const rec = this.session;
    if (!rec) {
      new Notice("Select or start a session first.");
      return;
    }
    const raw = textOverride ?? this.inputEl.value;
    if (!raw.trim() && !this.attachments.length) return;
    const message = withAttachments(raw.trim() || "See attached.", this.attachments.map((a) => this.plugin.absPath(a.path)));
    this.inputEl.value = "";
    this.closeSuggestions();
    this.attachments = [];
    this.renderAttachments();
    const el = this.renderUser(this.messagesEl, message, [], true);
    this.pending.push({ text: message, el });
    this.scrollToBottom(true);
    try {
      await this.plugin.sessions.send(rec, message);
    } catch (e) {
      el.addClass("is-error");
      new Notice(`Sending failed: ${(e as Error).message}`);
    }
  }

  // ---------------------------------------------------------------- slash command suggestions

  private updateSuggestions() {
    const q = slashQuery(this.inputEl.value, this.inputEl.selectionStart ?? -1);
    if (q === null) return this.closeSuggestions();
    if (!this.slashLoading) {
      this.slashLoading = true;
      this.plugin.sessions.slashCommands().then((list) => {
        this.slashList = list;
        this.slashLoading = false;
        if (this.suggestions.length) this.updateSuggestions();
      });
    }
    const prev = this.suggestions[this.suggestIndex]?.name;
    this.suggestions = filterCommands(this.slashList, q);
    const keep = this.suggestions.findIndex((c) => c.name === prev);
    this.suggestIndex = keep >= 0 ? keep : 0;
    this.renderSuggestions();
  }

  private renderSuggestions() {
    this.suggestEl.empty();
    this.suggestEl.toggleClass("is-open", this.suggestions.length > 0);
    this.suggestions.forEach((c, i) => {
      const item = this.suggestEl.createDiv({ cls: "obsaude-suggest-item" + (i === this.suggestIndex ? " is-selected" : "") });
      item.createSpan({ cls: "obsaude-suggest-name", text: "/" + c.name });
      if (c.description) item.createSpan({ cls: "obsaude-suggest-desc", text: c.description });
      // mousedown, not click: keep focus in the textarea.
      item.addEventListener("mousedown", (e) => {
        e.preventDefault();
        this.completeSuggestion(c);
      });
    });
    this.suggestEl.querySelector(".is-selected")?.scrollIntoView({ block: "nearest" });
  }

  private closeSuggestions() {
    if (!this.suggestions.length) return;
    this.suggestions = [];
    this.renderSuggestions();
  }

  private completeSuggestion(c: SlashCommand) {
    this.inputEl.value = `/${c.name} `;
    this.inputEl.setSelectionRange(this.inputEl.value.length, this.inputEl.value.length);
    this.closeSuggestions();
    this.inputEl.focus();
  }

  /** Keyboard handling while suggestions are shown. Returns true if the key was handled. */
  private onSuggestKey(e: KeyboardEvent): boolean {
    if (e.isComposing) return false;
    const n = this.suggestions.length;
    const current = this.suggestions[this.suggestIndex];
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp":
        this.suggestIndex = (this.suggestIndex + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        this.renderSuggestions();
        break;
      case "Tab":
        this.completeSuggestion(current);
        break;
      case "Enter":
        if (e.shiftKey) return false;
        // Typed in full already: close and let Enter send it.
        if (this.inputEl.value.trim() === "/" + current.name) {
          this.closeSuggestions();
          return false;
        }
        this.completeSuggestion(current);
        break;
      case "Escape":
        this.closeSuggestions();
        break;
      default:
        return false;
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  private async resume() {
    const rec = this.session;
    if (!rec) return;
    try {
      await this.plugin.sessions.resume(rec);
    } catch (e) {
      new Notice(`Resume failed: ${(e as Error).message}`);
    }
  }

  // ---------------------------------------------------------------- terminal

  private buildTerminal() {
    const bar = this.terminalEl.createDiv("obsaude-terminal-bar");
    bar.createSpan({ cls: "obsaude-terminal-title", text: "Terminal · click to type" });
    const keys: [string, string][] = [
      ["↑", "Up"],
      ["↓", "Down"],
      ["Enter", "Enter"],
      ["Esc", "Escape"],
      ["Tab", "Tab"],
      ["⇧Tab", "BTab"],
      ["1", "1"],
      ["2", "2"],
      ["3", "3"],
      ["y", "y"],
      ["n", "n"],
    ];
    for (const [label, key] of keys) {
      const b = bar.createEl("button", { text: label, cls: "obsaude-key" });
      b.addEventListener("click", async () => {
        const rec = this.session;
        if (!rec) return;
        await this.plugin.sessions.sendKeys(rec, key).catch((e) => new Notice(String(e.message)));
        setTimeout(() => this.refreshTerminal(), 250);
      });
    }
    this.terminalPre = this.terminalEl.createEl("pre", { cls: "obsaude-terminal-pre", attr: { tabindex: "0" } });
    this.terminalPre.addEventListener("keydown", (e) => this.onTerminalKey(e));
    this.terminalPre.addEventListener("paste", (e) => {
      const text = e.clipboardData?.getData("text/plain");
      const rec = this.session;
      if (!text || !rec) return;
      e.preventDefault();
      this.terminalInput = this.terminalInput
        .then(() => this.plugin.sessions.pasteText(rec, text))
        .catch((err) => new Notice(String((err as Error).message)))
        .then(() => this.refreshTerminalSoon());
    });
  }

  /** Forward a key press in the focused terminal panel to the tmux pane. */
  private onTerminalKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    // Ctrl+C with text selected copies, like in a terminal emulator; without a selection it is sent.
    if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === "c" && (window.getSelection()?.toString() ?? "") !== "") return;
    // Ctrl+V / Ctrl+Shift+V paste through the paste event.
    if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === "v") return;
    const input = keyToTmux(e);
    if (!input) return;
    e.preventDefault();
    e.stopPropagation();
    this.terminalQueue.push(input);
    this.flushTerminalQueue();
  }

  /** Send queued keystrokes in order, merging bursts of typing into single tmux calls. */
  private flushTerminalQueue() {
    this.terminalInput = this.terminalInput.then(async () => {
      const rec = this.session;
      const batch = coalesce(this.terminalQueue.splice(0));
      if (!rec || !batch.length) return;
      try {
        for (const item of batch) {
          if ("literal" in item) await this.plugin.sessions.typeLiteral(rec, item.literal);
          else await this.plugin.sessions.sendKeys(rec, item.key);
        }
      } catch (err) {
        new Notice(String((err as Error).message));
      }
      this.refreshTerminalSoon();
    });
  }

  private refreshTerminalSoon() {
    if (this.terminalRefreshTimer) window.clearTimeout(this.terminalRefreshTimer);
    this.terminalRefreshTimer = window.setTimeout(() => this.refreshTerminal(), 120);
  }

  private renderTerminalVisibility() {
    this.terminalEl?.toggleClass("is-open", this.terminalOpen);
    if (this.terminalOpen) this.refreshTerminal();
  }

  private async refreshTerminal() {
    const rec = this.session;
    if (!rec || !this.terminalOpen) return;
    if (!this.plugin.sessions.isAlive(rec)) {
      this.terminalPre.setText("(tmux session is not running)");
      return;
    }
    try {
      const text = await this.plugin.sessions.capture(rec);
      this.terminalPre.setText(text.replace(/\s+$/, ""));
      this.terminalPre.scrollTop = this.terminalPre.scrollHeight;
    } catch (e) {
      this.terminalPre.setText(String((e as Error).message));
    }
  }

  // ---------------------------------------------------------------- polling

  private async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.poll();
    } finally {
      this.ticking = false;
    }
  }

  private async poll() {
    const rec = this.session;
    if (!rec) return;
    const mgr = this.plugin.sessions;
    if (!this.tailer) {
      const p = mgr.transcriptPath(rec);
      if (p) this.tailer = new JsonlTailer(p);
    }
    let changed = false;
    if (this.tailer) {
      for (const e of this.tailer.read()) changed = this.model.add(e) || changed;
    }
    if (changed || this.initialLoad) {
      this.renderItems();
      if (this.model.title) mgr.setTitle(rec, this.model.title);
    }
    this.initialLoad = false;

    const now = Date.now();
    if (now - this.lastPaneCheck > 1500 && mgr.isAlive(rec)) {
      this.lastPaneCheck = now;
      this.paneState = await mgr.paneState(rec);
      if (this.paneState === "dialog" && !this.terminalOpen) {
        // Claude Code is showing a dialog (trust folder, permissions, ...): surface the terminal.
        this.terminalOpen = true;
        this.terminalAuto = true;
        this.renderTerminalVisibility();
        this.renderHeader();
      } else if (this.paneState !== "dialog" && this.terminalAuto) {
        this.terminalOpen = false;
        this.terminalAuto = false;
        this.renderTerminalVisibility();
        this.renderHeader();
      }
      if (this.terminalOpen) this.refreshTerminal();
    }
    this.renderStatus();
  }

  private renderStatus() {
    const rec = this.session;
    const el = this.statusEl;
    el.empty();
    if (!rec) return;
    const mgr = this.plugin.sessions;
    let text = "";
    let cls = "";
    if (!mgr.isAlive(rec)) {
      text = rec.status === "archived" ? "Archived — sending a message resumes it" : "Stopped — sending a message resumes it";
    } else if (this.paneState === "dialog") {
      text = "Claude Code is waiting for input in the terminal below";
      cls = "is-warning";
    } else if (this.paneState === "busy" || this.model.state === "busy" || this.pending.length) {
      text = "Claude is working…";
      cls = "is-busy";
    }
    if (!text) return;
    el.addClass("is-visible");
    const span = el.createSpan({ cls: `obsaude-status-text ${cls}`, text });
    if (cls === "is-busy") span.prepend(createSpan({ cls: "obsaude-spinner" }));
  }

  // ---------------------------------------------------------------- rendering

  private isNearBottom(): boolean {
    const m = this.messagesEl;
    return m.scrollHeight - m.scrollTop - m.clientHeight < 80;
  }

  private scrollToBottom(force = false) {
    if (force || this.isNearBottom()) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private signature(item: ChatItem): string {
    return item.kind === "tool" ? `${item.result?.length ?? -1}:${item.isError}` : "";
  }

  private renderItems() {
    const stick = this.isNearBottom() || this.initialLoad;
    if (this.model.items.length && this.messagesEl.querySelector(".obsaude-empty")) {
      this.messagesEl.querySelector(".obsaude-empty")?.remove();
    }
    for (const item of this.model.items) {
      const sig = this.signature(item);
      const prev = this.rendered.get(item.uuid);
      if (prev && prev.sig === sig) continue;
      if (item.kind === "tool" && !this.plugin.settings.showToolCalls) continue;
      if (item.kind === "user") this.resolvePending(item.text);
      // Some slash commands (e.g. /exit) are only recorded as a command envelope.
      else if (item.kind === "system") this.resolvePending(item.text, true);
      const el = this.renderItem(item);
      if (prev) {
        prev.el.replaceWith(el);
      } else {
        // Keep optimistic (pending) user bubbles at the end.
        const firstPending = this.pending[0]?.el;
        if (firstPending && firstPending.parentElement === this.messagesEl) this.messagesEl.insertBefore(el, firstPending);
        else this.messagesEl.appendChild(el);
      }
      this.rendered.set(item.uuid, { el, sig });
    }
    if (stick) this.scrollToBottom(true);
  }

  private resolvePending(text: string, exactOnly = false) {
    const norm = (s: string) => s.replace(/\s+/g, " ").trim();
    const i = this.pending.findIndex((p) => norm(p.text) === norm(text));
    const idx = i >= 0 || exactOnly ? i : this.pending.length ? 0 : -1;
    if (idx < 0) return;
    this.pending[idx].el.remove();
    this.pending.splice(idx, 1);
  }

  private renderItem(item: ChatItem): HTMLElement {
    const el = createDiv();
    switch (item.kind) {
      case "user":
        return this.renderUser(el, item.text, item.images, false);
      case "assistant": {
        el.addClass("obsaude-msg", "is-assistant");
        const body = el.createDiv("obsaude-msg-body markdown-rendered");
        MarkdownRenderer.render(this.app, item.text, body, "", this);
        this.addCopyButton(el, item.text);
        return el;
      }
      case "thinking": {
        el.addClass("obsaude-thinking");
        const d = el.createEl("details");
        d.createEl("summary", { text: "Thinking" });
        d.createEl("div", { cls: "obsaude-thinking-body", text: item.text });
        return el;
      }
      case "tool":
        return this.renderTool(el, item);
      case "system":
        el.addClass("obsaude-system");
        el.setText(item.text);
        return el;
    }
  }

  private renderUser(container: HTMLElement, text: string, images: string[], pending: boolean): HTMLElement {
    const el = container === this.messagesEl ? this.messagesEl.createDiv() : container;
    el.addClass("obsaude-msg", "is-user");
    if (pending) el.addClass("is-pending");
    const { text: body, paths } = splitAttachments(text);
    const bodyEl = el.createDiv("obsaude-msg-body markdown-rendered");
    MarkdownRenderer.render(this.app, body, bodyEl, "", this);
    if (paths.length || images.length) {
      const att = el.createDiv("obsaude-msg-attachments");
      for (const src of images) att.createEl("img", { attr: { src } });
      for (const p of paths) {
        const rel = this.vaultRelative(p);
        const file = rel ? this.app.vault.getFileByPath(rel) : null;
        if (file && IMAGE_EXT.test(file.path)) {
          const img = att.createEl("img", { attr: { src: this.app.vault.getResourcePath(file), title: file.path } });
          img.addEventListener("click", () => this.openFile(file));
        } else {
          const chip = att.createDiv("obsaude-chip");
          setIcon(chip.createSpan(), "file");
          chip.createSpan({ text: file?.name ?? p.split("/").pop() ?? p });
          if (file) chip.addEventListener("click", () => this.openFile(file));
        }
      }
    }
    return el;
  }

  private renderTool(el: HTMLElement, item: Extract<ChatItem, { kind: "tool" }>): HTMLElement {
    el.addClass("obsaude-tool");
    if (item.isError) el.addClass("is-error");
    if (item.result === undefined) el.addClass("is-running");
    const input = item.input as Record<string, unknown>;
    const d = el.createEl("details");
    const summary = d.createEl("summary");
    setIcon(summary.createSpan("obsaude-tool-icon"), this.toolIcon(item.name));
    summary.createSpan({ cls: "obsaude-tool-name", text: item.name });
    const arg = String(input.description ?? input.command ?? input.file_path ?? input.pattern ?? input.url ?? input.query ?? input.prompt ?? "");
    const filePath = typeof input.file_path === "string" ? input.file_path : null;
    const rel = filePath ? this.vaultRelative(filePath) : null;
    summary.createSpan({ cls: "obsaude-tool-arg", text: rel ?? arg.split("\n")[0].slice(0, 140) });
    if (rel) {
      const file = this.app.vault.getFileByPath(rel);
      if (file) {
        const open = summary.createEl("a", { cls: "obsaude-tool-open", text: "open" });
        open.addEventListener("click", (e) => {
          e.preventDefault();
          this.openFile(file);
        });
      }
    }
    const body = d.createDiv("obsaude-tool-body");
    const shown = typeof input.command === "string" ? input.command : JSON.stringify(input, null, 2);
    body.createEl("pre", { cls: "obsaude-tool-input", text: shown.length > 4000 ? shown.slice(0, 4000) + "\n…" : shown });
    if (item.result !== undefined) {
      const r = item.result;
      body.createEl("pre", { cls: "obsaude-tool-result", text: r.length > 6000 ? r.slice(0, 6000) + "\n…" : r || "(no output)" });
    }
    return el;
  }

  private toolIcon(name: string): string {
    const map: Record<string, string> = {
      Bash: "terminal",
      Read: "file-text",
      Write: "file-plus",
      Edit: "file-pen",
      MultiEdit: "file-pen",
      Glob: "folder-search",
      Grep: "search",
      WebFetch: "globe",
      WebSearch: "globe",
      Task: "bot",
      Agent: "bot",
      TodoWrite: "list-checks",
    };
    return map[name] ?? "wrench";
  }

  private addCopyButton(el: HTMLElement, text: string) {
    const b = el.createEl("button", { cls: "clickable-icon obsaude-copy", attr: { "aria-label": "Copy" } });
    setIcon(b, "copy");
    b.addEventListener("click", async () => {
      await navigator.clipboard.writeText(text);
      new Notice("Copied");
    });
  }

  private vaultRelative(abs: string): string | null {
    const base = this.plugin.vaultPath.replace(/\/+$/, "") + "/";
    if (abs.startsWith(base)) return abs.slice(base.length);
    if (!abs.startsWith("/") && this.app.vault.getAbstractFileByPath(abs)) return abs;
    return null;
  }

  private openFile(file: TFile) {
    this.app.workspace.getLeaf("tab").openFile(file);
  }
}
