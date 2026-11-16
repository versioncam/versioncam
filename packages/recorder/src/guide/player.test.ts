import { describe, expect, it } from "vitest";
import type { Guide } from "./model.js";
import { playerPage } from "./player.js";

/** Two steps: a click with a mark, and a key. */
function twoSteps(): Guide {
  return {
    version: 1,
    clipId: "c",
    title: "Close the <menu>",
    recorder: "0.9.0",
    appCommit: "abcdef0",
    duration: 6,
    fps: 60,
    film: { width: 1920, height: 1200 },
    steps: [
      {
        n: 1,
        step: 1,
        call: "click",
        sentence: "Click **Templates**.",
        t: 1,
        press: 1.5,
        hotspot: { x: 0.1, y: 0.1, w: 0.05, h: 0.03 },
      },
      {
        n: 2,
        step: 2,
        call: "press",
        sentence: "Press **Esc**.",
        t: 3,
        key: "Escape",
        note: "Esc closes the menu",
      },
    ],
    beats: [],
  };
}

const sources = {
  film: "data:video/mp4;base64,AAAA",
  type: "video/mp4" as const,
};

describe("playerPage", () => {
  it("is the film and a bar, with nothing else on it", () => {
    const html = playerPage(twoSteps(), sources);
    expect(html).toContain(
      '<source src="data:video/mp4;base64,AAAA" type="video/mp4">',
    );
    expect(html).toContain('id="bar"');
    expect(html).toContain('id="next"');
    // As version.cam's player: Next with one switch under it, and the line
    // that says where the film came from.
    expect(html).toContain('id="switch">Play as a video</button>');
    expect(html).toContain("Recorded from commit abcdef0 by versioncam 0.9.0");
    expect(html).toContain('aria-label="Do this step"');
    // No list of steps and no heading: whoever embeds it decides what is
    // around the film.
    expect(html).not.toContain("<ol");
    expect(html).not.toContain("<h1");
    // The film's own shape, so the stage is the film's size.
    expect(html).toContain("aspect-ratio: 1920 / 1200");
  });

  it("carries the sentences as markup it made, and the rest as text", () => {
    const hostile = twoSteps();
    hostile.steps[0].sentence = 'Click **<img src=x onerror="alert(1)">**.';
    const html = playerPage(hostile, sources);
    // Nothing in the track reaches the page as a tag.
    expect(html).not.toContain("<img src=x");
    // The sentences the page shows, as it reads them: bold for the words
    // on screen, a key cap for a key, and the rest as text.
    const sentences = JSON.parse(
      /<script type="application\/json" id="sentences">(.*?)<\/script>/.exec(
        html,
      )?.[1] ?? "{}",
    ) as Record<string, string>;
    expect(sentences).toEqual({
      "1": "Click <strong>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</strong>.",
      "2": "Press <kbd>Esc</kbd>.",
    });
    // The title too, in the page's title.
    expect(html).toContain("<title>Close the &lt;menu&gt;</title>");
  });

  it("lets the step's own key go on only for a key a page may have", () => {
    const html = playerPage(twoSteps(), sources);
    const keys = JSON.parse(
      /<script type="application\/json" id="keys">(.*?)<\/script>/.exec(
        html,
      )?.[1] ?? "{}",
    ) as Record<string, { key: string; cap: string }>;
    expect(keys).toEqual({ "2": { key: "Escape", cap: "Esc" } });
  });
});
