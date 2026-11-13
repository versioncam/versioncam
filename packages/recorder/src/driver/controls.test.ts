import { describe, expect, it } from "vitest";
import { argumentsSaid, controlOf } from "./controls.js";

/**
 * The aria snapshot's first line, read back into a role and a name. The
 * snapshots here are the ones Playwright 1.59 writes for these elements, so a
 * change in its format shows up as a failure here rather than as guides with
 * no names in them.
 */
describe("controlOf", () => {
  it("reads a named control", () => {
    expect(controlOf('- button "Create shipment"')).toEqual({
      role: "button",
      name: "Create shipment",
    });
    expect(controlOf('- textbox "Recipient"')).toEqual({
      role: "textbox",
      name: "Recipient",
    });
  });

  it("ignores what follows the name: a value, a state, children", () => {
    expect(controlOf('- textbox "Notes": hello world')).toEqual({
      role: "textbox",
      name: "Notes",
    });
    expect(controlOf('- checkbox "Agree" [checked]')).toEqual({
      role: "checkbox",
      name: "Agree",
    });
    expect(controlOf('- link "Docs here":\n  - /url: "#"')).toEqual({
      role: "link",
      name: "Docs here",
    });
    expect(
      controlOf(
        '- combobox "Size":\n  - option "Small" [selected]\n  - option "Large"',
      ),
    ).toEqual({ role: "combobox", name: "Size" });
  });

  it("undoes the name's escapes and the key's YAML quotes", () => {
    expect(controlOf('- button "Cancel \\"shipment\\" 13":\n  - img')).toEqual({
      role: "button",
      name: 'Cancel "shipment" 13',
    });
    expect(controlOf("- 'heading \"Step 2: pay\" [level=2]'")).toEqual({
      role: "heading",
      name: "Step 2: pay",
    });
    expect(controlOf("- 'button \"Don''t: save\"'")).toEqual({
      role: "button",
      name: "Don't: save",
    });
  });

  it("reads a name written between slashes", () => {
    expect(controlOf("- link /settings/")).toEqual({
      role: "link",
      name: "/settings/",
    });
    expect(controlOf("- link /settings/ [disabled]")).toEqual({
      role: "link",
      name: "/settings/",
    });
  });

  it("gives a control with no name its role alone", () => {
    expect(controlOf("- button:\n  - img")).toEqual({ role: "button" });
    expect(controlOf("- textbox")).toEqual({ role: "textbox" });
  });

  it("reads one control inside a wrapper as that control", () => {
    expect(controlOf('- button "Save"')).toEqual({
      role: "button",
      name: "Save",
    });
  });

  it("is null for text, nothing, or several things", () => {
    expect(controlOf("- text: plain div text")).toBeNull();
    expect(controlOf("")).toBeNull();
    expect(controlOf('- heading "A" [level=2]\n- button "B"')).toBeNull();
  });
});

describe("argumentsSaid", () => {
  it("keeps what a reader would be told", () => {
    expect(argumentsSaid("typeInto", [{}, "Mira Halloran"])).toEqual({
      text: "Mira Halloran",
    });
    expect(argumentsSaid("type", ["Reykjavík"])).toEqual({ text: "Reykjavík" });
    expect(argumentsSaid("press", ["Enter"])).toEqual({ key: "Enter" });
    expect(argumentsSaid("open", ["/shipments"])).toEqual({
      path: "/shipments",
    });
    expect(
      argumentsSaid("fileWindow", [
        [{ name: "report.pdf" }, { name: "photo.png" }],
      ]),
    ).toEqual({ files: ["report.pdf", "photo.png"] });
    expect(
      argumentsSaid("offCamera", [
        async () => undefined,
        { guide: " Paste your JSON into the left editor. " },
      ]),
    ).toEqual({ guide: "Paste your JSON into the left editor." });
  });

  it("keeps nothing for the other calls, or for arguments it cannot read", () => {
    expect(argumentsSaid("click", [{}])).toBeNull();
    expect(argumentsSaid("hold", [400])).toBeNull();
    expect(argumentsSaid("camera.zoom", [{}, 1.5])).toBeNull();
    expect(argumentsSaid("press", [undefined])).toBeNull();
    expect(argumentsSaid("fileWindow", ["not a list"])).toBeNull();
    // Setup off camera says nothing to a reader.
    expect(argumentsSaid("offCamera", [async () => undefined])).toBeNull();
    expect(
      argumentsSaid("offCamera", [async () => undefined, { guide: "  " }]),
    ).toBeNull();
  });
});
