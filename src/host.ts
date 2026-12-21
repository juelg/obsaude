import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";

/**
 * Running processes on the host when Obsidian is sandboxed.
 *
 * The Flatpak build of Obsidian runs in a sandbox with its own /usr, its own /tmp and its own PID
 * namespace: host binaries such as tmux are invisible, and host PIDs can't be signalled. Commands
 * are therefore routed through `flatpak-spawn --host`, which needs the app to be allowed to talk to
 * org.freedesktop.Flatpak (see FLATPAK_PERMISSION_COMMAND).
 */

/** True when Obsidian runs inside a Flatpak sandbox. */
export function inFlatpak(): boolean {
  return !!process.env.FLATPAK_ID || fs.existsSync("/.flatpak-info");
}

/** Command that grants the Flatpak permission flatpak-spawn --host needs. */
export function flatpakPermissionCommand(appId = process.env.FLATPAK_ID || "md.obsidian.Obsidian"): string {
  return `flatpak override --user --talk-name=org.freedesktop.Flatpak ${appId}`;
}

/** The [command, args] that runs `binary args…` on the host. */
export function hostCommand(binary: string, args: string[], flatpak = inFlatpak()): [string, string[]] {
  return flatpak ? ["flatpak-spawn", ["--host", binary, ...args]] : [binary, args];
}

/** A user-facing explanation when a host command failed because of the Flatpak sandbox, else null. */
export function explainSandboxFailure(errorText: string, flatpak = inFlatpak()): string | null {
  if (!flatpak) return null;
  if (/org\.freedesktop\.Flatpak|--host only works|ServiceUnknown/.test(errorText) || /spawn flatpak-spawn ENOENT/.test(errorText)) {
    return (
      "Obsidian runs as a Flatpak and is not allowed to start programs on the host, so it can't run tmux. " +
      `Allow it with \`${flatpakPermissionCommand()}\` and restart Obsidian.`
    );
  }
  return null;
}

/** Run a short command on the host and return its stdout. */
export function execHost(binary: string, args: string[], timeoutMs = 10_000): Promise<string> {
  const [cmd, argv] = hostCommand(binary, args);
  return new Promise((resolve, reject) => {
    execFile(cmd, argv, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/** Parse the shell field of a passwd line (`name:x:uid:gid:gecos:home:shell`). */
export function shellFromPasswd(line: string): string {
  const fields = line.trim().split(":");
  return fields.length >= 7 ? fields[6] : "";
}

/**
 * The user's login shell on the host, or "" if it can't be found.
 * Inside Flatpak, $SHELL and /etc/passwd describe the sandbox (usually /bin/sh), so ask the host.
 */
export async function hostLoginShell(): Promise<string> {
  if (!inFlatpak()) return process.env.SHELL || os.userInfo().shell || "";
  try {
    return shellFromPasswd(await execHost("getent", ["passwd", String(os.userInfo().uid)]));
  } catch {
    return "";
  }
}
