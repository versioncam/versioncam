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
import { CONTROLS_FILE, TARGETS_FILE } from "../driver/reports.js";
import type { Controls, Targets } from "../driver/reports.js";
import type { Timeline } from "../core/timeline.js";
import { pngSize } from "../publish/manifest.js";
import { frameAreaFor } from "../render/presentation.js";
import {
  openRenderPage,
  readTimeline,
  renderConfigFor,
} from "../render/render.js";
import type { RenderTarget } from "../render/render.js";
import { frameAtMark } from "../render/sampling.js";
import { guideMarkdown } from "./markdown.js";
import { buildGuide } from "./model.js";
import type { Guide } from "./model.js";
import { guidePage } from "./page.js";
import { cropSteps } from "./pictures.js";

/**
 * The guide's files for a clip whose recording and film exist: the steps'
 * pictures, the beats' pictures, the film, `guide.json`, `guide.md` and the
 * page, in `<outputDir>/<id>-guide/`, which is emptied first. With `single`,
 * also the page with everything inside it, as `<outputDir>/<id>-guide.html`.
 *
 * Apart from the command that checks what it needs and prints what it made,
 * so a test can build a real guide from a recording the way a reader gets
 * one.
 */
export async function writeGuide(
  config: ResolvedConfig,
  id: string,
  options: { single?: boolean } = {},
): Promise<{
  guide: Guide;
  out: string;
  single?: string;
  timeline: Timeline;
  controls: Controls;
}> {
  const dir = join(config.recordingsDir, id);
  const timeline = await readTimeline(config, id);
  const targets = readJson<Targets>(join(dir, TARGETS_FILE)) ?? {};
  const controls = readJson<Controls>(join(dir, CONTROLS_FILE)) ?? {};
  const target: RenderTarget = { kind: "recording", id, dir };

  // Where the film draws the app, as fractions of its frame, so a mark over
  // a control lands on it even when a presentation backdrop surrounds it.
  const renderConfig = await renderConfigFor(config, target);
  const canvas = renderConfig.output;
  const area = frameAreaFor(
    canvas,
    timeline.viewport,
    config.theme.presentation,
  );
  const built = buildGuide(timeline, targets, controls, {
    frameArea: {
      x: area.x / canvas.width,
      y: area.y / canvas.height,
      w: area.w / canvas.width,
      h: area.h / canvas.height,
    },
    filmSize: canvas,
    beatFrame: (label) => {
      const beat = frameAtMark(timeline, label, config.motion.crossfadeFrames);
      return "error" in beat ? 0 : beat.frame;
    },
  });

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
  writeFileSync(join(out, "guide.json"), `${JSON.stringify(built, null, 2)}\n`);
  writeFileSync(join(out, "guide.md"), guideMarkdown(built));
  // Every picture is a PNG this function just wrote, so its header is there
  // to read.
  const size = (path: string) => pngSize(readFileSync(join(out, path)));
  writeFileSync(
    join(out, "index.html"),
    guidePage(built, {
      film: "film.mp4",
      webm: hasWebm ? "film.webm" : undefined,
      picture: (path) => path,
      size,
    }),
  );

  if (!options.single) return { guide: built, out, timeline, controls };
  // The page with the film and every picture inside it, so it is one file
  // that opens anywhere: from a disk, a mail, a phone. The mp4 alone: every
  // browser a person opens it in plays H.264, and the WebM would triple the
  // file.
  const inline = (path: string, type: string) =>
    `data:${type};base64,${readFileSync(join(out, path)).toString("base64")}`;
  const single = join(config.outputDir, `${id}-guide.html`);
  writeFileSync(
    single,
    guidePage(built, {
      film: inline("film.mp4", "video/mp4"),
      picture: (path) => inline(path, "image/png"),
      size,
    }),
  );
  return { guide: built, out, single, timeline, controls };
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}
