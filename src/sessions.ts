import { Events } from "obsidian";
import { randomUUID } from "crypto";
import { buildSystemPrompt } from "./prompt";
import { shellQuote, splitArgs } from "./shell";
import type { ObsaudeSettings } from "./settings";
import { execHost, hostLoginShell } from "./host";
import { BUILTIN_COMMANDS, mergeCommands, parseInitCommands, SlashCommand } from "./slash";
import { Tmux } from "./tmux";
import { findRunningClaude, RunningClaude } from "./discover";
import { claudeConfigDir, findTranscript } from "./transcript";

export interface SessionRecord {
  /** Claude Code session id (UUID); also the transcript file name. */
  id: string;
  /** Display name chosen by the user. */
  name: string;
  /** tmux session name. */
  tmux: string;
  /** Specific tmux pane id (e.g. "%3") for adopted sessions; otherwise the session's active pane. */
  pane?: string;
  /** Working directory (the vault root). */
  cwd: string;
  createdAt: number;
  status: "active" | "archived";
  archivedAt?: number;
  /** Vault path of the exported transcript note. */
  archiveNote?: string;
  /** Title Claude Code generated for the conversation. */
  title?: string;
}

/** What the Claude Code TUI in the pane is currently showing. */
export type PaneState = "dialog" | "busy" | "ready" | "unknown";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Classify a captured pane (exported for tests). */
export function classifyPane(text: string): PaneState {
  if (/Enter to confirm|Press Enter to continue|Do you want to proceed\?|Esc to cancel/i.test(text)) return "dialog";
  if (/esc to interrupt/i.test(text)) return "busy";
  if (/^\s*❯/m.test(text)) return "ready";
  return "unknown";
}

export interface SessionHost {
  settings: ObsaudeSettings;
  vaultPath: string;
  persist(): Promise<void>;
  /** Called before a session is archived (e.g. to export the transcript). */
  onArchive(rec: SessionRecord): Promise<string | undefined>;
}

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "session"
  );
}

/**
 * Owns the list of Claude Code sessions and their tmux processes.
 * Emits "changed" whenever the list or liveness changes.
 */
export class SessionManager extends Events {
  sessions: SessionRecord[] = [];
  /** tmux names that are currently running. */
  private alive = new Set<string>();

  constructor(private host: SessionHost) {
    super();
  }

  get tmux(): Tmux {
    return new Tmux(this.host.settings.tmuxPath || "tmux");
  }

  get configDir(): string {
    return claudeConfigDir(this.host.settings.claudeConfigDir);
  }

  load(records: SessionRecord[] | undefined) {
    this.sessions = Array.isArray(records) ? records : [];
  }

  get active(): SessionRecord[] {
    return this.sessions.filter((s) => s.status === "active");
  }

  get archived(): SessionRecord[] {
    return this.sessions.filter((s) => s.status === "archived").sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
  }

  get(id: string): SessionRecord | undefined {
    return this.sessions.find((s) => s.id === id);
  }

  isAlive(rec: SessionRecord): boolean {
    return this.alive.has(rec.tmux);
  }

  /** tmux target for the pane running Claude. */
  target(rec: SessionRecord): string {
    return rec.pane || Tmux.sessionTarget(rec.tmux);
  }

  transcriptPath(rec: SessionRecord): string | null {
    return findTranscript(this.configDir, rec.cwd, rec.id);
  }

  /** Re-check which tmux sessions are running. */
  async refresh(): Promise<void> {
    const running = new Set(await this.tmux.listSessions());
    const changed = running.size !== this.alive.size || [...running].some((n) => !this.alive.has(n));
    this.alive = running;
    if (changed) this.trigger("changed");
  }

  private uniqueTmuxName(name: string): string {
    const prefix = this.host.settings.tmuxPrefix || "obsaude";
    const base = `${prefix}-${slugify(name)}`;
    const taken = new Set([...this.alive, ...this.active.map((s) => s.tmux)]);
    let n = base;
    for (let i = 2; taken.has(n); i++) n = `${base}-${i}`;
    return n;
  }

  private slashCache: { at: number; list: Promise<SlashCommand[]> } | null = null;

