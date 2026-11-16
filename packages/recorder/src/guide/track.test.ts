import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Guide } from "./model.js";
import { playerPage } from "./player.js";
import { trackBytes } from "./track.js";

/**
 * The step track of the example's first clip, as `versioncam publish` sends
 * it: the one file the recorder and version.cam both read. version.cam keeps
 * the same bytes and reads them with its own test, so the two players can
 * not disagree about a track without one of the two tests saying so.
 *
 * Made by recording the example's clip 01 and building its track with
 * `readTrack`, which is what a publish does. Never edited by hand; when the
 * format changes, it is made again and given to version.cam the same day.
 */
const FIXTURE = new URL(
  "../../test/fixtures/guide-track.json",
  import.meta.url,
);
const bytes = readFileSync(FIXTURE);
const track = JSON.parse(bytes.toString("utf8")) as Guide;

describe("the step track both players read", () => {
  it("is written as a publish writes it, byte for byte", () => {
    expect(trackBytes(track).equals(bytes)).toBe(true);
  });

  it("has what version.cam reads, with nothing the publish leaves out", () => {
    expect(track.version).toBe(1);
    expect(track.title).toBe("Create a shipment");
    expect(track.fps).toBe(60);
    expect(track.film).toEqual({ width: 1920, height: 1200 });
    expect(track.duration).toBeGreaterThan(0);
    expect(
      track.steps.map((s) => [s.n, s.step, s.sentence, s.key ?? null]),
    ).toEqual([
      [1, 3, 'Type "Mira Halloran" into **Recipient**.', null],
      [2, 5, 'Type "Reykjavík" into **Destination**.', null],
      [3, 7, "Click **Create shipment**.", null],
    ]);
    for (const step of track.steps) {
      // A press inside the film, and the control inside its frame.
      expect(step.press).toBeGreaterThan(step.t);
      expect(step.press).toBeLessThan(track.duration);
      const spot = step.hotspot as NonNullable<typeof step.hotspot>;
      expect(spot.x).toBeGreaterThanOrEqual(0);
      expect(spot.y).toBeGreaterThanOrEqual(0);
      expect(spot.x + spot.w).toBeLessThanOrEqual(1);
      expect(spot.y + spot.h).toBeLessThanOrEqual(1);
      // The pixel hash of a local picture is not part of what is sent.
      expect(step).not.toHaveProperty("look");
    }
  });

  it("is what the local player steps through", () => {
    const html = playerPage(track, {
      film: "film.mp4",
      type: "video/mp4",
    });
    const sentences = JSON.parse(
      /<script type="application\/json" id="sentences">(.*?)<\/script>/.exec(
        html,
      )?.[1] ?? "{}",
    ) as Record<string, string>;
    expect(sentences).toEqual({
      "1": "Type &quot;Mira Halloran&quot; into <strong>Recipient</strong>.",
      "2": "Type &quot;Reykjavík&quot; into <strong>Destination</strong>.",
      "3": "Click <strong>Create shipment</strong>.",
    });
  });
});
