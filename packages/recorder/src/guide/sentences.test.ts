import { describe, expect, it } from "vitest";
import { bold, keyName, sentenceFor } from "./sentences.js";

/**
 * Every sentence a guide can print, line by line. A guide is only as good as
 * these, and a change to one is a change to every guide that says it.
 */
describe("sentenceFor", () => {
  it("says what to click, by the control's role", () => {
    expect(
      sentenceFor("click", { role: "button", name: "Create shipment" }),
    ).toBe("Click **Create shipment**.");
    expect(sentenceFor("click", { role: "link", name: "Pricing" })).toBe(
      "Click the **Pricing** link.",
    );
    expect(sentenceFor("click", { role: "checkbox", name: "Express" })).toBe(
      "Select **Express**.",
    );
    expect(sentenceFor("click", { role: "radio", name: "Overnight" })).toBe(
      "Select **Overnight**.",
    );
    expect(sentenceFor("click", { role: "tab", name: "Billing" })).toBe(
      "Open the **Billing** tab.",
    );
    expect(sentenceFor("click", { role: "menuitem", name: "Duplicate" })).toBe(
      "Choose **Duplicate**.",
    );
  });

  it("says what to type, and where", () => {
    expect(
      sentenceFor("typeInto", {
        role: "textbox",
        name: "Recipient",
        text: "Mira Halloran",
      }),
    ).toBe('Type "Mira Halloran" into **Recipient**.');
    expect(sentenceFor("type", { text: "Reykjavík" })).toBe(
      'Type "Reykjavík".',
    );
  });

  it("never says a password", () => {
    expect(
      sentenceFor("typeInto", {
        role: "textbox",
        name: "Password",
        secret: true,
      }),
    ).toBe("Type your **Password**.");
    expect(
      sentenceFor("type", { role: "textbox", label: "API key", secret: true }),
    ).toBe("Type your **API key**.");
    expect(sentenceFor("type", { secret: true })).toBe(
      "Type the secret into the field.",
    );
  });

  it("names a control by the words on screen, and falls back to its name", () => {
    expect(
      sentenceFor("click", {
        role: "button",
        name: "Cancel shipment to Lagos",
        label: "Cancel",
      }),
    ).toBe("Click **Cancel**.");
    expect(
      sentenceFor("typeInto", {
        role: "textbox",
        name: "Filter shipments",
        label: "Filter by destination",
        text: "berg",
      }),
    ).toBe('Type "berg" into **Filter by destination**.');
    expect(sentenceFor("click", { role: "button", name: "Close dialog" })).toBe(
      "Click **Close dialog**.",
    );
    expect(
      sentenceFor("type", { role: "textbox", label: "Name", text: "Mira" }),
    ).toBe('Type "Mira" into **Name**.');
  });

  it("says what a shortcut does, and gives both keyboards", () => {
    expect(sentenceFor("press", { key: "ControlOrMeta+a" })).toBe(
      "Select everything (Ctrl+A, or Cmd+A on a Mac).",
    );
    expect(sentenceFor("press", { key: "ControlOrMeta+k" })).toBe(
      "Press **Ctrl+K** (**Cmd+K** on a Mac).",
    );
    expect(sentenceFor("press", { key: "Tab" }, 3)).toBe(
      "Press **Tab** three times.",
    );
    expect(sentenceFor("press", { key: "Enter" }, 2)).toBe(
      "Press **Enter** twice.",
    );
    expect(sentenceFor("press", { key: "Escape" })).toBe("Press **Esc**.");
    expect(sentenceFor("press", { key: "Shift+a" })).toBe("Press **Shift+A**.");
  });

  it("names keys as the keyboard shows them", () => {
    expect(sentenceFor("press", { key: "Enter" })).toBe("Press **Enter**.");
    expect(sentenceFor("press", { key: "ArrowDown" })).toBe(
      "Press **Down arrow**.",
    );
    expect(keyName("Control+A")).toBe("Ctrl+A");
    expect(keyName("Meta+K")).toBe("Cmd+K");
  });

  it("says drag, lasso, files and a second page", () => {
    expect(sentenceFor("drag", { role: "slider", name: "Zoom" })).toBe(
      "Drag **Zoom**.",
    );
    expect(sentenceFor("lasso", { role: "img", name: "Samples" })).toBe(
      "Draw a loop around the points you want in **Samples**.",
    );
    expect(sentenceFor("fileWindow", { files: ["report.pdf"] })).toBe(
      "Open your files and find **report.pdf**.",
    );
    expect(
      sentenceFor("fileWindow", { files: ["a.pdf", "b.png", "c.csv"] }),
    ).toBe("Open your files and find **a.pdf**, **b.png** and **c.csv**.");
    expect(sentenceFor("open", { path: "/settings" })).toBe(
      "Go to **/settings**.",
    );
  });

  it("points at the picture when the page gave the control no name", () => {
    expect(sentenceFor("click", { role: "button" })).toBe(
      "Click the control in the picture.",
    );
    expect(sentenceFor("click", {})).toBe("Click the control in the picture.");
    expect(sentenceFor("typeInto", { role: "textbox", text: "Kranj" })).toBe(
      'Type "Kranj" into the field in the picture.',
    );
    expect(sentenceFor("drag", {})).toBe("Drag the control in the picture.");
  });

  it("writes no long dashes", () => {
    const all = [
      sentenceFor("click", { role: "button", name: "A" }),
      sentenceFor("click", {}),
      sentenceFor("typeInto", { text: "x" }),
      sentenceFor("press", { key: "Tab" }),
      sentenceFor("fileWindow", {}),
    ];
    for (const sentence of all) expect(sentence).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("bold", () => {
  it("escapes what Markdown would read in a name", () => {
    expect(bold("**Beta**")).toBe("**\\*\\*Beta\\*\\***");
    expect(bold("snake_case")).toBe("**snake\\_case**");
  });
});
