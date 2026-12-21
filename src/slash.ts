/** Slash-command suggestions for the chat composer. */

export interface SlashCommand {
  name: string;
  description?: string;
}

/**
 * Interactive Claude Code commands that its startup report (`slash_commands`) leaves out,
 * plus descriptions for common ones it does report.
 */
export const BUILTIN_COMMANDS: SlashCommand[] = [
  { name: "add-dir", description: "Add a working directory" },
  { name: "agents", description: "Manage subagents" },
  { name: "clear", description: "Clear the conversation and start fresh" },
  { name: "compact", description: "Summarise the conversation to free up context" },
  { name: "config", description: "Open settings" },
  { name: "context", description: "Show context usage" },
  { name: "cost", description: "Show usage and cost" },
  { name: "doctor", description: "Check the Claude Code installation" },
  { name: "effort", description: "Set the reasoning effort" },
  { name: "exit", description: "Exit Claude Code (the session stops)" },
  { name: "export", description: "Export the conversation" },
  { name: "help", description: "Show help" },
  { name: "hooks", description: "Manage hooks" },
  { name: "init", description: "Create a CLAUDE.md for this folder" },
  { name: "mcp", description: "Manage MCP servers" },
  { name: "memory", description: "Edit memory files" },
  { name: "model", description: "Switch model (with a name: also saves it as your default)" },
  { name: "permissions", description: "Manage tool permissions" },
  { name: "plugin", description: "Manage plugins" },
  { name: "release-notes", description: "Show release notes" },
  { name: "rename", description: "Rename this session" },
  { name: "resume", description: "Resume another conversation" },
  { name: "rewind", description: "Rewind the conversation or code" },
  { name: "status", description: "Show version, model and account" },
  { name: "usage", description: "Show plan usage limits" },
];

/** Read `slash_commands` from the init event of `claude -p --output-format stream-json` output. */
export function parseInitCommands(streamJson: string): string[] {
  for (const line of streamJson.split("\n")) {
    if (!line.includes('"init"')) continue;
    try {
      const e = JSON.parse(line);
      if (e?.type === "system" && e.subtype === "init" && Array.isArray(e.slash_commands)) {
        return e.slash_commands.filter((c: unknown): c is string => typeof c === "string" && !c.startsWith("__"));
      }
    } catch {
      /* not JSON */
    }
  }
  return [];
}

/** Built-ins first (with descriptions), then everything else Claude Code reported, without duplicates. */
export function mergeCommands(builtins: SlashCommand[], reported: string[]): SlashCommand[] {
  const seen = new Set(builtins.map((c) => c.name));
  const extra = reported.filter((n) => !seen.has(n) && (seen.add(n), true)).map((name) => ({ name }));
  return [...builtins, ...extra.sort((a, b) => a.name.localeCompare(b.name))];
}

/**
 * Commands matching what was typed after "/": prefix matches first (also after a "plugin:"
 * namespace), then substring matches.
 */
export function filterCommands(all: SlashCommand[], query: string, limit = 12): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return all.slice(0, limit);
  const rank = (c: SlashCommand): number => {
    const n = c.name.toLowerCase();
    if (n.startsWith(q)) return 0;
    if (n.split(":").pop()!.startsWith(q)) return 1;
    if (n.includes(q)) return 2;
    return -1;
  };
  return all
    .map((c, i) => ({ c, r: rank(c), i }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.c);
}

/** The "/query" being typed if the composer holds only a command name so far, else null. */
export function slashQuery(value: string, cursor: number): string | null {
  if (cursor !== value.length) return null;
  const m = /^\/([\w:-]*)$/.exec(value);
  return m ? m[1] : null;
}
