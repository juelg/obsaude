import * as fs from "fs";
import * as os from "os";
import * as path from "path";

/** A renderable unit of a Claude Code conversation. */
export type ChatItem =
  | { kind: "user"; uuid: string; ts: string; text: string; images: string[] }
  | { kind: "assistant"; uuid: string; ts: string; text: string }
  | { kind: "thinking"; uuid: string; ts: string; text: string }
  | {
      kind: "tool";
      uuid: string;
      ts: string;
      id: string;
      name: string;
      input: Record<string, unknown>;
      result?: string;
      isError?: boolean;
    }
  | { kind: "system"; uuid: string; ts: string; text: string };

export type TurnState = "idle" | "busy" | "unknown";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Entry = Record<string, any>;

const INTERRUPT_RE = /^\[Request interrupted by user/;
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const PASTED_RE = /<pasted_content id="[^"]*">\n?([\s\S]*?)\n?<\/pasted_content id="[^"]*">/g;

/** Claude Code records bracketed pastes wrapped in <pasted_content> tags; unwrap them for display. */
export function unwrapPasted(text: string): string {
  if (!text.includes("<pasted_content")) return text;
  return text.replace(PASTED_RE, "$1").trim();
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c: any) => (c?.type === "text" ? c.text : c?.type === "image" ? "[image]" : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function imageUrl(block: any): string | null {
  const src = block?.source;
  if (src?.type === "base64" && src.data) return `data:${src.media_type || "image/png"};base64,${src.data}`;
  if (src?.type === "url" && src.url) return src.url;
  return null;
}

type Envelope = { kind: "plain" } | { kind: "hidden" } | { kind: "command"; text: string; output?: boolean };

/** Classify Claude Code's slash-command / hook envelopes in user text. */
function classifyUserText(text: string): Envelope {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1];
  if (name) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
    return { kind: "command", text: `${name.trim()}${args ? " " + args : ""}` };
  }
  const out = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(text)?.[1];
  if (out !== undefined) {
    const clean = out.replace(ANSI_RE, "").trim();
    return clean ? { kind: "command", text: clean, output: true } : { kind: "hidden" };
  }
  if (/^<(local-command|command-|bash-|system-reminder)/.test(text.trim())) return { kind: "hidden" };
  return { kind: "plain" };
}

/**
 * Incrementally folds transcript JSONL entries into chat items.
 * Each assistant content block is written as its own line by Claude Code;
 * tool results arrive as user entries and are attached to their tool item.
 */
export class TranscriptModel {
  items: ChatItem[] = [];
  title: string | null = null;
  state: TurnState = "unknown";
  lastActivity: string | null = null;
  private tools = new Map<string, Extract<ChatItem, { kind: "tool" }>>();

