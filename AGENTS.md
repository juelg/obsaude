# Agent handover: Obsaude

Obsaude is an Obsidian plugin (desktop only) that drives Claude Code sessions running in **tmux**, from inside Obsidian. User-facing docs are in `README.md`; this note covers how the plugin works internally, what has and hasn't been verified, and how to test changes.

## What the user asked for

1. Start new Claude Code sessions in tmux, with the vault as working directory.
2. List the active sessions. Closing one kills its tmux session and **archives** it, and also exports the transcript as a note.
3. A rich chat window per session, like the Claude app, with attachments such as images.
4. "Artifacts" become **Obsidian notes** (default folder `Claude/`). The agent may also use the **Obsidian CLI**.
5. **Ask about selection**: right-click selected text in a note → pick an active session or start a new one → the request is sent with the selection and the note as context.
6. Repo `juelg/obsaude`, **atomic commits**.

Decisions the user made (don't change them without asking):
- Default permission mode is `auto` (was `bypassPermissions` until 2026-12-21).
- Archiving exports a transcript note.
- The artifact folder is `Claude/`.

## Architecture

```
Obsidian plugin ──spawn tmux──▶ tmux session "obsaude-<name>" ──▶ $SHELL -ilc 'exec claude --session-id <uuid> …'
      ▲                                                                   │
      └──── polls ~/.claude/projects/<cwd-encoded>/<uuid>.jsonl ◀─────────┘
```

- **Input**: `tmux load-buffer` + `paste-buffer -p` (bracketed paste), then `send-keys Enter`. Slash commands (`/compact`) are typed with `send-keys -l` instead, because pasted text isn't run as a command.
- **Output**: the chat view tails Claude Code's JSONL transcript (`TranscriptModel` folds the entries into chat items). Nothing is scraped from the terminal, except to detect the pane state.
- **Pane state**: `capture-pane` output is classified as `dialog | busy | ready | unknown` (`classifyPane` in `src/sessions.ts`). When it's `dialog`, the chat view auto-opens a terminal panel with key buttons.
- **System prompt**: `--append-system-prompt` (`src/prompt.ts`) tells Claude to create artifacts as notes, use `[[wikilinks]]`, use the Obsidian CLI, read attachments by path, and interpret selection quotes.
- **Attachments**: saved into the vault (`Claude/attachments/`). Their absolute paths are appended to the message under the header `Attached files (read them with the Read tool):`. `splitAttachments` reverses this so the chat can show the files.
- **Persistence**: plugin `data.json` = `{ settings, sessions: SessionRecord[] }`. Whether a session is running is computed from `tmux list-sessions` every 5 s.

### File map

| File | Role |
| --- | --- |
| `src/main.ts` | Plugin entry: commands, editor context menu, view registration, `openChat`, archive export, artifact auto-open (`vault.on("create")`, registered after layout-ready) |
| `src/sessions.ts` | `SessionManager`: create / resume / archive / remove / adopt / send / pane state. Emits `"changed"` |
| `src/tmux.ts` | tmux CLI wrapper. Methods take a **target** (`=name:` or a pane id such as `%3`) |
| `src/host.ts` | Flatpak detection; routes host commands through `flatpak-spawn --host`; login-shell lookup |
| `src/transcript.ts` | `JsonlTailer` (incremental reads) and `TranscriptModel` (entries → `ChatItem[]`, turn state, AI title) |
| `src/discover.ts` | Finds running Claude processes via `<config>/sessions/<pid>.json`, used by "adopt" |
| `src/prompt.ts` | System prompt, attachment block, selection request format |
| `src/archive.ts` | Transcript → Markdown note |
| `src/views/chatView.ts` | Chat `ItemView`: render, composer, attachments, terminal panel, 700 ms polling (guarded against overlap) |
| `src/views/sessionsView.ts` | Sessions sidebar (active, archived, context menu) |
| `src/modals.ts` | New session, confirm, ask-about-selection, adopt (SuggestModal) |
| `src/settings.ts` | Settings and settings tab |
| `scripts/e2e-session.ts` | End-to-end test of the session layer against real tmux + Claude |

## Facts about Claude Code these features rely on

These were checked against Claude Code v2.1.x. They're the most likely things to break when Claude Code updates.

- Transcripts live at `~/.claude/projects/<cwd with every non-alphanumeric char replaced by "-">/<session-id>.jsonl`, or under `$CLAUDE_CONFIG_DIR`. `findTranscript` falls back to scanning every project dir.
- Each assistant content block is written as **its own line** (same `message.id`). `stop_reason: "end_turn"` marks the end of a turn. Tool results arrive as `type:"user"` entries with `tool_result` blocks.
- Slash commands: `/compact` writes a plain user entry `"/compact"`, an `isCompactSummary` user entry (the summary), the `<command-name>` envelope, then `<local-command-stdout>` (which can contain ANSI codes). `/exit` writes **only** the envelope and stdout. No assistant entry follows either, so command output marks the end of the turn.
- Pasted input is recorded wrapped as `<pasted_content id="xxxx">…</pasted_content id="xxxx">` with leading newlines. `unwrapPasted` strips this.
- Other entry types: `ai-title` (`aiTitle`) gives a conversation title. `isMeta` entries, `<command-name>` and `<local-command-stdout>` envelopes, and `[Request interrupted by user]` are handled specially.
- `claude --resume <id>` keeps the **same** session id and appends to the same file.
- `<config>/sessions/<pid>.json` holds `{pid, sessionId, cwd, kind:"interactive", tmux:"<session>:@<win>.%<pane>", name, status}`. This is **undocumented internal state**, so adopting is best-effort.
- First-run dialogs (onboarding theme picker, the "trust this folder" prompt, the bypass-permissions warning) **default to "No, exit"**. The user has to press ↓ then Enter. Dialog text contains `Enter to confirm` / `Esc to cancel` / `Press Enter to continue`.
- While Claude works the pane shows `esc to interrupt`. The input prompt line starts with `❯`.
- `--name <name>` sets the session display name.

## Testing

### 1. Unit tests and build (always run these)

```sh
npm install
npm test          # vitest: transcript model, tailer, prompt formatting, pane classifier, discovery parser, archive export, shell quoting
npm run build     # tsc typecheck + esbuild → main.js
```

### 2. End-to-end without Obsidian (needs `tmux` and a logged-in `claude`)

```sh
npm run e2e                # throwaway vault in $TMPDIR
npm run e2e -- /some/dir   # or a specific folder
```

The script starts a session through `SessionManager` and accepts first-run dialogs. It then sends a message with a red PNG attached and asks for an artifact. It checks that a note was created in `Claude/`, archives the session (and checks tmux is gone), then prints the exported transcript. It exits non-zero on failure. This costs a little Claude usage.

To test adopting by hand:
```sh
cd <vault> && tmux new-session -d -s handmade -- claude
```
Then call `SessionManager.discoverUnmanaged()`, or use the command in Obsidian. Note: when this runs *inside* another Claude Code session, the child process may inherit the parent's session id through env, so pass `--session-id` explicitly.

### 3. Manual test in real Obsidian (passed on Obsidian 1.14.5 / macOS, 2026-11-01)

Install into a test vault:
```sh
npm run build
mkdir -p <vault>/.obsidian/plugins/obsaude
cp main.js manifest.json styles.css <vault>/.obsidian/plugins/obsaude/   # or symlink the repo + Hot Reload plugin
```
Enable the plugin, open the developer console (Ctrl/Cmd+Shift+I), then go through this checklist:

- [ ] Ribbon 🤖 opens the **sessions panel** (left sidebar).
- [ ] **New session** (with and without a first message) starts tmux `obsaude-<name>` (`tmux ls`), and the chat opens in the right sidebar.
- [ ] First run: the terminal panel auto-opens on the trust/bypass dialogs. ↓ + Enter accepts, and the panel closes again.
- [ ] Sending a message shows a pending bubble, then the real message. The status reads "Claude is working…", then the reply renders as Markdown. Tool calls are collapsible.
- [ ] `[[wikilinks]]` in replies open notes.
- [ ] Paste an image (clipboard), drop a file, use the paperclip, and "attach current note". Chips show; after sending, thumbnails appear in the bubble and Claude describes the image.
- [ ] Ask for "an artifact summarizing X" → a note appears in `Claude/` and opens in a new tab.
- [ ] Select text in a note → right-click → **Ask Claude about selection**. Test both an existing session and "+ New session" (the new session gets the request as its first prompt).
- [ ] `/compact` (or another slash command) sent from the chat runs.
- [ ] Interrupt (■) stops a running turn.
- [ ] **Close & archive** kills tmux, the session moves to Archived, and a transcript note appears in `Claude/Archive/`.
- [ ] Resume from the archive (↺) and resume a stopped session (▶, e.g. after `/exit`). Sending a message to a stopped session auto-resumes it.
- [ ] Adopt: start `claude` in tmux in the vault by hand → the import icon in the panel → it shows up and the chat works.
- [ ] Reload Obsidian: sessions and open chat tabs restore.
- [ ] macOS: Obsidian finds tmux (PATH). If it doesn't, check the `tmuxPath` setting.

#### Driving Obsidian from a script (how the checklist was run)

You can run the checklist without touching the user's own Obsidian. Start a **second instance** with its own profile and a DevTools port, then drive it over CDP:

```sh
U=$TMPDIR/obs-userdata; V=$TMPDIR/vault        # V has .obsidian/plugins/obsaude (symlinks) + community-plugins.json
echo "{\"vaults\":{\"0bsaudetest00001\":{\"path\":\"$V\",\"ts\":0,\"open\":true}}}" > $U/obsidian.json
/Applications/Obsidian.app/Contents/MacOS/Obsidian --user-data-dir=$U --remote-debugging-port=9333
```

Then call `Runtime.evaluate` on the `app://obsidian.md/index.html` page (not the `about:blank` settings window) with things like `app.plugins.enablePluginAndSave("obsaude")` or `app.plugins.plugins.obsaude.sessions`. Use `Page.captureScreenshot` for visuals. Gotchas:
- Clicking "Trust author and enable plugins" reloads the window.
- On macOS the editor context menu is **native** by default and isn't in the DOM. Use `app.vault.setConfig("nativeMenus", false)`, then send a trusted right-click with `Input.dispatchMouseEvent`. A synthetic `contextmenu` event doesn't open the menu.
- Reload the plugin after a rebuild with `app.plugins.disablePlugin` / `enablePlugin`. Modals from the old instance stay open, so close them first.

#### Obsidian API pitfalls found in the real-app run
- `Modal.open()` writes `this.selection` (the DOM selection it restores on close). Don't name modal fields `selection`. Other Modal-owned fields: `win`, `scope`, `titleEl`, `isOpen`, `shouldRestoreSelection`.
- Background tabs restored on startup are **deferred**: `leaf.view` is a placeholder (`leaf.isDeferred`). Read per-leaf data from `leaf.getViewState().state` instead of from the view.
- The status bar is `position: fixed` in the bottom-right corner and covers the bottom ~28px of whatever is there.

### 4. UI rendering without Obsidian

The views were smoke-tested by bundling them with esbuild aliases into Chromium, using Playwright:
- `obsidian` → a stub (`ItemView`, `MarkdownRenderer` and so on).
- `fs`/`os`/`path`/`child_process`/`crypto` → in-memory stubs serving a fixture transcript.

It also polyfilled Obsidian's DOM helpers (`createDiv`, `createEl`, `empty`, `setText`, `addClass`, `toggleClass`, `toggle`, `el.on(type, selector, fn)`) and drove the views with a fake `plugin.sessions`. The harness isn't committed. Rebuild it if you need it; the real-Obsidian checklist above is more valuable.

## Known gaps and ideas

- Tested in real Obsidian only with the default theme, on macOS. Other themes and Linux haven't been tried.
- Flatpak Obsidian: the sandbox has its own `/usr`, `/tmp` and PID namespace. tmux runs via `flatpak-spawn --host` (needs `--talk-name=org.freedesktop.Flatpak`), the shell defaults to the host login shell, and adopt skips the PID liveness check. The host commands were checked from inside the sandbox; the full plugin hasn't been run in Flatpak Obsidian yet.
- The Obsidian CLI command name defaults to `obsidian`. Its availability isn't checked.
- Adopted sessions don't get the Obsaude system prompt.
- Busy detection mixes transcript `stop_reason` with pane scraping. Messages queued while Claude is busy may briefly show as pending.
- `classifyPane` matches `Esc to cancel` / `Do you want to proceed?`, so some in-TUI menus count as "dialog". That's harmless: the terminal panel just opens.
- Possible next steps: hotkey for focusing the chat input, inline comment markers in notes (like Claude's comment UI), streaming partial output from the pane while a turn is in progress, a model/permission switch per session, and an ESLint config matching Obsidian's review guidelines before submitting to the community store.

## Conventions

- Keep commits **atomic** (one feature or fix per commit), with an imperative subject.
- Don't put model identifiers in commits or code.
- Run `npm test && npm run build` before pushing. CI (`.github/workflows/ci.yml`) runs the same.
- Release: bump the version in `manifest.json`, `package.json` and `versions.json`, then push a tag such as `0.1.1`. `release.yml` drafts a GitHub release with `main.js`, `manifest.json` and `styles.css`.
