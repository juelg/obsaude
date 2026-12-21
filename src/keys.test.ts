import { describe, expect, it } from "vitest";
import { coalesce, keyToTmux, KeyLike } from "./keys";

const k = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({ key, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods });

describe("keyToTmux", () => {
  it("sends printable characters literally", () => {
    expect(keyToTmux(k("a"))).toEqual({ literal: "a" });
    expect(keyToTmux(k("A", { shiftKey: true }))).toEqual({ literal: "A" });
    expect(keyToTmux(k(" "))).toEqual({ literal: " " });
    expect(keyToTmux(k("-"))).toEqual({ literal: "-" });
    expect(keyToTmux(k("ü"))).toEqual({ literal: "ü" });
  });
  it("maps named keys", () => {
    expect(keyToTmux(k("Enter"))).toEqual({ key: "Enter" });
    expect(keyToTmux(k("Backspace"))).toEqual({ key: "BSpace" });
    expect(keyToTmux(k("ArrowUp"))).toEqual({ key: "Up" });
    expect(keyToTmux(k("Escape"))).toEqual({ key: "Escape" });
    expect(keyToTmux(k("Tab", { shiftKey: true }))).toEqual({ key: "BTab" });
  });
  it("maps ctrl and alt combinations", () => {
    expect(keyToTmux(k("c", { ctrlKey: true }))).toEqual({ key: "C-c" });
    expect(keyToTmux(k("C", { ctrlKey: true, shiftKey: true }))).toEqual({ key: "C-c" });
    expect(keyToTmux(k("x", { altKey: true }))).toEqual({ key: "M-x" });
    expect(keyToTmux(k("ArrowLeft", { ctrlKey: true }))).toEqual({ key: "C-Left" });
  });
  it("sends AltGr characters literally", () => expect(keyToTmux(k("@", { ctrlKey: true, altKey: true }))).toEqual({ literal: "@" }));
  it("leaves Cmd shortcuts, modifiers and F-keys to Obsidian", () => {
    expect(keyToTmux(k("v", { metaKey: true }))).toBeNull();
    expect(keyToTmux(k("Shift", { shiftKey: true }))).toBeNull();
    expect(keyToTmux(k("F5"))).toBeNull();
  });
});

describe("coalesce", () => {
  it("merges consecutive literals and keeps key order", () =>
    expect(coalesce([{ literal: "h" }, { literal: "i" }, { key: "Enter" }, { literal: "x" }])).toEqual([{ literal: "hi" }, { key: "Enter" }, { literal: "x" }]));
});