  add(e: Entry): boolean {
    if (!e || typeof e !== "object") return false;
    if (e.type === "ai-title" && e.aiTitle) {
      this.title = e.aiTitle;
      return true;
    }
    if (e.type === "summary" && e.summary && !this.title) {
      this.title = e.summary;
      return true;
    }
    if (e.type !== "user" && e.type !== "assistant") return false;
    if (e.isSidechain) return false;
    const msg = e.message;
    if (!msg) return false;
    const uuid: string = e.uuid ?? String(this.items.length);
    const ts: string = e.timestamp ?? "";
    this.lastActivity = ts || this.lastActivity;

    if (e.type === "assistant") {
      const blocks: any[] = Array.isArray(msg.content) ? msg.content : [];
      for (const [i, b] of blocks.entries()) {
        const id = `${uuid}:${i}`;
        if (b.type === "text" && b.text?.trim()) {
          this.items.push({ kind: "assistant", uuid: id, ts, text: b.text });
        } else if (b.type === "thinking" && b.thinking?.trim()) {
          this.items.push({ kind: "thinking", uuid: id, ts, text: b.thinking });
        } else if (b.type === "tool_use") {
          const item = { kind: "tool" as const, uuid: id, ts, id: b.id, name: b.name, input: b.input ?? {} };
          this.tools.set(b.id, item);
          this.items.push(item);
        }
      }
      this.state = msg.stop_reason === "end_turn" || msg.stop_reason === "stop_sequence" ? "idle" : "busy";
      if (msg.stop_reason == null && blocks.some((b) => b.type === "text") && !blocks.some((b) => b.type === "tool_use")) {
        // Older transcripts may omit stop_reason; a text-only block is the likely end of a turn.
        this.state = "idle";
      }
      return true;
    }

    // user entry
    if (e.isMeta) return false;
    if (e.isCompactSummary) {
      this.items.push({ kind: "system", uuid, ts, text: "Conversation compacted" });
      return true;
    }
    const content = msg.content;
    if (typeof content === "string") {
      if (INTERRUPT_RE.test(content)) {
        this.items.push({ kind: "system", uuid, ts, text: "Interrupted" });
        this.state = "idle";
        return true;
      }
      const env = classifyUserText(content);
      if (env.kind === "hidden") return false;
      if (env.kind === "command") {
        // Command output ends the command; Claude Code writes no assistant entry for it.
        if (env.output) this.state = "idle";
        // Typed slash commands are also recorded as plain user text right before the envelope.
        let last: ChatItem | undefined;
        for (let i = this.items.length - 1; i >= 0 && !last; i--) if (this.items[i].kind !== "system") last = this.items[i];
        if (!env.output && last?.kind === "user" && last.text.trim() === env.text) return false;
        this.items.push({ kind: "system", uuid, ts, text: env.text });
        return true;
      }
      this.items.push({ kind: "user", uuid, ts, text: unwrapPasted(content), images: [] });
      this.state = "busy";
      return true;
    }
    if (Array.isArray(content)) {
      let changed = false;
      const texts: string[] = [];
      const images: string[] = [];
      for (const b of content) {
        if (b?.type === "tool_result") {
          const tool = this.tools.get(b.tool_use_id);
          if (tool) {
            tool.result = resultText(b.content);
            tool.isError = !!b.is_error;
            changed = true;
          }
          this.state = "busy";
        } else if (b?.type === "text") {
          if (INTERRUPT_RE.test(b.text)) {
            this.items.push({ kind: "system", uuid, ts, text: "Interrupted" });
            this.state = "idle";
            changed = true;
          } else if (classifyUserText(b.text).kind === "plain") {
            texts.push(unwrapPasted(b.text));
          }
        } else if (b?.type === "image") {
          const url = imageUrl(b);
          if (url) images.push(url);
        }
      }
      if (texts.length || images.length) {
        this.items.push({ kind: "user", uuid, ts, text: texts.join("\n"), images });
        this.state = "busy";
        changed = true;
      }
      return changed;
    }
    return false;
  }
}

/** Default Claude Code config directory. */
export function claudeConfigDir(setting: string): string {
  const s = setting.trim();
  if (!s) return path.join(os.homedir(), ".claude");
  return s.startsWith("~") ? path.join(os.homedir(), s.slice(1)) : s;
}

/** Claude Code stores transcripts under projects/<cwd with non-alphanumerics replaced by '-'>. */
export function projectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

/** Locate the JSONL transcript for a session id, or null if it does not exist (yet). */
export function findTranscript(configDir: string, cwd: string, sessionId: string): string | null {
  const projects = path.join(configDir, "projects");
  const guess = path.join(projects, projectDirName(cwd), `${sessionId}.jsonl`);
  if (fs.existsSync(guess)) return guess;
  try {
    for (const d of fs.readdirSync(projects)) {
      const p = path.join(projects, d, `${sessionId}.jsonl`);
      if (fs.existsSync(p)) return p;
    }
  } catch {
    /* projects dir missing */
  }
  return null;
}

/** Reads a growing JSONL file incrementally. */
export class JsonlTailer {
  private offset = 0;
  private partial = "";

  constructor(public file: string) {}

  /** Returns entries appended since the previous call. */
  read(): Entry[] {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(this.file);
    } catch {
      return [];
    }
    if (stat.size < this.offset) {
      this.offset = 0;
      this.partial = "";
    }
    if (stat.size === this.offset) return [];
    const fd = fs.openSync(this.file, "r");
    try {
      const len = stat.size - this.offset;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, this.offset);
      this.offset = stat.size;
      const text = this.partial + buf.toString("utf8");
      const lines = text.split("\n");
      this.partial = lines.pop() ?? "";
      const out: Entry[] = [];
      for (const l of lines) {
        if (!l.trim()) continue;
        try {
          out.push(JSON.parse(l));
        } catch {
          /* ignore malformed line */
        }
      }
      return out;
    } finally {
      fs.closeSync(fd);
    }
  }
}

/** Parse a whole transcript file into a model (used for archive export). */
export function loadTranscript(file: string): TranscriptModel {
  const model = new TranscriptModel();
  for (const e of new JsonlTailer(file).read()) model.add(e);
  return model;
}
