import { spawn } from "child_process";
import { explainSandboxFailure, hostCommand } from "./host";

/** Directories GUI apps (esp. on macOS) often miss in PATH. */
const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/home/linuxbrew/.linuxbrew/bin"];

function env(): NodeJS.ProcessEnv {
  const parts = (process.env.PATH || "").split(":").filter(Boolean);
  for (const p of EXTRA_PATH) if (!parts.includes(p)) parts.push(p);
  return { ...process.env, PATH: parts.join(":") };
}

export class TmuxError extends Error {
  constructor(message: string, public code: number | null, public stderr: string) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Thin promise wrapper around the tmux CLI. */
export class Tmux {
  constructor(public binary: string = "tmux") {}

  run(args: string[], input?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      let child;
      try {
        const [cmd, argv] = hostCommand(this.binary, args);
        child = spawn(cmd, argv, { env: env() });
      } catch (e) {
        reject(e);
        return;
      }
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", (e) => {
        const msg = `tmux: ${e.message}`;
        reject(new TmuxError(explainSandboxFailure(msg) ?? msg, null, stderr));
      });
      child.on("close", (code) => {
        if (code === 0) resolve(stdout);
        else reject(new TmuxError(explainSandboxFailure(stderr) ?? `tmux ${args[0]} failed: ${stderr.trim() || code}`, code, stderr));
      });
      if (input !== undefined) child.stdin.end(input);
      else child.stdin.end();
    });
  }

  async version(): Promise<string> {
    return (await this.run(["-V"])).trim();
  }

  async hasSession(name: string): Promise<boolean> {
    try {
      await this.run(["has-session", "-t", `=${name}`]);
      return true;
    } catch {
      return false;
    }
  }

  async listSessions(): Promise<string[]> {
    try {
      const out = await this.run(["list-sessions", "-F", "#{session_name}"]);
      return out.split("\n").map((l) => l.trim()).filter(Boolean);
    } catch {
      // "no server running" -> no sessions
      return [];
    }
  }

  /** Start a detached session running `command` (a single shell string) in `cwd`. */
  async newSession(name: string, cwd: string, argv: string[], size = { width: 200, height: 50 }): Promise<void> {
    await this.run([
      "new-session", "-d", "-s", name, "-c", cwd,
      "-x", String(size.width), "-y", String(size.height),
      "--", ...argv,
    ]);
  }

  async killSession(name: string): Promise<void> {
    await this.run(["kill-session", "-t", `=${name}`]);
  }

  /** Target for the active pane of a session (exact name match). */
  static sessionTarget(name: string): string {
    return `=${name}:`;
  }

  /** Paste literal (possibly multi-line) text into a pane using bracketed paste, then press Enter. */
  async sendText(target: string, text: string, submit = true): Promise<void> {
    const buf = `obsaude-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await this.run(["load-buffer", "-b", buf, "-"], text);
    await this.run(["paste-buffer", "-p", "-d", "-b", buf, "-t", target]);
    if (submit) {
      // Give the TUI a moment to process the paste before submitting.
      await sleep(Math.min(1500, 200 + text.length / 50));
      await this.sendKeys(target, "Enter");
    }
  }

  /** Type text literally (as keystrokes, not a paste), optionally pressing Enter. */
  async typeText(target: string, text: string, submit = true): Promise<void> {
    await this.run(["send-keys", "-t", target, "-l", "--", text]);
    if (submit) {
      await sleep(150);
      await this.sendKeys(target, "Enter");
    }
  }

  async sendKeys(target: string, ...keys: string[]): Promise<void> {
    await this.run(["send-keys", "-t", target, ...keys]);
  }

  /** Return the visible contents of a pane (plus `history` lines of scrollback). */
  async capturePane(target: string, history = 0): Promise<string> {
    const args = ["capture-pane", "-p", "-J", "-t", target];
    if (history > 0) args.push("-S", `-${history}`);
    return this.run(args);
  }
}
