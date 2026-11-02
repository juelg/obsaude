import { ItemView, Menu, Notice, setIcon, WorkspaceLeaf } from "obsidian";
import type ObsaudePlugin from "../main";
import type { SessionRecord } from "../sessions";

export const SESSIONS_VIEW = "obsaude-sessions";

function ago(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

/** Sidebar overview of active and archived Claude sessions. */
export class SessionsView extends ItemView {
  private showArchived = false;

  constructor(leaf: WorkspaceLeaf, private plugin: ObsaudePlugin) {
    super(leaf);
  }

  getViewType() {
    return SESSIONS_VIEW;
  }
  getDisplayText() {
    return "Claude sessions";
  }
  getIcon() {
    return "bot";
  }

  async onOpen() {
    this.registerEvent(this.plugin.sessions.on("changed", () => this.render()));
    this.registerInterval(window.setInterval(() => this.render(), 30000));
    this.render();
  }

  private iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void) {
    const b = parent.createEl("button", { cls: "clickable-icon obsaude-icon-btn", attr: { "aria-label": label } });
    setIcon(b, icon);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  render() {
    const root = this.contentEl;
    root.empty();
    root.addClass("obsaude-sessions");
    const mgr = this.plugin.sessions;

    const header = root.createDiv("obsaude-sessions-header");
    header.createEl("h4", { text: "Claude sessions" });
    const actions = header.createDiv("obsaude-row-actions");
    this.iconButton(actions, "import", "Adopt running session from tmux", () => this.plugin.adoptSessions());
    this.iconButton(actions, "refresh-cw", "Refresh", () => mgr.refresh());
    const newBtn = root.createEl("button", { cls: "mod-cta obsaude-new-btn", text: "New session" });
    newBtn.addEventListener("click", () => this.plugin.promptNewSession((rec) => this.plugin.openChat(rec)));

    const active = mgr.active;
    if (!active.length) {
      root.createDiv({ cls: "obsaude-empty", text: "No active sessions. Start one to chat with Claude Code in this vault." });
    }
    const list = root.createDiv("obsaude-session-list");
    for (const rec of active) this.renderActive(list, rec);

    const archived = mgr.archived;
    if (archived.length) {
      const toggle = root.createDiv("obsaude-archive-toggle");
      setIcon(toggle.createSpan(), this.showArchived ? "chevron-down" : "chevron-right");
      toggle.createSpan({ text: `Archived (${archived.length})` });
      toggle.addEventListener("click", () => {
        this.showArchived = !this.showArchived;
        this.render();
      });
      if (this.showArchived) {
        const alist = root.createDiv("obsaude-session-list is-archived");
        for (const rec of archived) this.renderArchived(alist, rec);
      }
    }
  }

  private renderActive(list: HTMLElement, rec: SessionRecord) {
    const mgr = this.plugin.sessions;
    const alive = mgr.isAlive(rec);
    const row = list.createDiv("obsaude-session");
    row.addEventListener("click", () => this.plugin.openChat(rec));
    row.addEventListener("contextmenu", (e) => this.menu(e, rec));

    const main = row.createDiv("obsaude-session-main");
    const title = main.createDiv("obsaude-session-title");
    title.createSpan({ cls: `obsaude-dot ${alive ? "is-alive" : "is-dead"}`, attr: { "aria-label": alive ? "running" : "stopped" } });
    title.createSpan({ text: rec.name });
    const meta = main.createDiv("obsaude-session-meta");
    if (rec.title && rec.title !== rec.name) meta.createDiv({ text: rec.title });
    meta.createDiv({ text: `${rec.tmux} · ${alive ? "running" : "stopped"} · ${ago(rec.createdAt)}` });

    const actions = row.createDiv("obsaude-row-actions");
    this.iconButton(actions, "message-square", "Open chat", () => this.plugin.openChat(rec));
    if (!alive) this.iconButton(actions, "play", "Resume", () => this.resume(rec));
    this.iconButton(actions, "archive", "Close & archive", () => this.plugin.confirmArchive(rec));
  }

  private renderArchived(list: HTMLElement, rec: SessionRecord) {
    const row = list.createDiv("obsaude-session");
    row.addEventListener("contextmenu", (e) => this.menu(e, rec));
    const main = row.createDiv("obsaude-session-main");
    main.createDiv({ cls: "obsaude-session-title", text: rec.title || rec.name });
    main.createDiv({ cls: "obsaude-session-meta", text: `archived ${ago(rec.archivedAt ?? rec.createdAt)}` });
    row.addEventListener("click", () => this.plugin.openChat(rec));
    const actions = row.createDiv("obsaude-row-actions");
    if (rec.archiveNote) {
      this.iconButton(actions, "file-text", "Open transcript note", () =>
        this.app.workspace.openLinkText(rec.archiveNote!, "", true),
      );
    }
    this.iconButton(actions, "rotate-ccw", "Resume", () => this.resume(rec));
  }

  private async resume(rec: SessionRecord) {
    try {
      await this.plugin.sessions.resume(rec);
      this.plugin.openChat(rec);
    } catch (e) {
      new Notice(`Resume failed: ${(e as Error).message}`);
    }
  }

  private menu(e: MouseEvent, rec: SessionRecord) {
    const m = new Menu();
    const mgr = this.plugin.sessions;
    m.addItem((i) => i.setTitle("Open chat").setIcon("message-square").onClick(() => this.plugin.openChat(rec)));
    m.addItem((i) =>
      i
        .setTitle("Copy tmux attach command")
        .setIcon("terminal")
        .onClick(async () => {
          await navigator.clipboard.writeText(`tmux attach -t ${rec.tmux}`);
          new Notice("Copied");
        }),
    );
    m.addItem((i) =>
      i
        .setTitle("Copy session id")
        .setIcon("copy")
        .onClick(() => navigator.clipboard.writeText(rec.id)),
    );
    if (rec.status === "active") {
      m.addItem((i) => i.setTitle("Close & archive").setIcon("archive").onClick(() => this.plugin.confirmArchive(rec)));
    } else {
      m.addItem((i) => i.setTitle("Resume").setIcon("rotate-ccw").onClick(() => this.resume(rec)));
      m.addItem((i) =>
        i
          .setTitle("Remove from list")
          .setIcon("trash")
          .onClick(() => mgr.remove(rec)),
      );
    }
    m.showAtMouseEvent(e);
  }
}
