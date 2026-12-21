/**
 * End-to-end check of the session layer against real tmux + Claude Code (no Obsidian needed).
 *
 *   npm run e2e -- [vault-dir]
 *
 * Creates a throwaway vault with a red PNG, starts a session, accepts first-run dialogs,
 * sends a message with the image attached and asks for an artifact, waits for the reply,
 * checks the artifact note exists, archives the session and prints the exported transcript.
 * Costs a few cents of Claude usage.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as zlib from "zlib";
import { transcriptToMarkdown } from "../src/archive";
import { withAttachments } from "../src/prompt";
import { SessionManager } from "../src/sessions";
import { DEFAULT_SETTINGS } from "../src/settings";
import { JsonlTailer, TranscriptModel } from "../src/transcript";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function redPng(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(t));
    return Buffer.concat([len, t, c]);
  };
  const w = 32;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(w, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(w).fill([220, 20, 20]).flat())]);
  const raw = Buffer.concat(Array(w).fill(row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

(async () => {
  const vault = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "obsaude-vault-")));
  fs.mkdirSync(vault, { recursive: true });
  fs.writeFileSync(path.join(vault, "red.png"), redPng());
  console.log("vault:", vault);

  const settings = { ...DEFAULT_SETTINGS, tmuxPrefix: "obsaude-e2e" };
  const mgr = new SessionManager({ settings, vaultPath: vault, persist: async () => {}, onArchive: async () => undefined });
  const rec = await mgr.create("e2e");
  console.log("created", rec.tmux, rec.id);

  for (let i = 0; i < 40; i++) {
    const st = await mgr.paneState(rec);
    if (st === "ready") break;
    if (st === "dialog") {
      // Trust-folder (and, with bypassPermissions, the bypass warning) dialogs default to "No": choose the second option.
      await mgr.sendKeys(rec, "Down", "Enter");
      await sleep(1500);
      continue;
    }
    await sleep(500);
  }
  console.log("pane:", await mgr.paneState(rec));

  await mgr.send(
    rec,
    withAttachments(
      "What color is the attached image? Then create an artifact: a short note titled 'Colors' listing 3 shades of that color. Reply in one sentence with a wikilink.",
      [path.join(vault, "red.png")],
    ),
  );

  const model = new TranscriptModel();
  let tailer: JsonlTailer | null = null;
  for (let i = 0; i < 180; i++) {
    await sleep(1000);
    const p = mgr.transcriptPath(rec);
    if (p && !tailer) tailer = new JsonlTailer(p);
    if (tailer) for (const e of tailer.read()) model.add(e);
    if (model.state === "idle" && model.items.some((x) => x.kind === "assistant")) break;
  }
  for (const it of model.items) {
    const detail = it.kind === "tool" ? `${it.name} ${JSON.stringify(it.input).slice(0, 120)}` : "text" in it ? it.text.slice(0, 200) : "";
    console.log(`[${it.kind}]`, detail);
  }

  const artifacts = fs.existsSync(path.join(vault, "Claude")) ? fs.readdirSync(path.join(vault, "Claude")) : [];
  console.log("artifact folder:", artifacts);

  await mgr.archive(rec);
  console.log("tmux alive after archive:", await mgr.tmux.hasSession(rec.tmux));
  console.log("\n--- exported transcript ---\n" + transcriptToMarkdown(rec, model.items, vault));

  const ok = model.items.some((x) => x.kind === "assistant") && artifacts.some((f) => f.endsWith(".md"));
  console.log(ok ? "\nE2E OK" : "\nE2E FAILED");
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
