import { describe, expect, it } from "vitest";
import { emptyTimeline } from "../core/timeline.js";
import type { Timeline } from "../core/timeline.js";
import { buildGuide, outline, throughCamera } from "./model.js";

/**
 * A timeline shaped like the example's create-a-shipment clip: open, a
 * caption, two fields typed into, a button clicked, a beat. Built by hand,
 * so the guide's rules are tested without a browser.
 */
function shipment(): Timeline {
  const timeline = emptyTimeline({
    clipId: "01-create-a-shipment",
    fps: 60,
    viewport: { width: 1280, height: 800, dpr: 2 },
    title: "Create a shipment",
    appCommit: "7e216bb",
    baseUrl: "http://localhost:5174",
    recordedAt: "2026-11-13T09:00:00Z",
    recorder: "0.8.1",
  });
  timeline.durationFrames = 425;
  timeline.steps = [
    { frame: 0, call: "open" },
    { frame: 1, call: "caption" },
    { frame: 1, call: "hold" },
    { frame: 25, call: "typeInto" },
    { frame: 129, call: "hold" },
    { frame: 138, call: "typeInto" },
    { frame: 208, call: "hold" },
    { frame: 223, call: "click" },
    { frame: 263, call: "hold" },
    { frame: 299, call: "settle" },
  ];
  timeline.marks = [
    { frame: 0, label: "open /" },
    { frame: 299, label: "shipment created" },
  ];
  timeline.captions = [{ t0: 0, t1: 7.08, text: "Create a shipment" }];
  timeline.pointer = [
    { t: 1.287, kind: "down", at: [210, 226], button: "left" },
    { t: 1.373, kind: "up", at: [210, 226], button: "left" },
    { t: 2.836, kind: "down", at: [201, 306], button: "left" },
    { t: 2.918, kind: "up", at: [201, 306], button: "left" },
    { t: 4.282, kind: "down", at: [125, 359], button: "left" },
    { t: 4.369, kind: "up", at: [125, 359], button: "left" },
  ];
  return timeline;
}

const targets = {
  "3": { x: 61, y: 205, w: 298, h: 42.5 },
  "5": { x: 61, y: 284, w: 298, h: 42.5 },
  "7": { x: 61, y: 342.5, w: 143.453125, h: 40.5 },
};
// As the example's recording has them: each control shows its name.
const controls = {
  "0": { path: "/" },
  "3": {
    role: "textbox",
    name: "Recipient",
    label: "Recipient",
    text: "Mira Halloran",
  },
  "5": {
    role: "textbox",
    name: "Destination",
    label: "Destination",
    text: "Reykjavík",
  },
  "7": { role: "button", name: "Create shipment", label: "Create shipment" },
};

