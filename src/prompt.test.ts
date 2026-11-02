import { describe, expect, it } from "vitest";
import { formatSelectionRequest, splitAttachments, withAttachments } from "./prompt";

describe("attachments", () => {
  it("round-trips", () => {
    const msg = withAttachments("look at this", ["/v/a.png", "/v/b c.pdf"]);
    expect(splitAttachments(msg)).toEqual({ text: "look at this", paths: ["/v/a.png", "/v/b c.pdf"] });
  });
  it("leaves plain text alone", () => expect(splitAttachments("hi")).toEqual({ text: "hi", paths: [] }));
});

describe("formatSelectionRequest", () => {
  it("quotes the selection and links the note", () => {
    const s = formatSelectionRequest({ notePath: "a/Note.md", selection: "x\ny", fromLine: 3, toLine: 4 }, "why?");
    expect(s).toContain("[[a/Note]]");
    expect(s).toContain("lines 3-4");
    expect(s).toContain("> x\n> y");
    expect(s.endsWith("why?")).toBe(true);
  });
});
