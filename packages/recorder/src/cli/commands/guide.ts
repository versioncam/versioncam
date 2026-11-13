import { parseArgs } from "node:util";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { launchBrowser } from "../../driver/launch.js";
import { CONTROLS_FILE, TARGETS_FILE } from "../../driver/reports.js";
import type { Controls, Targets } from "../../driver/reports.js";
import { loadConfig } from "../../loader.js";
import {
  openRenderPage,
  readTimeline,
  renderConfigFor,
} from "../../render/render.js";
import type { RenderTarget } from "../../render/render.js";
import { frameAreaFor } from "../../render/presentation.js";
import { frameAtMark } from "../../render/sampling.js";
import { buildGuide } from "../../guide/model.js";
import type { Guide } from "../../guide/model.js";
import type { Rect } from "../../core/timeline.js";
import { compareGuides } from "../../guide/changes.js";
import { guideMarkdown } from "../../guide/markdown.js";
import { guidePage } from "../../guide/page.js";
import { cropSteps } from "../../guide/pictures.js";
import { NEEDS_A_NAME } from "../../guide/sentences.js";

/**
 * A guide built from a clip's recording: the film, the steps in words with a
 * picture of each control, and a page to watch it or click through it.
 *
 * Nothing in it is written by hand. Record the clip again after the app
 * changes, run this again, and the words and pictures say what the app says
 * now; `--against` the previous guide's `guide.json` says what changed.
 *
 * It reads the recording and its render and drives nothing, so the app does
 * not need to be running.
 */
export async function guide(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    options: {
      single: { type: "boolean", default: false },
      against: { type: "string" },
    },
    strict: false,
    allowPositionals: true,
  });
  const id = positionals[0] as string | undefined;
  if (!id) {
    process.stderr.write(
      "guide needs a clip id. Usage: versioncam guide <id> [--single] [--against <guide.json>]\n",
    );
    return 1;
  }

  const config = await loadConfig(process.cwd());
  const dir = join(config.recordingsDir, id);
  const timelineFile = join(dir, "timeline.json");
  if (!existsSync(timelineFile)) {
    process.stderr.write(
      `There is no recording of "${id}". If "${id}" is a clip id, run \`npx versioncam record ${id}\` first.\n`,
    );
    return 1;
  }
  // The film has to be the recording the steps were read from, or the
  // click-through stops where nothing is.
  const film = join(config.outputDir, `${id}.mp4`);
  if (!existsSync(film)) {
    process.stderr.write(
      `There is no film of "${id}" yet. Run \`npx versioncam render ${id}\`, then run this command again.\n`,
    );
    return 1;
  }
  if (statSync(film).mtimeMs < statSync(timelineFile).mtimeMs) {
    process.stderr.write(
      `The film of "${id}" is older than its recording, so it may not show what the steps say. Run \`npx versioncam render ${id}\`, then run this command again.\n`,
    );
    return 1;
  }
  const controlsFile = join(dir, CONTROLS_FILE);
  if (!existsSync(controlsFile)) {
    process.stderr.write(
      `The recording of "${id}" doesn't say what its controls are called, because an older version of versioncam made it. Run \`npx versioncam record ${id}\`, then run this command again.\n`,
    );
    return 1;
  }
  // Read now, before the output folder is emptied: the earlier guide may be
  // the one in it.
  const before = values.against as string | undefined;
  const previous = before === undefined ? null : readJson<Guide>(before);
  if (before !== undefined && !previous?.steps) {
    process.stderr.write(
      `versioncam can't read a guide at ${before}. Name the guide.json of an earlier guide of "${id}".\n`,
    );
    return 1;
  }

  const timeline = await readTimeline(config, id);
  const targets = readJson<Targets>(join(dir, TARGETS_FILE)) ?? {};
  const controls = readJson<Controls>(controlsFile) ?? {};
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
      config.theme.accent,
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

  copyFileSync(film, join(out, "film.mp4"));
  const webm = join(config.outputDir, `${id}.webm`);
  const hasWebm = existsSync(webm);
  if (hasWebm) copyFileSync(webm, join(out, "film.webm"));
  writeFileSync(join(out, "guide.json"), `${JSON.stringify(built, null, 2)}\n`);
  writeFileSync(join(out, "guide.md"), guideMarkdown(built));
  writeFileSync(
    join(out, "index.html"),
    guidePage(built, {
      film: "film.mp4",
      webm: hasWebm ? "film.webm" : undefined,
      picture: (path) => path,
    }),
  );

  const where = (file: string) => relative(process.cwd(), file) || file;
  process.stdout.write(`${where(join(out, "index.html"))}\n`);
  if (values.single === true) {
    const single = join(config.outputDir, `${id}-guide.html`);
    writeFileSync(single, singlePage(built, out));
    process.stdout.write(`${where(single)}\n`);
  }

  // How far the guide leans on the page's names: controls that show no
  // words, whose steps print the name a screen reader hears, and controls
  // with no name at all, whose steps point at the picture.
  const acting = built.steps.filter((step) => NEEDS_A_NAME.has(step.call));
  const unshown = acting.filter((step) => !step.control?.label);
  const unnamed = unshown.filter((step) => !step.control?.name);
  const list = (steps: typeof acting) =>
    `${steps.length === 1 ? "step" : "steps"} ${steps.map((s) => s.n).join(", ")}`;
  let names: string;
  if (unshown.length === 0) {
    names = "Every control shows its name on the screen.";
  } else {
    names =
      unshown.length === unnamed.length
        ? ""
        : `${unshown.length - unnamed.length} of ${acting.length} controls show no words, so the guide uses the name a screen reader hears (${list(unshown.filter((s) => s.control?.name))}).`;
    if (unnamed.length > 0) {
      names += `${names ? " " : ""}${unnamed.length} of ${acting.length} ${unnamed.length === 1 ? "control has" : "controls have"} no name at all, so the guide points at the picture (${list(unnamed)}).`;
    }
  }
  process.stdout.write(
    `${built.title}: ${built.steps.length} ${built.steps.length === 1 ? "step" : "steps"}, ${built.beats.length} ${built.beats.length === 1 ? "beat" : "beats"}. ${names}\n`,
  );

  if (previous) {
    const changes = compareGuides(previous, built);
    writeFileSync(join(out, "changes.md"), changes.text);
    process.stdout.write(`\n${changes.text}`);
    process.stdout.write(`${where(join(out, "changes.md"))}\n`);
  }
  return 0;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * The page with the film and every picture inside it, so it is one file that
 * opens anywhere: from a disk, a mail, a phone. The mp4 alone: every browser
 * a person opens it in plays H.264, and the WebM would triple the file.
 */
function singlePage(built: Guide, out: string): string {
  const inline = (path: string, type: string) =>
    `data:${type};base64,${readFileSync(join(out, path)).toString("base64")}`;
  return guidePage(built, {
    film: inline("film.mp4", "video/mp4"),
    picture: (path) => inline(path, "image/png"),
  });
}
