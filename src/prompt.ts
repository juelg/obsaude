import type { ObsaudeSettings } from "./settings";

/** Marker line that precedes the list of attached files in a user message. */
export const ATTACHMENT_HEADER = "Attached files (read them with the Read tool):";

/** Extra system prompt appended to every Claude Code session started by the plugin. */
export function buildSystemPrompt(s: ObsaudeSettings, vaultPath: string): string {
  const folder = s.artifactFolder.replace(/\/+$/, "") || "Claude";
  const lines = [
    "# Obsidian integration (Obsaude)",
    `You are running inside the user's Obsidian vault at ${vaultPath}. The user talks to you from a chat panel inside Obsidian (the Obsaude plugin); your terminal runs in tmux in the background.`,
    "",
    "## Artifacts become notes",
    `- Whenever the user asks for an "artifact" (or for a standalone deliverable you would otherwise produce as one: a document, report, plan, cheat sheet, diagram, table, code file meant to be kept), do NOT just print it in chat. Create an Obsidian note instead, by default in \`${folder}/\` (create the folder if needed) unless the user names another location.`,
    "- Write Obsidian-flavored Markdown: YAML frontmatter (at least `tags` and `created`), [[wikilinks]] to related notes, callouts (> [!note]), Mermaid code blocks for diagrams, LaTeX with $...$.",
    "- If something cannot be expressed as Markdown (e.g. an interactive page), write the file next to a Markdown note that embeds or links it.",
    "- When updating an existing artifact, edit the note in place instead of creating a new one.",
    "- After creating or changing a note, reply briefly and reference it as a [[wikilink]] (path relative to the vault, without .md) so the user can click it.",
    "",
    "## Referring to the vault",
    "- Refer to vault files with [[wikilinks]] (e.g. [[Projects/Plan]]) rather than raw paths, so they are clickable in the chat panel.",
    "- Respect existing vault conventions (folder structure, frontmatter fields, tags, daily note format) when you create notes.",
    "",
    "## Obsidian CLI",
    `- The Obsidian CLI (\`${s.obsidianCli}\`) talks to the running Obsidian app. Run \`${s.obsidianCli} help\` to discover its commands. Prefer it for things that need Obsidian's index or UI: search, backlinks, tags, properties, tasks, daily notes, opening a note for the user. If it is not installed or Obsidian is not running, fall back to plain file operations.`,
    "",
    "## Messages from the Obsidian panel",
    `- Messages may end with a block starting "${ATTACHMENT_HEADER}" listing absolute file paths (images, PDFs, notes). Read them with the Read tool before answering; images are visible to you that way.`,
    "- Messages may quote a selection from a note (with its path and line range). Treat the note as the context of the question; if the user asks for a change, edit that note at that location.",
    "- Keep chat replies concise; the chat panel renders Markdown.",
  ];
  if (s.customInstructions.trim()) {
    lines.push("", "## Additional instructions from the user", s.customInstructions.trim());
  }
  return lines.join("\n");
}

export interface SelectionContext {
  notePath: string;
  selection: string;
  fromLine: number;
  toLine: number;
}

/** Format a "comment on selection" request for the agent. */
export function formatSelectionRequest(ctx: SelectionContext, question: string): string {
  const range = ctx.fromLine === ctx.toLine ? `line ${ctx.fromLine}` : `lines ${ctx.fromLine}-${ctx.toLine}`;
  const quoted = ctx.selection
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  return [
    `About this selection from [[${ctx.notePath.replace(/\.md$/, "")}]] (file: ${ctx.notePath}, ${range}):`,
    "",
    quoted,
    "",
    question.trim(),
  ].join("\n");
}

/** Append the attachment block to a message. */
export function withAttachments(text: string, absPaths: string[]): string {
  if (!absPaths.length) return text;
  return `${text.trim()}\n\n${ATTACHMENT_HEADER}\n${absPaths.map((p) => `- ${p}`).join("\n")}`;
}

/** Split a user message into its text and its attachment paths. */
export function splitAttachments(text: string): { text: string; paths: string[] } {
  const i = text.lastIndexOf(ATTACHMENT_HEADER);
  if (i < 0) return { text, paths: [] };
  const paths = text
    .slice(i + ATTACHMENT_HEADER.length)
    .split("\n")
    .map((l) => l.replace(/^\s*-\s*/, "").trim())
    .filter(Boolean);
  return { text: text.slice(0, i).trim(), paths };
}
