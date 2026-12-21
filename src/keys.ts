/** Translating browser keyboard events into tmux send-keys input. */

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/** What to send for one key press: literal text (send-keys -l) or a tmux key name. */
export type TmuxInput = { literal: string } | { key: string };

const NAMED: Record<string, string> = {
  Enter: "Enter",
  Backspace: "BSpace",
  Delete: "DC",
  Escape: "Escape",
  Tab: "Tab",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PPage",
  PageDown: "NPage",
  Insert: "IC",
};

/**
 * Map a key press to tmux input, or null to leave the event to Obsidian
 * (Cmd/Super shortcuts, bare modifiers, F-keys and other unmapped keys).
 */
export function keyToTmux(e: KeyLike): TmuxInput | null {
  if (e.metaKey) return null;
  if (e.key === "Tab" && e.shiftKey && !e.ctrlKey && !e.altKey) return { key: "BTab" };
  const named = NAMED[e.key];
  if (named) return { key: (e.ctrlKey ? "C-" : "") + (e.altKey ? "M-" : "") + named };
  // Single printable character (e.key is the character itself, already shifted).
  if ([...e.key].length !== 1) return null;
  if (e.ctrlKey && !e.altKey) return /^[a-z@\[\]\\^_ ]$/i.test(e.key) ? { key: `C-${e.key === " " ? "Space" : e.key.toLowerCase()}` } : null;
  // AltGr reports ctrl+alt on Linux/Windows and produces a normal character: send it literally.
  if (e.altKey && !e.ctrlKey) return { key: `M-${e.key}` };
  return { literal: e.key };
}

/** Merge consecutive literal inputs so a burst of typing becomes one tmux call. */
export function coalesce(queue: TmuxInput[]): TmuxInput[] {
  const out: TmuxInput[] = [];
  for (const item of queue) {
    const last = out[out.length - 1];
    if ("literal" in item && last && "literal" in last) out[out.length - 1] = { literal: last.literal + item.literal };
    else out.push(item);
  }
  return out;
}
