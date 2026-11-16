import { describe, expect, it } from "vitest";
import { emptyTimeline } from "../core/timeline.js";
import type { Timeline } from "../core/timeline.js";
import { FAILS_STRICT, findings } from "./findings.js";
import { buildGuide } from "./model.js";

/**
 * A clip shaped like a JSON tool's: set up off camera, open, click an editor the
 * page gives no name, select everything, paste off camera, open a tab, press
 * Esc. Every kind of place a reader gets stuck, built by hand.
 */
function pasting(): Timeline {
  const timeline = emptyTimeline({
    clipId: "paste",
    fps: 60,
    viewport: { width: 1440, height: 900, dpr: 2 },
    title: "Paste and compare",
    appCommit: "bb03cf5",
    baseUrl: "http://localhost:3000",
    recordedAt: "2026-11-13T09:00:00Z",
    recorder: "0.8.1",
  });
  timeline.durationFrames = 600;
  timeline.steps = [
    { frame: 0, call: "offCamera" },
    { frame: 0, call: "open" },
    { frame: 60, call: "click" },
    { frame: 100, call: "press" },
    { frame: 110, call: "offCamera" },
    { frame: 200, call: "click" },
    { frame: 300, call: "press" },
    { frame: 400, call: "offCamera" },
  ];
  timeline.pointer = [
    { t: 1.5, kind: "down", at: [300, 300], button: "left" },
    { t: 3.8, kind: "down", at: [700, 40], button: "left" },
  ];
  return timeline;
}

const targets = {
  "2": { x: 0, y: 100, w: 700, h: 700 },
  "5": { x: 680, y: 30, w: 40, h: 20 },
};

const controls = {
  "1": { path: "/editor" },
  "2": { role: "textbox" },
  "3": { key: "ControlOrMeta+a" },
  "5": { role: "tab", name: "text" },
  "6": { key: "Escape" },
};

describe("findings", () => {
  it("lists where a reader gets stuck, in the guide's order, each with its fix", () => {
    const timeline = pasting();
    const guide = buildGuide(timeline, targets, controls);
    expect(findings(guide, timeline, controls).map((f) => f.text)).toEqual([
      'Step 1 points at the picture: the control has no name. Name it in the clip with `.describe("…")`.',
      'Between steps 2 and 3 the clip works off camera and the guide says nothing. If a reader does something there, say it: `offCamera(fn, { guide: "…" })`.',
      "Step 4 presses Esc and does not say why. A caption before it becomes its note.",
      'After step 4 the clip works off camera and the guide says nothing. If a reader does something there, say it: `offCamera(fn, { guide: "…" })`.',
    ]);
  });

  it("is quiet once the clip names the control, says the paste and explains the key", () => {
    const timeline = pasting();
    timeline.steps?.splice(7, 1);
    timeline.captions = [{ t0: 4.9, t1: 6, text: "Close the menu" }];
    const said = {
      ...controls,
      "2": { role: "textbox", described: "the left editor" },
      "4": { guide: "Paste your JSON into the left editor." },
    };
    const guide = buildGuide(timeline, targets, said);
    expect(findings(guide, timeline, said)).toEqual([]);
    expect(guide.steps.map((s) => s.sentence)).toEqual([
      "Click the left editor.",
      "Select everything (Ctrl+A, or Cmd+A on a Mac).",
      "Paste your JSON into the left editor.",
      "Open the text tab.",
      "Press **Esc**.",
    ]);
  });

  it("says first when the steps are over one of version.cam's limits", () => {
    const timeline = pasting();
    const said = {
      ...controls,
      "4": { guide: `Paste ${"a".repeat(2000)} into the left editor.` },
    };
    const guide = buildGuide(timeline, targets, said);
    const found = findings(guide, timeline, said);
    expect(found[0]).toEqual({
      kind: "too-large",
      at: 0,
      text: "The steps can't go to version.cam, because step 3's sentence is 2,028 characters, 28 over version.cam's limit of 2,000, so a publish sends the video without them. Shorten what the clip types or says at step 3.",
    });
  });

  it("fails --strict on a nameless control, unsaid work and a track too large, not on a key", () => {
    expect([...FAILS_STRICT].sort()).toEqual([
      "too-large",
      "unnamed",
      "unsaid",
    ]);
  });
});
