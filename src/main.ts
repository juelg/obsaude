import { Editor, FileSystemAdapter, normalizePath, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { formatDate, safeFileName, transcriptToMarkdown } from "./archive";
import { AdoptModal, AskSelectionModal, ConfirmModal, NewSessionModal } from "./modals";
import { formatSelectionRequest } from "./prompt";
import { SessionManager, SessionRecord } from "./sessions";
import { DEFAULT_SETTINGS, ObsaudeSettings, ObsaudeSettingTab } from "./settings";
import { loadTranscript } from "./transcript";
import { CHAT_VIEW, ChatView } from "./views/chatView";
import { SESSIONS_VIEW, SessionsView } from "./views/sessionsView";

interface PluginData {
  settings?: Partial<ObsaudeSettings>;
  sessions?: SessionRecord[];
}

/**
 * Session bound to a chat leaf. Read from the view state because background tabs
 * restored on startup are deferred: their view is a placeholder until shown.
 */
function chatSessionId(leaf: WorkspaceLeaf): string | null {
  const id = (leaf.getViewState().state as { sessionId?: unknown } | undefined)?.sessionId;
  return typeof id === "string" ? id : null;
}

export default class ObsaudePlugin extends Plugin {
  settings: ObsaudeSettings = { ...DEFAULT_SETTINGS };
  sessions!: SessionManager;
  vaultPath = "";
  /** Session that last received a selection question (default target next time). */
  private lastAskTarget: string | null = null;

  async onload() {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      new Notice("Obsaude needs the desktop app (file system vault).");
      return;
    }
    this.vaultPath = adapter.getBasePath();

    const data = ((await this.loadData()) ?? {}) as PluginData;
    this.settings = { ...DEFAULT_SETTINGS, ...(data.settings ?? {}) };
    this.sessions = new SessionManager({
      settings: this.settings,
      vaultPath: this.vaultPath,
      persist: () => this.persist(),
      onArchive: (rec) => this.exportTranscript(rec),
    });
    this.sessions.load(data.sessions);

    this.addSettingTab(new ObsaudeSettingTab(this.app, this));
    this.registerView(CHAT_VIEW, (leaf) => new ChatView(leaf, this));
    this.registerView(SESSIONS_VIEW, (leaf) => new SessionsView(leaf, this));
    this.addRibbonIcon("bot", "Claude sessions", () => this.openSessions());

    this.addCommand({
      id: "new-session",
      name: "New Claude session",
      callback: () => this.promptNewSession(),
    });
    this.addCommand({
      id: "open-sessions",
      name: "Show Claude sessions",
      callback: () => this.openSessions(),
    });
    this.addCommand({
      id: "open-chat",
      name: "Open Claude chat",
      callback: () => {
        const active = this.sessions.active;
        this.openChat(active.length ? active[active.length - 1] : null);
      },
    });
    this.addCommand({
      id: "ask-selection",
      name: "Ask Claude about selection",
      editorCheckCallback: (checking, editor, ctx) => {
        if (!editor.somethingSelected() || !ctx.file) return false;
        if (!checking) this.askAboutSelection(editor, ctx.file);
        return true;
      },
    });
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, info) => {
        if (!editor.somethingSelected() || !info.file) return;
        const file = info.file;
        menu.addItem((item) =>
          item
            .setTitle("Ask Claude about selection")
            .setIcon("bot")
            .setSection("selection")
            .onClick(() => this.askAboutSelection(editor, file)),
        );
      }),
    );
    this.addCommand({
      id: "adopt-session",
      name: "Adopt a running Claude session from tmux",
      callback: () => this.adoptSessions(),
    });
    this.addCommand({
      id: "archive-session",
      name: "Close and archive a Claude session",
      callback: () => {
        const active = this.sessions.active;
        if (!active.length) return new Notice("No active Claude sessions.");
        // The sessions panel offers per-session buttons; this command archives the newest one.
        this.confirmArchive(active[active.length - 1]);
      },
    });

    this.app.workspace.onLayoutReady(() => {
      this.sessions.refresh().catch(() => {});
      // Registered after layout-ready: Obsidian emits "create" for every file while indexing on startup.
      this.registerEvent(this.app.vault.on("create", (f) => f instanceof TFile && this.maybeOpenArtifact(f)));
    });
    this.registerInterval(window.setInterval(() => this.sessions.refresh().catch(() => {}), 5000));
  }

  async persist() {
    const data: PluginData = { settings: this.settings, sessions: this.sessions?.sessions ?? [] };
    await this.saveData(data);
  }

  async saveSettings() {
    await this.persist();
  }

  /** Open notes that Claude writes into the artifact folder (excluding attachments/archive). */
  private maybeOpenArtifact(file: TFile) {
    const s = this.settings;
    if (!s.autoOpenArtifacts || file.extension !== "md" || !this.sessions.active.length) return;
    const under = (folder: string) => {
      const f = normalizePath(folder || "");
      return !!f && f !== "/" && (file.path === f || file.path.startsWith(f + "/"));
    };
    if (!under(s.artifactFolder) || under(s.archiveFolder) || under(s.attachmentFolder)) return;
    // Let the file finish writing, then open it unless it is already visible.
    window.setTimeout(() => {
      const open = this.app.workspace.getLeavesOfType("markdown").some((l) => l.getViewState().state?.file === file.path);
      if (!open) this.app.workspace.getLeaf("tab").openFile(file, { active: false });
    }, 300);
  }

  /** Let the user pick Claude sessions already running in tmux to manage. */
  async adoptSessions() {
    const found = await this.sessions.discoverUnmanaged();
    if (!found.length) {
      new Notice("No unmanaged Claude sessions running in tmux.");
      return;
    }
    new AdoptModal(this.app, found, (dir) => this.sessions.inVault(dir), async (r) => {
      const rec = await this.sessions.adopt(r);
      new Notice(`Adopted "${rec.name}"`);
      this.openChat(rec);
    }).open();
  }

  /** Open the "ask about selection" dialog and route the request to a session. */
  askAboutSelection(editor: Editor, file: TFile) {
    const selection = editor.getSelection();
    const from = editor.getCursor("from").line + 1;
    const to = editor.getCursor("to").line + 1;
    const options = this.sessions.active.map((s) => ({
      id: s.id,
      label: `${this.sessions.isAlive(s) ? "●" : "○"} ${s.name}${s.title && s.title !== s.name ? ` — ${s.title}` : ""}`,
    }));
    const viewTarget = this.app.workspace.getLeavesOfType(CHAT_VIEW).map(chatSessionId).find(Boolean) ?? null;
    new AskSelectionModal(this.app, selection, file.path, options, this.lastAskTarget ?? viewTarget, async (t) => {
      const message = formatSelectionRequest({ notePath: file.path, selection, fromLine: from, toLine: to }, t.question);
      if (t.sessionId === null) {
        const name = t.newName.trim() || `About ${file.basename}`;
        const rec = await this.createSession(name, message);
        if (!rec) return;
        this.lastAskTarget = rec.id;
        await this.openChat(rec);
        return;
      }
      const rec = this.sessions.get(t.sessionId);
      if (!rec) return;
      this.lastAskTarget = rec.id;
      const view = await this.openChat(rec);
      if (view) await view.send(message);
      else await this.sessions.send(rec, message);
    }).open();
  }

  async openSessions() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(SESSIONS_VIEW)[0];
    if (!leaf) {
      leaf = workspace.getLeftLeaf(false)!;
      await leaf.setViewState({ type: SESSIONS_VIEW, active: true });
    }
    await workspace.revealLeaf(leaf);
  }

  /**
   * Show the chat for a session: reuse a chat tab already bound to it,
   * otherwise open a new tab in the right sidebar.
   */
  async openChat(rec: SessionRecord | null): Promise<ChatView | null> {
    const { workspace } = this.app;
    const leaves = workspace.getLeavesOfType(CHAT_VIEW);
    let leaf: WorkspaceLeaf | null =
      leaves.find((l) => chatSessionId(l) === (rec?.id ?? null)) ?? leaves.find((l) => !chatSessionId(l)) ?? null;
    if (!leaf) leaf = workspace.getRightLeaf(false);
    if (!leaf) return null;
    await leaf.setViewState({ type: CHAT_VIEW, active: true, state: rec ? { sessionId: rec.id } : {} });
    await workspace.revealLeaf(leaf);
    const view = leaf.view instanceof ChatView ? leaf.view : null;
    if (view && rec && view.sessionId !== rec.id) view.bind(rec.id);
    return view;
  }

  /** Absolute file system path for a vault-relative path. */
  absPath(vaultRelative: string): string {
    return `${this.vaultPath.replace(/\/+$/, "")}/${vaultRelative}`;
  }

  async ensureFolder(path: string) {
    const p = normalizePath(path);
    if (!p || p === "/" || this.app.vault.getAbstractFileByPath(p)) return;
    await this.app.vault.createFolder(p).catch(() => {});
  }

  promptNewSession(onCreated?: (rec: SessionRecord) => void) {
    new NewSessionModal(this.app, async ({ name, prompt }) => {
      const rec = await this.createSession(name, prompt);
      if (!rec) return;
      if (onCreated) onCreated(rec);
      else this.openChat(rec);
    }).open();
  }

  async createSession(name?: string, prompt?: string): Promise<SessionRecord | null> {
    try {
      const rec = await this.sessions.create(name, prompt);
      new Notice(`Started Claude session "${rec.name}" (tmux: ${rec.tmux})`);
      return rec;
    } catch (e) {
      console.error("obsaude: failed to start session", e);
      new Notice(`Could not start Claude session: ${(e as Error).message}`, 10000);
      return null;
    }
  }

  confirmArchive(rec: SessionRecord) {
    new ConfirmModal(
      this.app,
      "Archive session?",
      `This closes tmux session "${rec.tmux}" and moves "${rec.name}" to the archive. It can be resumed later.`,
      "Close & archive",
      async () => {
        try {
          await this.sessions.archive(rec);
          new Notice(`Archived "${rec.name}"`);
        } catch (e) {
          new Notice(`Archiving failed: ${(e as Error).message}`);
        }
      },
    ).open();
  }

  /** Write the conversation of a session into the archive folder; returns the note path. */
  async exportTranscript(rec: SessionRecord): Promise<string | undefined> {
    if (!this.settings.exportOnArchive) return undefined;
    const file = this.sessions.transcriptPath(rec);
    if (!file) return undefined;
    const model = loadTranscript(file);
    if (!model.items.length) return undefined;
    if (model.title) rec.title = model.title;
    const md = transcriptToMarkdown(rec, model.items, this.vaultPath);
    const folder = normalizePath(this.settings.archiveFolder || "Claude/Archive");
    await this.ensureFolder(folder);
    const base = `${folder}/${formatDate(rec.createdAt)} ${safeFileName(rec.title || rec.name)}`;
    const existing = rec.archiveNote ? this.app.vault.getAbstractFileByPath(rec.archiveNote) : null;
    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, md);
      return existing.path;
    }
    let path = `${base}.md`;
    for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) path = `${base} ${i}.md`;
    await this.app.vault.create(path, md);
    return path;
  }
}
