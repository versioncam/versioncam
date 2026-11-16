import type { Timeline } from "../core/timeline.js";
import type { Controls } from "../driver/reports.js";
import type { Guide } from "./model.js";
import { NEEDS_A_NAME, keyIntent, keyName, shownName } from "./sentences.js";
import { sentTrack, trackOverLimit } from "./track.js";

/**
 * Where a reader of a guide would get stuck, and what the clip's author can
 * write in the clip to fix it.
 *
 * A guide can only say what the recording saw. A control the page gives no
 * name, work done off camera, a key pressed for a reason only the author
 * knows: each leaves a step a reader cannot follow from the words alone, and
 * each is fixed by the author saying one thing in the clip. So the command
 * prints these after its counts, one line each with the fix, and `--strict`
 * fails on the first two kinds, for CI and for an agent that writes a clip
 * and runs the command until it is quiet.
 */
export type Finding = {
  /**
   * `unnamed`: a step that points at the picture, because its control has
   * no name. `unsaid`: work off camera, after the first step, that the guide
   * says nothing about. `unexplained`: a key whose sentence does not say what
   * it does, with no caption to say it either. `too-large`: a track over one
   * of version.cam's limits, which a publish leaves out, sending the video
   * without its steps.
   */
  kind: "unnamed" | "unsaid" | "unexplained" | "too-large";
  /** Where in the guide, for printing in order: a step's number, or between two. */
  at: number;
  /** The line the command prints. */
  text: string;
};

/**
 * The kinds `--strict` fails on: the two a reader cannot get past, and a
 * track version.cam would never get.
 */
export const FAILS_STRICT: ReadonlySet<Finding["kind"]> = new Set([
  "unnamed",
  "unsaid",
  "too-large",
]);

export function findings(
  guide: Guide,
  timeline: Timeline,
  controls: Controls,
): Finding[] {
  const out: Finding[] = [];
  const steps = guide.steps;

  // Before anything a reader meets: a track over one of version.cam's
  // limits never gets there, and a publish sends the video without it.
  const over = trackOverLimit(sentTrack(guide));
  if (over) {
    out.push({
      kind: "too-large",
      at: 0,
      text: `The steps can't go to version.cam, because ${over.reason}, so a publish sends the video without them. ${over.fix}`,
    });
  }

  for (const step of steps) {
    if (NEEDS_A_NAME.has(step.call) && !shownName(step.control ?? {})) {
      out.push({
        kind: "unnamed",
        at: step.n,
        text: `Step ${step.n} points at the picture: the control has no name. Name it in the clip with \`.describe("…")\`.`,
      });
    }
    if (
      step.call === "press" &&
      step.key !== undefined &&
      !step.note &&
      !keyIntent(step.key, step.times ?? 1)
    ) {
      out.push({
        kind: "unexplained",
        at: step.n,
        text: `Step ${step.n} presses ${keyName(step.key)} and does not say why. A caption before it becomes its note.`,
      });
    }
  }

  // Off-camera work before the first step is the clip's setup (mocking an
  // API, signing in), not something a reader does, so only what comes after
  // it counts. With words, it is a step of its own and not here.
  const first = steps[0]?.step;
  if (first !== undefined) {
    (timeline.steps ?? []).forEach((step, index) => {
      if (step.call !== "offCamera" || index < first) return;
      if (controls[String(index)]?.guide) return;
      const before = steps.filter((s) => s.step < index).at(-1);
      const after = steps.find((s) => s.step > index);
      const where =
        before && after
          ? `Between steps ${before.n} and ${after.n}`
          : before
            ? `After step ${before.n}`
            : `Before step ${after?.n ?? 1}`;
      out.push({
        kind: "unsaid",
        at: (before?.n ?? 0) + 0.5,
        text: `${where} the clip works off camera and the guide says nothing. If a reader does something there, say it: \`offCamera(fn, { guide: "…" })\`.`,
      });
    });
  }

  return out.sort((a, b) => a.at - b.at);
}
