import { describe, expect, it } from "vitest";
import type { Guide } from "./model.js";
import { previewPage, sentenceHtml } from "./page.js";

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

/** A guide of three steps: a click with a picture, a key, and typing. */
function threeSteps(): Guide {
  return {
    version: 1,
    clipId: "c",
    title: "Switch the template",
    recorder: "0.8.1",
    appCommit: "abcdef0",
    duration: 10,
    fps: 60,
    film: { width: 1920, height: 1080 },
    steps: [
      {
        n: 1,
        step: 1,
        call: "click",
        sentence: "Click **Templates**.",
        t: 1,
        press: 1.5,
        control: { role: "button", name: "Templates", label: "Templates" },
        box: { x: 10, y: 10, w: 80, h: 30 },
        crop: "steps/01.png",
        hotspot: { x: 0.1, y: 0.1, w: 0.05, h: 0.03 },
      },
      {
        n: 2,
        step: 2,
        call: "press",
        sentence: "Press **Esc**.",
        t: 3,
        key: "Escape",
        note: "Close the menu",
      },
      {
        n: 3,
        step: 3,
        call: "press",
        sentence: "Press **Ctrl+S** (**Cmd+S** on a Mac).",
        t: 4,
        key: "ControlOrMeta+s",
        times: 2,
      },
    ],
    beats: [
      {
        label: "menu",
        caption: "Menu",
        t: 2,
        frame: 120,
        image: "beats/01.png",
      },
    ],
  };
}

describe("previewPage", () => {
  const sources = {
    film: "film.mp4",
    picture: (path: string) => path,
    size: (path: string) =>
      path.startsWith("steps/")
        ? { width: 960, height: 540 }
        : { width: 1920, height: 1080 },
  };

  it("gives every picture its size, so the page keeps its place before they load", () => {
    const html = previewPage(threeSteps(), sources);
    expect(html).toContain('src="steps/01.png" width="960" height="540"');
    expect(html).toContain('src="beats/01.png" width="1920" height="1080"');
    // Without sizes, no attributes rather than wrong ones.
    expect(
      previewPage(threeSteps(), { ...sources, size: undefined }),
    ).not.toMatch(/src="steps\/01\.png" width=/);
  });

  it("makes every step a stop: a segment each, and Try it with no click at all", () => {
    const html = previewPage(threeSteps(), sources);
    const segments = /<div class="segments"[^>]*>(.*?)<\/div>/.exec(html)?.[1];
    expect(segments?.match(/<span><\/span>/g)).toHaveLength(3);
    expect(html).toContain('<button type="button" class="next" id="next"');

    const keysOnly = threeSteps();
    keysOnly.steps = keysOnly.steps.slice(1);
    expect(previewPage(keysOnly, sources)).toMatch(
      /id="try" aria-pressed="false">Try it/,
    );
  });

  it("draws a key as a key cap, and lets only a single key go on", () => {
    const html = previewPage(threeSteps(), sources);
    expect(html).toContain("Press <kbd>Esc</kbd>.");
    expect(html).toContain("Click <strong>Templates</strong>.");
    const keys = JSON.parse(
      /<script type="application\/json" id="keys">(.*?)<\/script>/.exec(
        html,
      )?.[1] ?? "{}",
    ) as Record<string, { key: string; cap: string }>;
    // Esc goes on; Ctrl+S belongs to the browser.
    expect(keys).toEqual({ "2": { key: "Escape", cap: "Esc" } });
  });
});
