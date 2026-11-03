import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({ Events: class {} }));
const { classifyPane } = await import("./sessions");

describe("classifyPane", () => {
  it("detects dialogs", () => expect(classifyPane(" ❯ No, exit\n   Yes, I trust this folder\n Enter to confirm · Esc to cancel")).toBe("dialog"));
  it("detects busy", () => expect(classifyPane("✻ Working… (3s · esc to interrupt)\n❯ ")).toBe("busy"));
  it("detects ready prompt", () => expect(classifyPane("──────\n❯ \n──────\n  ⏵⏵ bypass permissions on")).toBe("ready"));
  it("unknown while booting", () => expect(classifyPane("")).toBe("unknown"));
});

describe("resolveDir", async () => {
  const os = await import("os");
  const { resolveDir } = await import("./sessions");
  it("expands ~ and accepts existing directories", () => expect(resolveDir("~")).toBe(os.homedir()));
  it("rejects missing directories", () => expect(() => resolveDir("/definitely/not/here")).toThrow(/Not a directory/));
});
