import { describe, expect, it } from "vitest";
import { filterCommands, mergeCommands, parseInitCommands, slashQuery } from "./slash";

const init = [
  `{"type":"system","subtype":"hook_started"}`,
  `{"type":"system","subtype":"init","slash_commands":["compact","model","__remote-workflow","anthropic-skills:pdf","deep-research"],"terminal_slash_commands":["doctor"]}`,
  `{"type":"result","subtype":"success"}`,
].join("\n");

describe("parseInitCommands", () => {
  it("reads slash_commands and drops internal ones", () => expect(parseInitCommands(init)).toEqual(["compact", "model", "anthropic-skills:pdf", "deep-research"]));
  it("returns [] without an init event", () => expect(parseInitCommands("garbage\n{}")).toEqual([]));
});

describe("mergeCommands", () => {
  it("keeps built-ins first and adds the rest once, sorted", () =>
    expect(mergeCommands([{ name: "model", description: "Switch" }], ["model", "zeta", "alpha", "zeta"])).toEqual([
      { name: "model", description: "Switch" },
      { name: "alpha" },
      { name: "zeta" },
    ]));
});

describe("filterCommands", () => {
  const all = mergeCommands([{ name: "model" }, { name: "compact" }, { name: "context" }], ["anthropic-skills:pdf", "deep-research", "mcp"]);
  it("ranks prefix matches first", () => expect(filterCommands(all, "co").map((c) => c.name)).toEqual(["compact", "context"]));
  it("matches after a plugin namespace", () => expect(filterCommands(all, "pdf").map((c) => c.name)).toEqual(["anthropic-skills:pdf"]));
  it("falls back to substring matches", () => expect(filterCommands(all, "research").map((c) => c.name)).toEqual(["deep-research"]));
  it("lists everything for a bare slash", () => expect(filterCommands(all, "", 2)).toHaveLength(2));
});

describe("slashQuery", () => {
  it("detects a command being typed", () => expect(slashQuery("/mo", 3)).toBe("mo"));
  it("detects a bare slash", () => expect(slashQuery("/", 1)).toBe(""));
  it("stops after a space (arguments)", () => expect(slashQuery("/model sonnet", 13)).toBeNull());
  it("ignores normal text and mid-text cursors", () => {
    expect(slashQuery("hello /mo", 9)).toBeNull();
    expect(slashQuery("/mo", 1)).toBeNull();
  });
});
