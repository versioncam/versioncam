import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ResolvedConfig } from "../config.js";
import type { Rect } from "../core/timeline.js";
import { launchBrowser } from "../driver/launch.js";
import { CONTROLS_FILE } from "../driver/reports.js";
import type { Controls } from "../driver/reports.js";
import type { Timeline } from "../core/timeline.js";
import { pngSize } from "../publish/manifest.js";
import { openRenderPage, readTimeline } from "../render/render.js";
import type { RenderTarget } from "../render/render.js";
import { guideMarkdown } from "./markdown.js";
import type { Guide } from "./model.js";
import { previewPage } from "./page.js";
import { playerPage } from "./player.js";
import { cropSteps } from "./pictures.js";
import { readTrack, trackBytes, trackRenderOf } from "./track.js";

/**
 * The guide's files for a clip whose recording and film exist, in
 * `<outputDir>/<id>-guide/`, which is emptied first: the two pieces a
 * reader gets, `player.html` (the film and the track in one file, which
 * plays or steps) and `guide.md` with its pictures in `steps/`; the
 * author's `preview.html` with the film and the beats' pictures beside it;
 * and `guide.json`, the track.
 *
 * Apart from the command that checks what it needs and prints what it made,
 * so a test can build a real guide from a recording the way a reader gets
 * one.
 */
export async function writeGuide(
  config: ResolvedConfig,
  id: string,
): Promise<{
  guide: Guide;
  out: string;
  timeline: Timeline;
  controls: Controls;
}> {
  const dir = join(config.recordingsDir, id);
  const timeline = await readTimeline(config, id);
  const controls = readJson<Controls>(join(dir, CONTROLS_FILE)) ?? {};
  const target: RenderTarget = { kind: "recording", id, dir };
  // The same track a publish sends, from the recording alone; the pictures
  // below are what this command adds to it.
  const built = readTrack(dir, trackRenderOf(config));
  if (!built) {
    throw new Error(
      `The recording of "${id}" has no controls.json, so it has no track.`,
    );
  }

  const out = join(config.outputDir, `${id}-guide`);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "steps"), { recursive: true });
  mkdirSync(join(out, "beats"), { recursive: true });

  const browser = await launchBrowser();
  try {
    // Each step's picture, from the state its first frame shows.
    const withCrops = built.steps.filter((step) => step.crop && step.box);
    const crops = await cropSteps(
      browser,
      withCrops.map((step) => {
        const frame = timeline.steps?.[step.step]?.frame ?? 0;
        const state =
          timeline.states[
            timeline.frames[Math.min(frame, timeline.frames.length - 1)]
          ];
        return { state: join(dir, "states", state), box: step.box as Rect };
      }),
      timeline.viewport,
    );
    withCrops.forEach((step, i) => {
      writeFileSync(join(out, step.crop as string), crops[i].png);
      step.look = crops[i].look;
    });

    // Each beat as the film shows it, from one render page.
    if (built.beats.length > 0) {
      const { page } = await openRenderPage(browser, config, target);
      try {
        for (const beat of built.beats) {
          await page.evaluate((n) => window.__render?.setFrame(n), beat.frame);
          writeFileSync(
            join(out, beat.image),
            await page.locator("#stage").screenshot({ type: "png" }),
          );
        }
      } finally {
        await page.context().close();
      }
    }
  } finally {
    await browser.close();
  }

  copyFileSync(join(config.outputDir, `${id}.mp4`), join(out, "film.mp4"));
  const webm = join(config.outputDir, `${id}.webm`);
  const hasWebm = existsSync(webm);
  if (hasWebm) copyFileSync(webm, join(out, "film.webm"));
  writeFileSync(join(out, "guide.json"), trackBytes(built));
  writeFileSync(join(out, "guide.md"), guideMarkdown(built));
  // Every picture is a PNG this function just wrote, so its header is there
  // to read.
  const size = (path: string) => pngSize(readFileSync(join(out, path)));
  writeFileSync(
    join(out, "preview.html"),
    previewPage(built, {
      film: "film.mp4",
      webm: hasWebm ? "film.webm" : undefined,
      picture: (path) => path,
      size,
    }),
  );
  // The player, with the film inside, so it is one file that opens anywhere:
  // from a disk, a mail, a phone. The mp4 alone: every browser a person
  // opens it in plays H.264, and the WebM would triple the file.
  writeFileSync(
    join(out, "player.html"),
    playerPage(built, {
      film: `data:video/mp4;base64,${readFileSync(join(out, "film.mp4")).toString("base64")}`,
      type: "video/mp4",
    }),
  );
  return { guide: built, out, timeline, controls };
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}
