import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Guide } from "./model.js";
import { playerPage } from "./player.js";
import { sentTrack, trackBytes, trackOverLimit } from "./track.js";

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

/**
 * version.cam's limits on a track. A publish checks them first and leaves a
 * track over one out, sending the video without its steps; `guide --strict`
 * says so before that.
 */
describe("version.cam's limits on a track", () => {
  // Steps with nothing but what a step needs, so that the number of steps
  // or one sentence is what breaks a limit, not the bytes.
  const withSteps = (
    count: number,
    sentence: string,
    note?: string,
  ): Guide => ({
    ...track,
    steps: Array.from({ length: count }, (_, i) => ({
      n: i + 1,
      step: i,
      call: "click",
      sentence,
      t: i / 10,
      ...(note ? { note } : {}),
    })),
  });

  it("are not broken by a track of an ordinary clip", () => {
    expect(trackOverLimit(track)).toBeNull();
  });

  it("are 200 steps", () => {
    expect(trackOverLimit(withSteps(200, "Click **A**."))).toBeNull();
    expect(trackOverLimit(withSteps(201, "Click **A**."))).toEqual({
      reason: "the clip has 201 steps, 1 over version.cam's limit of 200",
      fix: "Split the clip in two.",
    });
  });

  it("are 2,000 characters in a sentence or a note", () => {
    expect(trackOverLimit(withSteps(1, "x".repeat(2000)))).toBeNull();
    expect(trackOverLimit(withSteps(1, "x".repeat(2100)))).toEqual({
      reason:
        "step 1's sentence is 2,100 characters, 100 over version.cam's limit of 2,000",
      fix: "Shorten what the clip types or says at step 1.",
    });
    expect(
      trackOverLimit(withSteps(1, "Click **A**.", "y".repeat(2001))),
    ).toEqual({
      reason:
        "step 1's note is 2,001 characters, 1 over version.cam's limit of 2,000",
      fix: "Shorten the caption on screen at step 1.",
    });
  });

  it("are 64 kB for the whole track as sent", () => {
    const large = withSteps(60, "x".repeat(1500));
    expect(trackOverLimit(large)?.reason).toMatch(
      /^the steps take [\d,]+ bytes, [\d,]+ over version.cam's limit of 65,536$/,
    );
  });

  it("are checked on the track as sent, without each picture's pixel hash", () => {
    const local = {
      ...track,
      steps: track.steps.map((s) => ({ ...s, look: "0123456789abcdef" })),
    };
    expect(trackBytes(sentTrack(local)).equals(bytes)).toBe(true);
  });
});
