import { App, Modal, Setting, SuggestModal } from "obsidian";
import type { RunningClaude } from "./discover";

export interface NewSessionResult {
  name: string;
  prompt: string;
}

/** Ask for a name (and optional first message) for a new session. */
export class NewSessionModal extends Modal {
  private name = "";
  private prompt = "";

  constructor(app: App, private onSubmit: (r: NewSessionResult) => void) {
    super(app);
  }

  onOpen() {
    this.setTitle("New Claude session");
    const submit = () => {
      this.close();
      this.onSubmit({ name: this.name, prompt: this.prompt });
    };
    new Setting(this.contentEl).setName("Name").addText((t) => {
      t.setPlaceholder("e.g. weekly review").onChange((v) => (this.name = v));
      t.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          submit();
        }
      });
      setTimeout(() => t.inputEl.focus(), 0);
    });
    new Setting(this.contentEl)
      .setName("First message")
      .setDesc("Optional. Ctrl/Cmd+Enter to start.")
      .addTextArea((t) => {
        t.setPlaceholder("What should Claude do?").onChange((v) => (this.prompt = v));
        t.inputEl.rows = 4;
        t.inputEl.addClass("obsaude-wide-textarea");
        t.inputEl.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        });
      });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("Start").setCta().onClick(submit));
  }

  onClose() {
    this.contentEl.empty();
  }
}

export interface ForkResult {
  name: string;
  cwd: string;
}

/** Ask for the name and working directory of a forked session. */
export class ForkModal extends Modal {
  private name: string;
  private cwd: string;

  constructor(
    app: App,
    defaults: ForkResult,
    private vaultPath: string,
    private onSubmit: (r: ForkResult) => void,
  ) {
    super(app);
    this.name = defaults.name;
    this.cwd = defaults.cwd;
  }

  onOpen() {
    this.setTitle("Fork session");
    this.contentEl.createEl("p", {
      cls: "obsaude-muted",
      text: "Starts a new session with a copy of this conversation. The original keeps running unchanged.",
    });
    const submit = () => {
      this.close();
      this.onSubmit({ name: this.name, cwd: this.cwd });
    };
    const enterSubmits = (el: HTMLInputElement) =>
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          submit();
        }
      });
    new Setting(this.contentEl).setName("Name").addText((t) => {
      t.setValue(this.name).onChange((v) => (this.name = v));
      enterSubmits(t.inputEl);
      setTimeout(() => {
        t.inputEl.focus();
        t.inputEl.select();
      }, 0);
    });
    let dirInput: HTMLInputElement | null = null;
    new Setting(this.contentEl)
      .setName("Directory")
      .setDesc("Working directory of the fork. Defaults to the original's.")
      .addText((t) => {
        dirInput = t.inputEl;
        t.setValue(this.cwd).onChange((v) => (this.cwd = v));
        t.inputEl.addClass("obsaude-wide-input");
        enterSubmits(t.inputEl);
      })
      .addExtraButton((b) =>
        b
          .setIcon("vault")
          .setTooltip("Use the vault root")
          .onClick(() => {
            this.cwd = this.vaultPath;
            if (dirInput) dirInput.value = this.vaultPath;
          }),
      );
    new Setting(this.contentEl).addButton((b) => b.setButtonText("Fork").setCta().onClick(submit));
  }

  onClose() {
    this.contentEl.empty();
  }
}

/** Simple yes/no confirmation. */
export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private message: string,
    private cta: string,
    private onConfirm: () => void,
  ) {
    super(app);
  }

  onOpen() {
    this.setTitle(this.title);
    this.contentEl.createEl("p", { text: this.message });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(this.cta)
          .setWarning()
          .onClick(() => {
            this.close();
            this.onConfirm();
          }),
      );
  }

  onClose() {
    this.contentEl.empty();
  }
}

export interface AskTarget {
  /** Session id, or null to start a new session. */
  sessionId: string | null;
  newName: string;
  question: string;
}

export interface AskOption {
  id: string;
  label: string;
}

/** Ask a question about a note selection and choose which session receives it. */
export class AskSelectionModal extends Modal {
  private question = "";
  private target: string;
  private newName = "";

  constructor(
    app: App,
    // Not named `selection`: Modal.open() overwrites that field with the DOM selection.
    private selectedText: string,
    private notePath: string,
    private options: AskOption[],
    defaultTarget: string | null,
    private onSubmit: (t: AskTarget) => void,
  ) {
    super(app);
    this.target = defaultTarget && options.some((o) => o.id === defaultTarget) ? defaultTarget : options[0]?.id ?? "__new__";
  }

  onOpen() {
    this.setTitle("Ask Claude about selection");
    const { contentEl } = this;
    contentEl.addClass("obsaude-ask");
    contentEl.createDiv({ cls: "obsaude-ask-note", text: this.notePath });
    const quote = contentEl.createEl("blockquote", { cls: "obsaude-ask-quote" });
    quote.setText(this.selectedText.length > 600 ? this.selectedText.slice(0, 600) + "…" : this.selectedText);

    const submit = () => {
      if (!this.question.trim()) return;
      this.close();
      this.onSubmit({
        sessionId: this.target === "__new__" ? null : this.target,
        newName: this.newName,
        question: this.question,
      });
    };

    const ta = contentEl.createEl("textarea", {
      cls: "obsaude-ask-input",
      attr: { rows: "4", placeholder: "Ask or request a change…  (Ctrl/Cmd+Enter to send)" },
    });
    ta.addEventListener("input", () => (this.question = ta.value));
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        submit();
      }
    });
    setTimeout(() => ta.focus(), 0);

    let nameSetting: Setting | null = null;
    new Setting(contentEl).setName("Send to").addDropdown((d) => {
      for (const o of this.options) d.addOption(o.id, o.label);
      d.addOption("__new__", "+ New session");
      d.setValue(this.target).onChange((v) => {
        this.target = v;
        nameSetting?.settingEl.toggle(v === "__new__");
      });
    });
    nameSetting = new Setting(contentEl).setName("New session name").addText((t) =>
      t.setPlaceholder("optional").onChange((v) => (this.newName = v)),
    );
    nameSetting.settingEl.toggle(this.target === "__new__");

    new Setting(contentEl).addButton((b) => b.setButtonText("Send").setCta().onClick(submit));
  }

  onClose() {
    this.contentEl.empty();
  }
}

/** Pick a running (unmanaged) Claude session to adopt. */
export class AdoptModal extends SuggestModal<RunningClaude> {
  constructor(
    app: App,
    private items: RunningClaude[],
    private inVault: (dir: string) => boolean,
    private onChoose: (r: RunningClaude) => void) {
    super(app);
    this.setPlaceholder("Adopt a running Claude session from tmux…");
  }

  getSuggestions(query: string): RunningClaude[] {
    const q = query.toLowerCase();
    return this.items.filter((r) => `${r.name ?? ""} ${r.tmuxSession} ${r.cwd}`.toLowerCase().includes(q));
  }

  renderSuggestion(r: RunningClaude, el: HTMLElement) {
    el.createDiv({ text: r.name || r.tmuxSession });
    el.createEl("small", {
      cls: "obsaude-muted",
      text: `tmux ${r.tmuxSession}${r.pane ? " " + r.pane : ""} · ${r.cwd}${this.inVault(r.cwd) ? "" : " (outside vault)"}`,
    });
  }

  onChooseSuggestion(r: RunningClaude) {
    this.onChoose(r);
  }
}