describe("buildGuide", () => {
  it("says the clip's steps in words, numbered as a reader counts them", () => {
    const guide = buildGuide(shipment(), targets, controls);
    expect(guide.title).toBe("Create a shipment");
    expect(guide.recorder).toBe("0.8.1");
    expect(guide.start).toEqual({ path: "/" });
    expect(guide.steps.map((s) => [s.n, s.step, s.sentence])).toEqual([
      [1, 3, 'Type "Mira Halloran" into **Recipient**.'],
      [2, 5, 'Type "Reykjavík" into **Destination**.'],
      [3, 7, "Click **Create shipment**."],
    ]);
  });

  it("times each step from the film, and finds its press", () => {
    const guide = buildGuide(shipment(), targets, controls);
    expect(guide.steps[0].t).toBeCloseTo(25 / 60);
    expect(guide.steps.map((s) => s.press)).toEqual([1.287, 2.836, 4.282]);
  });

  it("puts each control where the film shows it, through the camera", () => {
    const timeline = shipment();
    // Zoomed in on the left half before the click.
    timeline.camera.push({
      t: 4,
      rect: { x: 0, y: 0, w: 640, h: 400 },
      ease: "hold",
    });
    const guide = buildGuide(timeline, targets, controls);
    const before = guide.steps[0].hotspot;
    expect(before?.x).toBeCloseTo(61 / 1280);
    expect(before?.w).toBeCloseTo(298 / 1280);
    const zoomed = guide.steps[2].hotspot;
    expect(zoomed?.x).toBeCloseTo(61 / 640);
    expect(zoomed?.y).toBeCloseTo(342.5 / 400);
  });

  it("leaves a control the camera has left out without a mark", () => {
    const timeline = shipment();
    timeline.camera.push({
      t: 4,
      rect: { x: 640, y: 400, w: 640, h: 400 },
      ease: "hold",
    });
    const guide = buildGuide(timeline, targets, controls);
    expect(guide.steps[2].hotspot).toBeUndefined();
    expect(guide.steps[2].crop).toBe("steps/03.png");
  });

  it("maps the mark into the film's frame when a backdrop surrounds the app", () => {
    const guide = buildGuide(shipment(), targets, controls, {
      frameArea: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
    });
    expect(guide.steps[0].hotspot?.x).toBeCloseTo(0.1 + (61 / 1280) * 0.8);
  });

  it("leaves out a caption that repeats the title, and keeps one that says more", () => {
    const timeline = shipment();
    expect(
      buildGuide(timeline, targets, controls).steps.some((s) => s.note),
    ).toBe(false);
    timeline.captions.push({
      t0: 3.5,
      t1: 5,
      text: "It takes a moment to create",
    });
    const guide = buildGuide(timeline, targets, controls);
    expect(guide.steps.map((s) => s.note)).toEqual([
      undefined,
      undefined,
      "It takes a moment to create",
    ]);
  });

  it("keeps the author's beats and not the recorder's own", () => {
    const guide = buildGuide(shipment(), targets, controls, {
      beatFrame: (label) => (label === "shipment created" ? 305 : 0),
    });
    expect(guide.beats).toEqual([
      {
        label: "shipment created",
        caption: "Shipment created",
        t: 299 / 60,
        frame: 305,
        image: "beats/01.png",
      },
    ]);
  });

  it("gives a click at a point a picture around where it pressed", () => {
    const timeline = shipment();
    const guide = buildGuide(
      timeline,
      { "3": targets["3"], "5": targets["5"] },
      controls,
    );
    expect(guide.steps[2].box).toEqual({ x: 105, y: 339, w: 40, h: 40 });
  });

  it("keeps no text for a password", () => {
    const guide = buildGuide(shipment(), targets, {
      ...controls,
      "5": {
        role: "textbox",
        name: "Password",
        label: "Password",
        secret: true,
      },
    });
    expect(guide.steps[1].sentence).toBe("Type your **Password**.");
    expect(guide.steps[1].text).toBeUndefined();
    expect(JSON.stringify(guide)).not.toContain("Reykjavík");
  });
});

describe("buildGuide, keys and names", () => {
  it("makes the same key pressed again one step, with a count", () => {
    const timeline = shipment();
    timeline.steps = [
      { frame: 0, call: "open" },
      { frame: 10, call: "press" },
      { frame: 12, call: "hold" },
      { frame: 20, call: "press" },
      { frame: 30, call: "press" },
      { frame: 40, call: "press" },
    ];
    const guide = buildGuide(
      timeline,
      {},
      {
        "0": { path: "/" },
        "1": { key: "ControlOrMeta+a" },
        "3": { key: "Tab" },
        "4": { key: "Tab" },
        "5": { key: "Tab" },
      },
    );
    expect(guide.steps.map((s) => [s.n, s.sentence])).toEqual([
      [1, "Select everything (Ctrl+A, or Cmd+A on a Mac)."],
      [2, "Press **Tab** three times."],
    ]);
  });

  it("reads click, select everything and type in one field as one step", () => {
    const timeline = shipment();
    timeline.steps = [
      { frame: 0, call: "open" },
      { frame: 25, call: "click" },
      { frame: 70, call: "press" },
      { frame: 70, call: "type" },
      { frame: 140, call: "click" },
    ];
    const guide = buildGuide(
      timeline,
      { "1": targets["3"], "4": targets["7"] },
      {
        "0": { path: "/" },
        "1": { role: "textbox", name: "Name", label: "Name" },
        "2": { key: "ControlOrMeta+a" },
        "3": { role: "textbox", name: "Name", label: "Name", text: "Mira" },
        "4": { role: "button", name: "Save", label: "Save" },
      },
    );
    expect(guide.steps.map((s) => [s.n, s.sentence, s.crop])).toEqual([
      [1, 'Replace the text in **Name** with "Mira".', "steps/01.png"],
      [2, "Click **Save**.", "steps/02.png"],
    ]);
  });

  it("prints the words on the control and keeps both names", () => {
    const guide = buildGuide(shipment(), targets, {
      ...controls,
      "7": {
        role: "button",
        name: "Create a new shipment",
        label: "Create shipment",
      },
    });
    expect(guide.steps[2].sentence).toBe("Click **Create shipment**.");
    expect(guide.steps[2].control).toEqual({
      role: "button",
      name: "Create a new shipment",
      label: "Create shipment",
    });
  });
});

