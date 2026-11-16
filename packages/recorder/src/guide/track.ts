import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Presentation, ResolvedConfig } from "../config.js";
import type { PublishedRenderConfig } from "../publish/protocol.js";
import { outputSize } from "../config.js";
import type { Timeline } from "../core/timeline.js";
import { CONTROLS_FILE, TARGETS_FILE } from "../driver/reports.js";
import type { Controls, Targets } from "../driver/reports.js";
import { frameAreaFor } from "../render/presentation.js";
import { frameAtMark } from "../render/sampling.js";
import { buildGuide } from "./model.js";
import type { Guide } from "./model.js";

/**
 * A clip's step track: its guide as data, built from the recording alone.
 *
 * `versioncam guide` writes it as `guide.json`, beside the pictures it cuts
 * from the recording, and `versioncam publish` sends it to version.cam, whose
 * player steps through the film with it. A publish from CI has a recording
 * and no film, so nothing here needs one: the film's size and where the app
 * sits in it follow from the recording and the config, by the rules the
 * renderer and version.cam's renders both use. One function, so the track
 * the player steps with is the one the author previewed.
 *
 * Only a recording made with `guide: true` has a track. The others have no
 * `controls.json`, and this says so with null.
 */

/** What the track needs to know about the film the recording becomes. */
export type TrackRender = {
  /** The config's output size, before it takes the recording's shape. */
  output: { width: number; height: number };
  /** The config's `theme.presentation`, or null when it is off. */
  presentation: Presentation | null;
  /** The config's crossfade, which decides the frame a beat is shown at. */
  crossfadeFrames: number;
};

/** The parts of the config a track depends on. */
export function trackRenderOf(config: ResolvedConfig): TrackRender {
  return {
    output: config.output,
    presentation: config.theme.presentation,
    crossfadeFrames: config.motion.crossfadeFrames,
  };
}

/**
 * The same, from the render config a publish sends, which carries the
 * config's output, presentation and motion as they are: the publish builds
 * its track from what it tells version.cam the film is.
 */
export function trackRenderOfPublished(
  render: PublishedRenderConfig,
): TrackRender {
  const crossfade = render.motion.crossfadeFrames;
  return {
    output: render.output,
    presentation: render.theme.presentation as Presentation | null,
    crossfadeFrames: typeof crossfade === "number" ? crossfade : 0,
  };
}

/**
 * The track of the recording in `dir`, or null when the clip did not ask
 * for a guide.
 */
export function readTrack(dir: string, render: TrackRender): Guide | null {
  const controlsFile = join(dir, CONTROLS_FILE);
  if (!existsSync(controlsFile)) return null;
  const timeline = JSON.parse(
    readFileSync(join(dir, "timeline.json"), "utf8"),
  ) as Timeline;
  const targets = readJson<Targets>(join(dir, TARGETS_FILE)) ?? {};
  const controls = readJson<Controls>(controlsFile) ?? {};

  // The film takes the recording's own shape at the config's longer side,
  // as `render` and version.cam's renders size it: a phone clip is a
  // portrait film in a landscape project.
  const film = outputSize(
    timeline.viewport,
    Math.max(render.output.width, render.output.height),
  );
  // Where the app is drawn inside that frame, as fractions of it, so a mark
  // over a control lands on it even when a presentation backdrop surrounds
  // the app.
  const area = frameAreaFor(film, timeline.viewport, render.presentation);
  return buildGuide(timeline, targets, controls, {
    frameArea: {
      x: area.x / film.width,
      y: area.y / film.height,
      w: area.w / film.width,
      h: area.h / film.height,
    },
    filmSize: film,
    beatFrame: (label) => {
      const beat = frameAtMark(timeline, label, render.crossfadeFrames);
      return "error" in beat ? 0 : beat.frame;
    },
  });
}

/**
 * The track as the file both `guide.json` and a publish carry: indented
 * JSON with a final newline, so the bytes, and the hash a publish names,
 * are the same wherever it is written from the same recording.
 */
export function trackBytes(track: Guide): Buffer {
  return Buffer.from(`${JSON.stringify(track, null, 2)}\n`);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}
