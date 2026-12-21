# Obsaude

*Obsidian + Claude = Obsaude. It's absurd how well they work together.*

Obsaude brings [Claude Code](https://code.claude.com) into Obsidian. Claude Code keeps running in **tmux**, just like in your terminal, while Obsidian gives you:

- **Sessions panel**: start new Claude Code sessions rooted at your vault, see which are running, close them (kills the tmux session) to **archive** them, resume archived ones, and adopt sessions you already started in tmux.
- **Chat view**: a rich chat with any session. Markdown rendering, clickable `[[wikilinks]]`, collapsible tool calls and thinking, and **image/file attachments** (paste, drag & drop or the paperclip).
- **Ask about selection**: select text in a note, right-click → *Ask Claude about selection*, then pick an active session or start a new one. The request carries the selection, the note path and the line range.
- **Artifacts become notes**: when you ask for an "artifact", Claude writes an Obsidian note (default folder `Claude/`), which opens automatically.
- **Obsidian CLI**: sessions are told about the `obsidian` CLI, so Claude can search, query properties/tags, open notes, etc.
- **Archive transcripts**: closing a session exports the conversation as a note in `Claude/Archive/`.

> Desktop only (needs tmux and Claude Code on the same machine). Works on macOS and Linux.

## How it works

```
Obsidian ──(tmux new-session / paste-buffer / send-keys)──▶ tmux ──▶ claude --session-id <uuid>
   ▲                                                                         │
   └──────────── tails ~/.claude/projects/<vault>/<uuid>.jsonl ◀─────────────┘
```

- New sessions run `claude --session-id <uuid> --name <name> --append-system-prompt <obsaude prompt>` through your login shell (`$SHELL -ilc`), inside a detached tmux session named `obsaude-<name>` whose working directory is the vault root.
- Messages are pasted into the TUI with tmux bracketed paste and submitted with Enter. Slash commands (`/compact`, `/model`, …) are typed so they execute.
- Replies are read from Claude Code's JSONL transcript, so the chat shows structured messages and tool calls, not scraped terminal output.
- Attachments are saved into the vault (`Claude/attachments/`) and passed to Claude as absolute paths; Claude reads them with its Read tool (images are visible to it).
- When Claude Code shows a dialog (trust this folder, bypass-permissions warning, permission prompts…), the chat view opens a **terminal panel** with a live snapshot of the pane and buttons for ↑ ↓ Enter Esc Tab 1 2 3 y n.
- You can always `tmux attach -t obsaude-<name>` from a terminal (right-click a session → *Copy tmux attach command*).

## Install

Not in the community plugin list (yet). Either:

**From a release:** download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/juelg/obsaude/releases) into `<vault>/.obsidian/plugins/obsaude/`, then enable *Obsaude* under *Settings → Community plugins*.

**With BRAT:** add `juelg/obsaude` as a beta plugin.

**From source:**

```sh
git clone https://github.com/juelg/obsaude
cd obsaude && npm install && npm run build
mkdir -p "<vault>/.obsidian/plugins/obsaude"
cp main.js manifest.json styles.css "<vault>/.obsidian/plugins/obsaude/"
```