describe("buildGuide, with the author's words", () => {
  it("makes work off camera a step only when the author said what a reader does", () => {
    const timeline = shipment();
    timeline.steps = [
      { frame: 0, call: "offCamera" },
      { frame: 0, call: "open" },
      { frame: 60, call: "click" },
      { frame: 100, call: "offCamera" },
      { frame: 100, call: "offCamera" },
      { frame: 140, call: "click" },
    ];
    const guide = buildGuide(
      timeline,
      { "2": targets["3"], "5": targets["7"] },
      {
        "1": { path: "/" },
        "2": { role: "textbox", name: "Recipient", label: "Recipient" },
        "4": { guide: "Paste your address into Recipient." },
        "5": {
          role: "button",
          name: "Create shipment",
          label: "Create shipment",
        },
      },
    );
    // The setup before the first step and the paste without words are not
    // steps; the paste with words is, with no picture and no press.
    expect(guide.steps.map((s) => [s.n, s.call, s.sentence])).toEqual([
      [1, "click", "Click **Recipient**."],
      [2, "offCamera", "Paste your address into Recipient."],
      [3, "click", "Click **Create shipment**."],
    ]);
    expect(guide.steps[1].crop).toBeUndefined();
    expect(guide.steps[1].press).toBeUndefined();
    expect(guide.steps[1].t).toBeCloseTo(100 / 60);
  });

  it("prints the author's description plain, and keeps it beside the names", () => {
    const guide = buildGuide(shipment(), targets, {
      ...controls,
      "7": { role: "button", described: "the create button" },
    });
    expect(guide.steps[2].sentence).toBe("Click the create button.");
    expect(guide.steps[2].control).toEqual({
      role: "button",
      described: "the create button",
    });
  });
});

describe("throughCamera", () => {
  it("clips a control half out of frame to the frame", () => {
    const spot = throughCamera(
      { x: 580, y: 0, w: 100, h: 50 },
      { x: 0, y: 0, w: 640, h: 400 },
    );
    expect(spot?.x).toBeCloseTo(580 / 640);
    expect(spot?.w).toBeCloseTo(60 / 640);
    // Its middle out of frame: no mark at all.
    expect(
      throughCamera(
        { x: 600, y: 0, w: 100, h: 50 },
        { x: 0, y: 0, w: 640, h: 400 },
      ),
    ).toBeNull();
  });
});

describe("outline", () => {
  it("puts each beat after the step that led to it", () => {
    const timeline = shipment();
    // A beat between the second and the third step, as a dialog would be.
    timeline.marks.splice(1, 0, { frame: 200, label: "destination set" });
    const guide = buildGuide(timeline, targets, controls);
    expect(
      outline(guide).map((item) =>
        item.kind === "step" ? item.step.n : item.beat.label,
      ),
    ).toEqual([1, 2, "destination set", 3, "shipment created"]);
  });
});
