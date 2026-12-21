import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({ Events: class {} }));
const { classifyPane } = await import("./sessions");

describe("classifyPane", () => {
  it("detects dialogs", () => expect(classifyPane(" ❯ No, exit\n   Yes, I trust this folder\n Enter to confirm · Esc to cancel")).toBe("dialog"));
  it("detects lowercase dialog hints (Claude Code 2.1.3xx)", () =>
    expect(classifyPane(" Trust this folder?\n ❯ No, exit\n   Yes, I trust this folder\n enter to confirm · esc to cancel")).toBe("dialog"));
  it("detects busy", () => expect(classifyPane("✻ Working… (3s · esc to interrupt)\n❯ ")).toBe("busy"));
  it("detects ready prompt", () => expect(classifyPane("──────\n❯ \n──────\n  ⏵⏵ bypass permissions on")).toBe("ready"));
  it("unknown while booting", () => expect(classifyPane("")).toBe("unknown"));
});
