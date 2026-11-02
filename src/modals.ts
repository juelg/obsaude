import { App, Modal, Setting } from "obsidian";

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