  /**
   * Slash commands for composer suggestions: the interactive built-ins plus everything Claude Code
   * reports at startup for the vault (skills, plugins, custom commands). The report comes from a
   * `claude -p` run of the local /cost command, which makes no model request and saves no session.
   * Cached for 10 minutes; falls back to the built-ins if the run fails.
   */
  slashCommands(): Promise<SlashCommand[]> {
    if (this.slashCache && Date.now() - this.slashCache.at < 10 * 60_000) return this.slashCache.list;
    const list = (async () => {
      try {
        const argv = await this.launchArgv(["-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "/cost"]);
        // launchArgv ends in "exec claude …": run it in the vault and without stdin.
        argv[argv.length - 1] = `cd ${shellQuote(this.host.vaultPath)} && ${argv[argv.length - 1]} </dev/null`;
        return mergeCommands(BUILTIN_COMMANDS, parseInitCommands(await execHost(argv[0], argv.slice(1), 60_000)));
      } catch {
        this.slashCache = null;
        return BUILTIN_COMMANDS;
      }
    })();
    this.slashCache = { at: Date.now(), list };
    return list;
  }

  /** Build the argv tmux runs: `<shell> -ilc 'exec claude ...'` (shell defaults to the login shell). */
  private async launchArgv(claudeArgs: string[]): Promise<string[]> {
    const s = this.host.settings;
    const cmd = [s.claudeCommand.trim() || "claude", ...claudeArgs.map(shellQuote)].join(" ");
    const shell = s.shell.trim() || (await hostLoginShell());
    if (!shell) return ["/bin/sh", "-c", `exec ${cmd}`];
    return [shell, "-ilc", `exec ${cmd}`];
  }

  private commonArgs(): string[] {
    const s = this.host.settings;
    const args: string[] = [];
    if (s.permissionMode && s.permissionMode !== "default") args.push("--permission-mode", s.permissionMode);
    if (s.model.trim()) args.push("--model", s.model.trim());
    args.push("--append-system-prompt", buildSystemPrompt(s, this.host.vaultPath));
    args.push(...splitArgs(s.extraArgs));
    return args;
  }

  /** Start a new Claude Code session in the vault. */
  async create(name?: string, initialPrompt?: string): Promise<SessionRecord> {
    await this.refresh();
    const display = name?.trim() || `Chat ${new Date().toLocaleString()}`;
    const rec: SessionRecord = {
      id: randomUUID(),
      name: display,
      tmux: this.uniqueTmuxName(name?.trim() || "chat"),
      cwd: this.host.vaultPath,
      createdAt: Date.now(),
      status: "active",
    };
    const args = ["--session-id", rec.id, "--name", display, ...this.commonArgs()];
    if (initialPrompt?.trim()) args.push("--", initialPrompt);
    await this.tmux.newSession(rec.tmux, rec.cwd, await this.launchArgv(args));
    this.sessions.push(rec);
    this.alive.add(rec.tmux);
    await this.host.persist();
    this.trigger("changed");
    return rec;
  }

  /** Running Claude Code sessions in tmux, inside the vault, that are not managed yet. */
  async discoverUnmanaged(): Promise<RunningClaude[]> {
    await this.refresh();
    const vault = this.host.vaultPath.replace(/\/+$/, "");
    const managed = new Set(this.active.map((s) => s.id));
    return findRunningClaude(this.configDir).filter(
      (r) => !managed.has(r.sessionId) && this.alive.has(r.tmuxSession) && (r.cwd === vault || r.cwd.startsWith(vault + "/")),
    );
  }

  /** Start managing a Claude Code session that was launched outside the plugin. */
  async adopt(r: RunningClaude): Promise<SessionRecord> {
    const existing = this.get(r.sessionId);
    const rec: SessionRecord = existing ?? {
      id: r.sessionId,
      name: r.name || r.tmuxSession,
      tmux: r.tmuxSession,
      cwd: r.cwd,
      createdAt: Date.now(),
      status: "active",
    };
    rec.status = "active";
    rec.tmux = r.tmuxSession;
    rec.pane = r.pane;
    rec.cwd = r.cwd;
    if (!existing) this.sessions.push(rec);
    await this.host.persist();
    this.trigger("changed");
    return rec;
  }

  /** Restart a stopped or archived session with `claude --resume`. */
  async resume(rec: SessionRecord): Promise<void> {
    await this.refresh();
    if (this.isAlive(rec)) return;
    if (rec.status === "archived") {
      rec.status = "active";
      delete rec.archivedAt;
    }
    if (this.alive.has(rec.tmux)) rec.tmux = this.uniqueTmuxName(rec.name);
    delete rec.pane;
    await this.tmux.newSession(rec.tmux, rec.cwd, await this.launchArgv(["--resume", rec.id, ...this.commonArgs()]));
    this.alive.add(rec.tmux);
    await this.host.persist();
    this.trigger("changed");
  }

  /** Kill the tmux session and move the session to the archive. */
  async archive(rec: SessionRecord): Promise<void> {
    if (await this.tmux.hasSession(rec.tmux)) await this.tmux.killSession(rec.tmux);
    this.alive.delete(rec.tmux);
    rec.status = "archived";
    rec.archivedAt = Date.now();
    try {
      const note = await this.host.onArchive(rec);
      if (note) rec.archiveNote = note;
    } finally {
      await this.host.persist();
      this.trigger("changed");
    }
  }

  /** Forget an archived session (the Claude transcript file is left untouched). */
  async remove(rec: SessionRecord): Promise<void> {
    if (this.isAlive(rec)) await this.tmux.killSession(rec.tmux);
    this.sessions = this.sessions.filter((s) => s !== rec);
    await this.host.persist();
    this.trigger("changed");
  }

  async rename(rec: SessionRecord, name: string): Promise<void> {
    rec.name = name.trim() || rec.name;
    await this.host.persist();
    this.trigger("changed");
  }

  async setTitle(rec: SessionRecord, title: string): Promise<void> {
    if (rec.title === title) return;
    rec.title = title;
    await this.host.persist();
    this.trigger("changed");
  }

  async paneState(rec: SessionRecord): Promise<PaneState> {
    if (!this.isAlive(rec)) return "unknown";
    try {
      return classifyPane(await this.tmux.capturePane(this.target(rec)));
    } catch {
      return "unknown";
    }
  }

  /** Wait until the TUI shows its input prompt (or a dialog that needs the user). */
  async waitUntilReady(rec: SessionRecord, timeoutMs = 20000): Promise<PaneState> {
    const end = Date.now() + timeoutMs;
    let state: PaneState = "unknown";
    while (Date.now() < end) {
      state = await this.paneState(rec);
      if (state === "ready" || state === "busy" || state === "dialog") return state;
      await sleep(400);
    }
    return state;
  }

  /** Type a message into the session's Claude Code prompt and submit it. */
  async send(rec: SessionRecord, text: string): Promise<void> {
    if (!this.isAlive(rec)) {
      await this.resume(rec);
      await this.waitUntilReady(rec);
    }
    // Slash commands only work when typed; everything else is pasted so newlines
    // and characters like "@" or "!" are not interpreted by the TUI.
    if (/^\/[\w:-]+/.test(text) && !text.includes("\n")) await this.tmux.typeText(this.target(rec), text);
    else await this.tmux.sendText(this.target(rec), text);
  }

  async sendKeys(rec: SessionRecord, ...keys: string[]): Promise<void> {
    await this.tmux.sendKeys(this.target(rec), ...keys);
  }

  /** Type text into the pane as keystrokes, without pressing Enter (terminal panel input). */
  async typeLiteral(rec: SessionRecord, text: string): Promise<void> {
    await this.tmux.typeText(this.target(rec), text, false);
  }

  /** Paste text into the pane with bracketed paste, without pressing Enter. */
  async pasteText(rec: SessionRecord, text: string): Promise<void> {
    await this.tmux.sendText(this.target(rec), text, false);
  }

  async capture(rec: SessionRecord): Promise<string> {
    return this.tmux.capturePane(this.target(rec));
  }

  async interrupt(rec: SessionRecord): Promise<void> {
    await this.sendKeys(rec, "Escape");
  }
}
