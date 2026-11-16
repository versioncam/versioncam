import { parseArgs } from "node:util";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CONTROLS_FILE } from "../../driver/reports.js";
import { loadConfig } from "../../loader.js";
import type { Guide } from "../../guide/model.js";
import { compareGuides } from "../../guide/changes.js";
import { STOPS_A_READER, findings } from "../../guide/findings.js";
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
      against: { type: "string" },
      strict: { type: "boolean", default: false },
    },
    strict: false,
    allowPositionals: true,
  });
  const id = positionals[0] as string | undefined;
  if (!id) {
    process.stderr.write(
      "guide needs a clip id. Usage: versioncam guide <id> [--against <guide.json>] [--strict]\n",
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
  // First whether the clip asked for a guide at all: without `guide: true`
  // there is nothing to make one from, and telling the author to render the
  // film first would send them to do work that cannot help.
  const controlsFile = join(dir, CONTROLS_FILE);
  if (!existsSync(controlsFile)) {
    process.stderr.write(noNamesMessage(id));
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
    timeline,
    controls,
  } = await writeGuide(config, id);
  // The two pieces a reader gets, then the author's own page: each path
  // first on its line, for whoever reads this to open or copy, then what
  // it is for.
  const where = (file: string) => relative(process.cwd(), file) || file;
  const made = [
    ["player.html", "plays the clip, or steps through it with ?mode=steps"],
    ["guide.md", "the steps as text, with a picture of each in steps/"],
    [
      "preview.html",
      "everything on one page, for you to check before you use them",
    ],
  ].map(([file, what]) => [where(join(out, file)), what]);
  const width = Math.max(...made.map(([path]) => path.length));
  for (const [path, what] of made) {
    process.stdout.write(`${path.padEnd(width)}  ${what}\n`);
  }

  // How far the guide leans on the page's names: controls that show no
  // words, whose steps print the author's description or the name a screen
  // reader hears, and controls with no name at all, whose steps point at
  // the picture.
  const acting = built.steps.filter((step) => NEEDS_A_NAME.has(step.call));
  const unshown = acting.filter((step) => !step.control?.label);
  const byAuthor = unshown.filter((step) => step.control?.described);
  const byReader = unshown.filter(
    (step) => !step.control?.described && step.control?.name,
  );
  const unnamed = unshown.filter(
    (step) => !step.control?.described && !step.control?.name,
  );
  const list = (steps: typeof acting) =>
    `${steps.length === 1 ? "step" : "steps"} ${steps.map((s) => s.n).join(", ")}`;
  // "1 of 4 controls shows", "2 of 4 controls show": the verb agrees with
  // the count, not with "controls".
  const of = (steps: typeof acting) => `${steps.length} of ${acting.length}`;
  const verb = (steps: typeof acting, one: string, many: string) =>
    steps.length === 1 ? one : many;
  const names: string[] = [];
  if (unshown.length === 0) {
    names.push("Every control shows its name on the screen.");
  }
  if (byReader.length > 0) {
    names.push(
      `${of(byReader)} controls ${verb(byReader, "shows", "show")} no words, so the guide uses the name a screen reader hears (${list(byReader)}).`,
    );
  }
  if (byAuthor.length > 0) {
    names.push(
      `${of(byAuthor)} controls ${verb(byAuthor, "shows", "show")} no words, so the guide uses the clip's description (${list(byAuthor)}).`,
    );
  }
  if (unnamed.length > 0) {
    names.push(
      `${of(unnamed)} controls ${verb(unnamed, "has", "have")} no name at all, so the guide points at the picture (${list(unnamed)}).`,
    );
  }
  process.stdout.write(
    `${built.title}: ${built.steps.length} ${built.steps.length === 1 ? "step" : "steps"}, ${built.beats.length} ${built.beats.length === 1 ? "beat" : "beats"}. ${names.join(" ")}\n`,
  );

  // Where a reader would get stuck, each with what to write in the clip.
  const found = findings(built, timeline, controls);
  for (const finding of found) process.stdout.write(`${finding.text}\n`);
  const stopping = found.filter((f) => STOPS_A_READER.has(f.kind)).length;

  if (previous) {
    const changes = compareGuides(previous, built);
    writeFileSync(join(out, "changes.md"), changes.text);
    process.stdout.write(`\n${changes.text}`);
    process.stdout.write(`${where(join(out, "changes.md"))}\n`);
  }
  if (values.strict === true && stopping > 0) {
    process.stdout.write(
      `A reader can't get past ${stopping === 1 ? "one" : stopping} of these, so --strict fails.\n`,
    );
    return 1;
  }
  return 0;
}

/**
 * What `guide` says about a recording with no `controls.json`: the clip did
 * not ask for a guide, so nothing was read. The fix is one line in the clip,
 * and the message shows it, since the line is the whole of the answer.
 */
export function noNamesMessage(id: string): string {
  return (
    `The recording of "${id}" has nothing for a guide, because its clip doesn't ask for one. ` +
    `Add \`guide: true\` to the clip's options, as in \`clip("${id}", { title: "…", guide: true }, …)\`, ` +
    `then run \`npx versioncam record ${id}\` and this command again.\n`
  );
}
