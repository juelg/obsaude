import { splitAttachments } from "./prompt";
import type { SessionRecord } from "./sessions";
import type { ChatItem } from "./transcript";

function pad(n: number) {
  return String(n).padStart(2, "0");
}

export function formatDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** File-name safe version of a title. */
export function safeFileName(s: string): string {
  return s.replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Session";
}

function summarizeTool(item: Extract<ChatItem, { kind: "tool" }>): string {
  const i = item.input as Record<string, unknown>;
  const arg = (i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? "") as string;
  return `\`${item.name}\`${arg ? ` ${String(arg).split("\n")[0].slice(0, 120)}` : ""}`;
}

/** Render a conversation as an Obsidian note. */
export function transcriptToMarkdown(rec: SessionRecord, items: ChatItem[], vaultPath: string): string {
  const fm = [
    "---",
    `title: ${JSON.stringify(rec.title || rec.name)}`,
    `session_id: ${rec.id}`,
    `created: ${new Date(rec.createdAt).toISOString()}`,
    `archived: ${new Date(rec.archivedAt ?? Date.now()).toISOString()}`,
    "tags: [claude/session]",
    "---",
    "",
    `# ${rec.title || rec.name}`,
    "",
    `> [!info] Claude Code session \`${rec.id}\``,
    `> Resume in a terminal with \`claude --resume ${rec.id}\` (in the vault folder) or from the Obsaude sessions panel.`,
    "",
  ];
  const out: string[] = [];
  let tools: string[] = [];
  const flushTools = () => {
    if (!tools.length) return;
    out.push(`> [!example]- Tools (${tools.length})`, ...tools.map((t) => `> - ${t}`), "");
    tools = [];
  };
  const vaultPrefix = vaultPath.endsWith("/") ? vaultPath : vaultPath + "/";
  for (const item of items) {
    if (item.kind === "tool") {
      tools.push(summarizeTool(item));
      continue;
    }
    if (item.kind === "thinking") continue;
    flushTools();
    if (item.kind === "user") {
      const { text, paths } = splitAttachments(item.text);
      out.push("## 🧑 You", "", text, "");
      for (const p of paths) {
        const rel = p.startsWith(vaultPrefix) ? p.slice(vaultPrefix.length) : null;
        out.push(rel ? `![[${rel}]]` : `- \`${p}\``);
      }
      if (paths.length) out.push("");
      if (item.images.length) out.push(`*(${item.images.length} pasted image(s))*`, "");
    } else if (item.kind === "assistant") {
      out.push("## 🤖 Claude", "", item.text, "");
    } else if (item.kind === "system") {
      out.push(`*${item.text}*`, "");
    }
  }
  flushTools();
  return [...fm, ...out].join("\n");
}
