import { describe, expect, it } from "vitest";
import { bold, keyIntent, keyName, sentenceFor } from "./sentences.js";

/**
 * Every sentence a guide can print, line by line. A guide is only as good as
 * these, and a change to one is a change to every guide that says it.
 */
describe("sentenceFor", () => {
  it("says what to click, by the control's role", () => {
    // A control that shows its name: the words on screen are the name.
    const shows = (role: string, name: string) => ({ role, name, label: name });
    expect(sentenceFor("click", shows("button", "Create shipment"))).toBe(
      "Click **Create shipment**.",
    );
    expect(sentenceFor("click", shows("link", "Pricing"))).toBe(
      "Click the **Pricing** link.",
    );
    expect(sentenceFor("click", shows("checkbox", "Express"))).toBe(
      "Select **Express**.",
    );
    expect(sentenceFor("click", shows("radio", "Overnight"))).toBe(
      "Select **Overnight**.",
    );
    expect(sentenceFor("click", shows("tab", "Billing"))).toBe(
      "Open the **Billing** tab.",
    );
    expect(sentenceFor("click", shows("menuitem", "Duplicate"))).toBe(
      "Choose **Duplicate**.",
    );
  });

  it("says what to type, and where", () => {
    expect(
      sentenceFor("typeInto", {
        role: "textbox",
        name: "Recipient",
        label: "Recipient",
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
        label: "Password",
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

  it("names a control by the words on screen, and falls back to its name, plain", () => {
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
    // An icon button's aria-label: not on the screen, so not in bold.
    expect(sentenceFor("click", { role: "button", name: "Close dialog" })).toBe(
      "Click Close dialog.",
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

  it("knows what a key does only for the common shortcuts, pressed once", () => {
    expect(keyIntent("ControlOrMeta+a")).toBe("Select everything");
    expect(keyIntent("ControlOrMeta+v")).toBe("Paste");
    expect(keyIntent("ControlOrMeta+a", 2)).toBeUndefined();
    expect(keyIntent("Escape")).toBeUndefined();
    expect(keyIntent("ControlOrMeta+k")).toBeUndefined();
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
    expect(
      sentenceFor("drag", { role: "slider", name: "Zoom", label: "Zoom" }),
    ).toBe("Drag **Zoom**.");
    expect(sentenceFor("lasso", { role: "img", name: "Samples" })).toBe(
      "Draw a loop around the points you want in Samples.",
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

  it("prints a name the screen does not show plain: the author's, then a screen reader's", () => {
    // The author's description of a control the page does not name.
    expect(
      sentenceFor("click", { role: "code", described: "the left editor" }),
    ).toBe("Click the left editor.");
    // Before the name a screen reader hears, which is often worse.
    expect(
      sentenceFor("click", {
        role: "textbox",
        name: "Editor content",
        described: "the left editor",
      }),
    ).toBe("Click the left editor.");
    // A tooltip's name on a tab: plain, with the role's own words.
    expect(sentenceFor("click", { role: "tab", name: "text" })).toBe(
      "Open the text tab.",
    );
    // Never in place of the words on screen.
    expect(
      sentenceFor("click", {
        role: "button",
        label: "Compare",
        described: "the compare button",
      }),
    ).toBe("Click **Compare**.");
    // Markdown's characters escaped, as in bold.
    expect(sentenceFor("click", { described: "the *main* menu" })).toBe(
      "Click the \\*main\\* menu.",
    );
  });

  it("says work off camera in the author's words", () => {
    expect(
      sentenceFor("offCamera", {
        guide: "Paste your JSON into the left editor.",
      }),
    ).toBe("Paste your JSON into the left editor.");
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
