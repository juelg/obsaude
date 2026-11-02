import { describe, expect, it } from "vitest";
import { shellQuote, splitArgs } from "./shell";

describe("shellQuote", () => {
  it("leaves safe words alone", () => expect(shellQuote("--model")).toBe("--model"));
  it("quotes spaces and single quotes", () => expect(shellQuote("it's here")).toBe(`'it'\\''s here'`));
  it("quotes empty string", () => expect(shellQuote("")).toBe("''"));
});

describe("splitArgs", () => {
  it("splits on whitespace", () => expect(splitArgs(" a  b ")).toEqual(["a", "b"]));
  it("respects quotes", () => expect(splitArgs(`--x "a b" 'c d' e\\ f`)).toEqual(["--x", "a b", "c d", "e f"]));
  it("keeps empty quoted args", () => expect(splitArgs(`a ""`)).toEqual(["a", ""]));
});
