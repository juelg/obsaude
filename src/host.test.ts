import { describe, expect, it } from "vitest";
import { explainSandboxFailure, flatpakPermissionCommand, hostCommand, shellFromPasswd } from "./host";

describe("hostCommand", () => {
  it("runs directly outside Flatpak", () => expect(hostCommand("tmux", ["-V"], false)).toEqual(["tmux", ["-V"]]));
  it("goes through flatpak-spawn --host inside Flatpak", () =>
    expect(hostCommand("tmux", ["ls", "-F", "#{session_name}"], true)).toEqual(["flatpak-spawn", ["--host", "tmux", "ls", "-F", "#{session_name}"]]));
});

describe("explainSandboxFailure", () => {
  const portal = "Portal call failed: org.freedesktop.DBus.Error.ServiceUnknown\nHint: --host only works when the Flatpak is allowed to talk to org.freedesktop.Flatpak";
  it("explains a missing permission", () => expect(explainSandboxFailure(portal, true)).toContain(flatpakPermissionCommand()));
  it("explains a missing flatpak-spawn", () => expect(explainSandboxFailure("tmux: spawn flatpak-spawn ENOENT", true)).not.toBeNull());
  it("ignores ordinary tmux errors", () => expect(explainSandboxFailure("can't find session: x", true)).toBeNull());
  it("is silent outside Flatpak", () => expect(explainSandboxFailure(portal, false)).toBeNull());
});

describe("flatpakPermissionCommand", () => {
  it("names the app", () =>
    expect(flatpakPermissionCommand("md.obsidian.Obsidian")).toBe("flatpak override --user --talk-name=org.freedesktop.Flatpak md.obsidian.Obsidian"));
});

describe("shellFromPasswd", () => {
  it("reads the shell field", () => expect(shellFromPasswd("tobi:x:1000:1000:T J:/home/tobi:/usr/bin/zsh\n")).toBe("/usr/bin/zsh"));
  it("returns empty on garbage", () => expect(shellFromPasswd("")).toBe(""));
});
