import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { JsonlTailer, TranscriptModel, projectDirName } from "./transcript";

const user = (content: unknown, extra = {}) => ({ type: "user", uuid: "u" + Math.random(), message: { role: "user", content }, ...extra });
const asst = (content: unknown[], stop_reason: string | null) => ({
  type: "assistant",
  uuid: "a" + Math.random(),
  message: { role: "assistant", content, stop_reason },
});

describe("TranscriptModel", () => {
  it("folds a tool round trip and tracks turn state", () => {
    const m = new TranscriptModel();
    m.add(user("hi"));
    expect(m.state).toBe("busy");
    m.add(asst([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }], "tool_use"));
    m.add(user([{ type: "tool_result", tool_use_id: "t1", content: "a\nb" }]));
    m.add(asst([{ type: "text", text: "done" }], "end_turn"));
    expect(m.state).toBe("idle");
    expect(m.items.map((i) => i.kind)).toEqual(["user", "tool", "assistant"]);
    const tool = m.items[1];
    expect(tool.kind === "tool" && tool.result).toBe("a\nb");
  });

  it("hides meta and envelopes, shows slash commands", () => {
    const m = new TranscriptModel();
    m.add(user("caveat", { isMeta: true }));
    m.add(user("<command-name>/clear</command-name><command-args></command-args>"));
    m.add(user("<local-command-stdout></local-command-stdout>"));
    expect(m.items).toEqual([expect.objectContaining({ kind: "system", text: "/clear" })]);
  });

  it("folds /compact: typed command, summary, ANSI output", () => {
    const m = new TranscriptModel();
    m.add(user("/compact"));
    expect(m.state).toBe("busy");
    m.add(user("This session is being continued…", { isCompactSummary: true, isVisibleInTranscriptOnly: true }));
    m.add(user("<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>"));
    m.add(user("<local-command-stdout>\x1b[2mCompacted (ctrl+o to see full summary)\x1b[22m</local-command-stdout>"));
    expect(m.state).toBe("idle");
    expect(m.items.map((i) => [i.kind, "text" in i ? i.text : ""])).toEqual([
      ["user", "/compact"],
      ["system", "Conversation compacted"],
      ["system", "Compacted (ctrl+o to see full summary)"],
    ]);
  });

  it("handles interrupts and images", () => {
    const m = new TranscriptModel();
    m.add(user([{ type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }]));
    m.add(user([{ type: "text", text: "[Request interrupted by user]" }]));
    expect(m.state).toBe("idle");
    const u = m.items[0];
    expect(u.kind === "user" && u.images).toEqual(["data:image/png;base64,AAA"]);
  });

  it("unwraps pasted content", () => {
    const m = new TranscriptModel();
    m.add(user('\n\n<pasted_content id="2cfc">\nhello\nworld\n</pasted_content id="2cfc">\n'));
    expect(m.items[0]).toMatchObject({ kind: "user", text: "hello\nworld" });
  });

  it("reads the ai title", () => {
    const m = new TranscriptModel();
    m.add({ type: "ai-title", aiTitle: "Plan" });
    expect(m.title).toBe("Plan");
  });
});

describe("JsonlTailer", () => {
  it("reads incrementally and buffers partial lines", () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "obsaude-")), "t.jsonl");
    fs.writeFileSync(f, '{"a":1}\n{"b"');
    const t = new JsonlTailer(f);
    expect(t.read()).toEqual([{ a: 1 }]);
    fs.appendFileSync(f, ':2}\n');
    expect(t.read()).toEqual([{ b: 2 }]);
    expect(t.read()).toEqual([]);
  });
});

describe("projectDirName", () => {
  it("encodes paths like Claude Code", () => expect(projectDirName("/Users/me/My Vault")).toBe("-Users-me-My-Vault"));
});
