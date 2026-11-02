import { describe, expect, it } from "vitest";
import { safeFileName, transcriptToMarkdown } from "./archive";
import { withAttachments } from "./prompt";
import type { SessionRecord } from "./sessions";

const rec: SessionRecord = { id: "abc", name: "Test", tmux: "obsaude-test", cwd: "/v", createdAt: 0, status: "archived", archivedAt: 0 };

describe("transcriptToMarkdown", () => {
  it("renders messages, groups tools and embeds vault attachments", () => {
    const md = transcriptToMarkdown(
      rec,
      [
        { kind: "user", uuid: "1", ts: "", text: withAttachments("see", ["/v/img/a.png"]), images: [] },
        { kind: "tool", uuid: "2", ts: "", id: "t", name: "Bash", input: { command: "ls -la\nmore" } },
        { kind: "assistant", uuid: "3", ts: "", text: "ok" },
      ],
      "/v",
    );
    expect(md).toContain("session_id: abc");
    expect(md).toContain("![[img/a.png]]");
    expect(md).toContain("> - `Bash` ls -la");
    expect(md).toContain("## 🤖 Claude\n\nok");
  });
});

describe("safeFileName", () => {
  it("strips forbidden characters", () => expect(safeFileName('a/b: "c"?')).toBe("a b c"));
});
