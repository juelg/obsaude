import { describe, expect, it } from "vitest";
import { PATH_IN_TEXT, resolveVaultPath } from "./links";

const vault = "/home/u/repo/agent/vault";
const files = new Set(["Notes/foo.md", "Where we stand.md", "attachments/plot.png"]);
const exists = (p: string) => files.has(p);
const r = (raw: string, cwd = "/home/u/repo") => resolveVaultPath(raw, vault, cwd, exists);

describe("resolveVaultPath", () => {
  it("resolves paths relative to the session cwd", () => expect(r("agent/vault/Notes/foo.md")).toBe("Notes/foo.md"));
  it("resolves absolute paths", () => expect(r("/home/u/repo/agent/vault/Notes/foo.md")).toBe("Notes/foo.md"));
  it("resolves vault-relative paths", () => expect(r("Notes/foo.md")).toBe("Notes/foo.md"));
  it("handles spaces, file:// and encoding", () => {
    expect(r("agent/vault/Where we stand.md")).toBe("Where we stand.md");
    expect(r("file:///home/u/repo/agent/vault/Where%20we%20stand.md")).toBe("Where we stand.md");
  });
  it("strips punctuation and line numbers", () => {
    expect(r("agent/vault/Notes/foo.md:12,")).toBe("Notes/foo.md");
    expect(r("`Notes/foo.md`.")).toBe("Notes/foo.md");
  });
  it("rejects files outside the vault, missing files and URLs", () => {
    expect(r("src/main.py")).toBeNull();
    expect(r("agent/vault/Notes/missing.md")).toBeNull();
    expect(r("agent/vault/../vault/../secret.md")).toBeNull();
    expect(r("https://example.com/Notes/foo.md")).toBeNull();
  });
});

describe("PATH_IN_TEXT", () => {
  it("finds paths in prose", () => {
    const text = "Updated agent/vault/Notes/foo.md and /home/u/x/y.png:3, see also e.g. or 3.5.";
    expect(text.match(PATH_IN_TEXT)).toEqual(["agent/vault/Notes/foo.md", "/home/u/x/y.png:3"]);
  });
});
