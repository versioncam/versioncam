import { describe, expect, it } from "vitest";
import { sentenceHtml } from "./page.js";

describe("sentenceHtml", () => {
  it("bolds the name and escapes the rest", () => {
    expect(sentenceHtml('Type "<b>" into **Recipient**.')).toBe(
      "Type &quot;&lt;b&gt;&quot; into <strong>Recipient</strong>.",
    );
  });

  it("reads the escapes bold() writes", () => {
    expect(sentenceHtml("Click **\\*\\*Beta\\*\\***.")).toBe(
      "Click <strong>**Beta**</strong>.",
    );
  });
});
