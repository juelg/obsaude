import { FileSystemAdapter, normalizePath, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { formatDate, safeFileName, transcriptToMarkdown } from "./archive";
import { ConfirmModal, NewSessionModal } from "./modals";
import { SessionManager, SessionRecord } from "./sessions";
import { DEFAULT_SETTINGS, ObsaudeSettings, ObsaudeSettingTab } from "./settings";
import { loadTranscript } from "./transcript";
import { CHAT_VIEW, ChatView } from "./views/chatView";
import { SESSIONS_VIEW, SessionsView } from "./views/sessionsView";

interface PluginData {
  settings?: Partial<ObsaudeSettings>;
  sessions?: SessionRecord[];
}

export default class ObsaudePlugin extends Plugin {
  settings: ObsaudeSettings = { ...DEFAULT_SETTINGS };
  sessions!: SessionManager;
  vaultPath = "";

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
      id: "archive-session",
      name: "Close and archive a Claude session",
      callback: () => {
        const active = this.sessions.active;
        if (!active.length) return new Notice("No active Claude sessions.");
        // The sessions panel offers per-session buttons; this command archives the newest one.
        this.confirmArchive(active[active.length - 1]);
      },
    });

    this.app.workspace.onLayoutReady(() => this.sessions.refresh().catch(() => {}));
    this.registerInterval(window.setInterval(() => this.sessions.refresh().catch(() => {}), 5000));
  }

  async persist() {
    const data: PluginData = { settings: this.settings, sessions: this.sessions?.sessions ?? [] };
    await this.saveData(data);
  }

  async saveSettings() {
    await this.persist();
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
      leaves.find((l) => (l.view as ChatView).sessionId === (rec?.id ?? null)) ??
      leaves.find((l) => !(l.view as ChatView).sessionId) ??
      null;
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
