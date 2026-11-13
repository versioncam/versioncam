import { parseArgs } from "node:util";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CONTROLS_FILE } from "../../driver/reports.js";
import { loadConfig } from "../../loader.js";
import type { Guide } from "../../guide/model.js";
import { compareGuides } from "../../guide/changes.js";
import { NEEDS_A_NAME } from "../../guide/sentences.js";
import { readJson, writeGuide } from "../../guide/write.js";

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

  const {
    guide: built,
    out,
    single,
  } = await writeGuide(config, id, {
    single: values.single === true,
  });
  const where = (file: string) => relative(process.cwd(), file) || file;
  process.stdout.write(`${where(join(out, "index.html"))}\n`);
  if (single) process.stdout.write(`${where(single)}\n`);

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
