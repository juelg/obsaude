import { describe, expect, it } from "vitest";
import { parseRegistryEntry } from "./discover";

describe("parseRegistryEntry", () => {
  it("extracts the tmux session and pane", () => {
    expect(
      parseRegistryEntry({ pid: 42, sessionId: "abc", cwd: "/v", kind: "interactive", tmux: "my:sess:@3.%12", name: "x" }),
    ).toEqual({ pid: 42, sessionId: "abc", cwd: "/v", name: "x", tmuxSession: "my:sess", pane: "%12" });
  });
  it("ignores processes outside tmux and non-interactive ones", () => {
    expect(parseRegistryEntry({ pid: 1, sessionId: "a", cwd: "/" })).toBeNull();
    expect(parseRegistryEntry({ pid: 1, sessionId: "a", tmux: "s:@0.%0", kind: "print" })).toBeNull();
  });
});
