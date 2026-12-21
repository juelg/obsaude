import * as fs from "fs";
import * as path from "path";
import { inFlatpak } from "./host";

/** A Claude Code process found running in tmux. */
export interface RunningClaude {
  pid: number;
  sessionId: string;
  cwd: string;
  name?: string;
  /** tmux session name. */
  tmuxSession: string;
  /** tmux pane id (e.g. "%3") if known. */
  pane?: string;
}

function alive(pid: number): boolean {
  // A Flatpak sandbox has its own PID namespace, so host PIDs can't be checked; callers still
  // require the tmux session to exist.
  if (inFlatpak()) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Parse Claude Code's per-process registry entry (<configDir>/sessions/<pid>.json).
 * The "tmux" field looks like "<session>:@<window>.%<pane>".
 */
export function parseRegistryEntry(json: unknown): RunningClaude | null {
  const e = json as Record<string, unknown>;
  if (!e || typeof e !== "object") return null;
  const pid = Number(e.pid);
  const sessionId = typeof e.sessionId === "string" ? e.sessionId : "";
  const tmux = typeof e.tmux === "string" ? e.tmux : "";
  if (!pid || !sessionId || !tmux || (e.kind && e.kind !== "interactive")) return null;
  const m = /^(.*):@\d+\.(%\d+)$/.exec(tmux);
  return {
    pid,
    sessionId,
    cwd: typeof e.cwd === "string" ? e.cwd : "",
    name: typeof e.name === "string" ? e.name : undefined,
    tmuxSession: m ? m[1] : tmux.split(":")[0],
    pane: m ? m[2] : undefined,
  };
}

/** List interactive Claude Code processes that run inside tmux (best effort; relies on Claude Code internals). */
export function findRunningClaude(configDir: string): RunningClaude[] {
  const dir = path.join(configDir, "sessions");
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return [];
  }
  const out: RunningClaude[] = [];
  for (const f of files) {
    try {
      const entry = parseRegistryEntry(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
      if (entry && alive(entry.pid)) out.push(entry);
    } catch {
      /* unreadable or partially written */
    }
  }
  return out;
}
