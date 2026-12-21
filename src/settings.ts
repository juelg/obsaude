import { App, PluginSettingTab, Setting } from "obsidian";
import { inFlatpak } from "./host";
import type ObsaudePlugin from "./main";

export type PermissionMode = "default" | "auto" | "acceptEdits" | "bypassPermissions" | "plan";

export interface ObsaudeSettings {
  /** Absolute path or name of the tmux binary. */
  tmuxPath: string;
  /** Command used to launch Claude Code inside the tmux pane. */
  claudeCommand: string;
  /** Shell used to launch the claude command (login + interactive, so PATH is set up). Empty = the login shell. */
  shell: string;
  /** Prefix for tmux session names created by the plugin. */
  tmuxPrefix: string;
  /** Claude Code config dir (where projects/<cwd>/<session>.jsonl transcripts live). */
  claudeConfigDir: string;
  permissionMode: PermissionMode;
  /** Optional model passed with --model. */
  model: string;
  /** Extra CLI arguments appended to the claude command. */
  extraArgs: string;
  /** Vault folder where "artifacts" (notes created on request) go. */
  artifactFolder: string;
  /** Vault folder for pasted / dropped chat attachments. */
  attachmentFolder: string;
  /** Vault folder for exported transcripts of archived sessions. */
  archiveFolder: string;
  /** Export a markdown transcript note when a session is archived. */
  exportOnArchive: boolean;
  /** Automatically open notes Claude creates in the artifact folder. */
  autoOpenArtifacts: boolean;
  /** Name of the Obsidian CLI binary the agent may use. */
  obsidianCli: string;
  /** Additional instructions appended to the system prompt of every session. */
  customInstructions: string;
  /** Show tool calls in the chat view. */
  showToolCalls: boolean;
}

export const DEFAULT_SETTINGS: ObsaudeSettings = {
  tmuxPath: "tmux",
  claudeCommand: "claude",
  // Inside Flatpak $SHELL is the sandbox's /bin/sh, so default to the host login shell instead.
  shell: inFlatpak() ? "" : process.env.SHELL || "/bin/bash",
  tmuxPrefix: "obsaude",
  claudeConfigDir: process.env.CLAUDE_CONFIG_DIR || "",
  permissionMode: "auto",
  model: "",
  extraArgs: "",
  artifactFolder: "Claude",
  attachmentFolder: "Claude/attachments",
  archiveFolder: "Claude/Archive",
  exportOnArchive: true,
  autoOpenArtifacts: true,
  obsidianCli: "obsidian",
  customInstructions: "",
  showToolCalls: true,
};

export class ObsaudeSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: ObsaudePlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;
    const save = () => this.plugin.saveSettings();

    const text = (name: string, desc: string, key: keyof ObsaudeSettings, placeholder = "") =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addText((t) =>
          t
            .setPlaceholder(placeholder)
            .setValue(String(s[key] ?? ""))
            .onChange(async (v) => {
              (s as unknown as Record<string, unknown>)[key] = v.trim();
              await save();
            }),
        );
    const toggle = (name: string, desc: string, key: keyof ObsaudeSettings) =>
      new Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addToggle((t) =>
          t.setValue(Boolean(s[key])).onChange(async (v) => {
            (s as unknown as Record<string, unknown>)[key] = v;
            await save();
          }),
        );

    new Setting(containerEl).setName("Processes").setHeading();
    text("tmux binary", "Path to tmux. Use an absolute path if Obsidian cannot find it (e.g. /opt/homebrew/bin/tmux).", "tmuxPath", "tmux");
    text("Claude command", "Command that starts Claude Code. Runs through your login shell, so PATH from your shell profile applies.", "claudeCommand", "claude");
    text("Shell", "Shell used to launch Claude inside tmux (started as login + interactive). Leave empty to use your login shell.", "shell", "/bin/zsh");
    text("tmux session prefix", "Sessions are named <prefix>-<name>.", "tmuxPrefix", "obsaude");
    text("Claude config dir", "Where Claude Code stores transcripts. Leave empty for ~/.claude.", "claudeConfigDir", "~/.claude");

    new Setting(containerEl).setName("Claude").setHeading();
    new Setting(containerEl)
      .setName("Permission mode")
      .setDesc("Sessions run unattended in tmux, so prompts can block the chat. Prompts can still be answered from the terminal panel in the chat view.")
      .addDropdown((d) =>
        d
          .addOptions({
            auto: "auto (a classifier approves safe actions)",
            acceptEdits: "acceptEdits",
            bypassPermissions: "bypassPermissions (no prompts at all)",
            default: "default",
            plan: "plan",
          })
          .setValue(s.permissionMode)
          .onChange(async (v) => {
            s.permissionMode = v as PermissionMode;
            await save();
          }),
      );
    text("Model", "Optional --model value (e.g. opus, sonnet). Empty = Claude Code default.", "model");
    text("Extra arguments", "Appended to the claude command line verbatim.", "extraArgs", "--effort high");
    text("Obsidian CLI", "Name/path of the Obsidian CLI the agent may use.", "obsidianCli", "obsidian");
    new Setting(containerEl)
      .setName("Custom instructions")
      .setDesc("Appended to the system prompt of every new session.")
      .addTextArea((t) =>
        t.setValue(s.customInstructions).onChange(async (v) => {
          s.customInstructions = v;
          await save();
        }),
      );

    new Setting(containerEl).setName("Vault").setHeading();
    text("Artifact folder", "Notes Claude creates when asked for an artifact go here.", "artifactFolder", "Claude");
    toggle("Open artifacts automatically", "Open notes Claude writes into the artifact folder.", "autoOpenArtifacts");
    text("Attachment folder", "Pasted / dropped chat attachments are stored here.", "attachmentFolder", "Claude/attachments");
    text("Archive folder", "Transcripts of archived sessions are exported here.", "archiveFolder", "Claude/Archive");
    toggle("Export transcript on archive", "Write the conversation as a note when a session is closed.", "exportOnArchive");

    new Setting(containerEl).setName("Chat").setHeading();
    toggle("Show tool calls", "Show Claude's tool calls (collapsed) in the chat view.", "showToolCalls");
  }
}