Requirements: `tmux` and `claude` installed and logged in. Optional: the [Obsidian CLI](https://help.obsidian.md/cli) enabled in Obsidian's settings.

### Flatpak (Linux)

The **Flatpak** build of Obsidian (Flathub, `md.obsidian.Obsidian`) runs in a sandbox with its own `/usr`, `/tmp` and process list. It can't see the `tmux` and `claude` installed on your system, so starting a session fails with `spawn tmux ENOENT`.

Obsaude detects Flatpak and runs tmux on the host through `flatpak-spawn --host`. Flatpak only allows that once you grant the permission:

```sh
flatpak override --user --talk-name=org.freedesktop.Flatpak md.obsidian.Obsidian
```

Then restart Obsidian. Undo it with `flatpak override --user --reset md.obsidian.Obsidian`.

> ⚠️ This permission lets Obsidian, and **every plugin in the vault**, run any command on your machine as you. The Flatpak already gives Obsidian access to your home folder, but this still removes most of what the sandbox protected. If you don't want that, use the `.deb`, AppImage or Snap build instead.

Inside Flatpak, `$SHELL` is the sandbox's `/bin/sh`, so the *Shell* setting defaults to empty. Empty means your login shell, which Obsaude looks up on the host. If you set the shell setting to `/bin/sh` earlier, clear it.

The **Snap** build is published with classic confinement. It isn't sandboxed and needs no extra setup.

## Usage

| What | How |
| --- | --- |
| Open the sessions panel | Ribbon 🤖 icon or *Obsaude: Show Claude sessions* |
| New session | *New session* button or *Obsaude: New Claude session* |
| Chat | Click a session; switch sessions with the dropdown in the chat header |
| Attach | Paste or drop images/files, paperclip, *attach current note* button, or drag notes from the file explorer |
| Ask about a selection | Select text → right-click → *Ask Claude about selection* (also a command you can bind to a hotkey) |
| Close & archive | Archive icon on a session (kills tmux, exports transcript) |
| Resume | ▶ on a stopped session, ↺ on an archived one, or just send a message |
| Adopt a session you started yourself | Import icon in the panel or *Obsaude: Adopt a running Claude session from tmux* (session must run in tmux with its cwd inside the vault) |
| Interrupt Claude | ■ button in the chat header (sends Esc) |
| Slash commands | Type `/` in the chat box for suggestions (built-ins plus your skills, plugins and custom commands); ↑/↓ to choose, Tab or Enter to complete, Enter again to send. Commands that open a picker (e.g. `/model` without a name) are answered in the terminal panel. Note: `/model <name>` also saves that model as your default for new sessions. |

### First run

On a machine where Claude Code has not been used in the vault before, it asks whether you trust the folder. With *bypassPermissions* it also shows a one-time warning. These dialogs appear in the chat's terminal panel: use ↓ and Enter to accept. Any `tmux attach` works too.

## Settings

| Setting | Default | Notes |
| --- | --- | --- |
| tmux binary | `tmux` | Use an absolute path if Obsidian can't find it (macOS GUI apps often lack Homebrew's PATH; `/opt/homebrew/bin` and `/usr/local/bin` are added automatically). |
| Claude command | `claude` | Runs through your login shell. |
| Shell | `$SHELL` (empty in Flatpak) | Started as `-ilc`. Empty uses your login shell. |
| Permission mode | `auto` | Claude Code's auto mode: safe actions run without asking, risky ones are blocked or prompted. Answer prompts in the terminal panel. `bypassPermissions` skips all prompts. |
| Model / extra arguments | – | Passed to `claude`. |
| Artifact folder | `Claude` | Where artifact notes go; new notes there open automatically. |
| Attachment folder | `Claude/attachments` | |
| Archive folder | `Claude/Archive` | Transcript notes of archived sessions. |
| Custom instructions | – | Appended to every session's system prompt. |

Sessions you **adopt** keep the system prompt they were started with, so they don't know about the artifact convention unless you tell them.

## Development

```sh
npm install
npm run dev      # watch build -> main.js
npm test         # unit tests (vitest)
npm run build    # typecheck + production build
```

Symlink the repo into a test vault's `.obsidian/plugins/obsaude` and use the *Hot Reload* plugin for a fast loop.

Source layout:

| File | Purpose |
| --- | --- |
| `src/main.ts` | Plugin entry: commands, context menu, view registration, archive export, artifact auto-open |
| `src/sessions.ts` | Session manager: create/resume/archive/adopt, sending, pane state detection |
| `src/tmux.ts` | tmux CLI wrapper |
| `src/host.ts` | Runs commands on the host (`flatpak-spawn --host` inside Flatpak) |
| `src/transcript.ts` | JSONL transcript tailer and chat model |
| `src/discover.ts` | Finds Claude Code processes running in tmux |
| `src/prompt.ts` | System prompt and message formatting (attachments, selections) |
| `src/archive.ts` | Transcript → Markdown note |
| `src/views/` | Sessions panel and chat view |

Releases: bump `version` in `manifest.json`, `package.json` and `versions.json`, then push a tag with the same version (e.g. `0.1.0`). The release workflow attaches `main.js`, `manifest.json` and `styles.css`.

## License

MIT
