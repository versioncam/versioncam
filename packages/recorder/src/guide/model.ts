import { evalCamera } from "../core/camera.js";
import type { Rect, Timeline } from "../core/timeline.js";
import type { Controls, Targets } from "../driver/reports.js";
import {
  GUIDE_CALLS,
  nameMarkdown,
  sentenceFor,
  shownName,
} from "./sentences.js";

/**
 * A guide: the clip's steps in words, each with the picture of its control,
 * and where in the film each one happens.
 *
 * Everything here is read off the recording (the timeline, `targets.json`,
 * `controls.json`) and nothing is written by hand, so when the app renames a
 * button and CI records the clip again, the guide says the new name without
 * anyone touching it. It is also what `--against` compares: two guides of
 * the same clip, before and after a change, differ exactly where the app's
 * words or pictures did.
 */
export type Guide = {
  version: 1;
  clipId: string;
  title: string;
  /** The versioncam that recorded it, from the timeline's meta. */
  recorder: string;
  appCommit: string;
  /** Seconds. */
  duration: number;
  /** The film's frame rate, so a page can stop on a given frame. */
  fps: number;
  /** The film's size in pixels, so a page can lay it out before it loads. */
  film?: { width: number; height: number };
  /** The page the clip starts on, said above the steps rather than as one. */
  start?: { path: string };
  steps: GuideStep[];
  /** Where the clip's labelled settles left the page, with the frame of each. */
  beats: GuideBeat[];
};

export type GuideStep = {
  /** 1, 2, 3, as the reader sees them. */
  n: number;
  /** The index in the timeline's `steps`, and in `targets.json` and `controls.json`. */
  step: number;
  call: string;
  /** Markdown: the control's name in bold. */
  sentence: string;
  /** The caption on screen when the step begins, when it says something new. */
  note?: string;
  /** Seconds into the film where the step begins. */
  t: number;
  /** The second its pointer goes down, for a step that presses one. */
  press?: number;
  /**
   * The control: its role, the name a screen reader hears, the words on it
   * as the screen shows them, and the author's description of it. The
   * sentence prints the words when there are some, then the description,
   * then the name.
   */
  control?: {
    role?: string;
    name?: string;
    label?: string;
    described?: string;
  };
  /** The key a `press` step pressed, and how many times in a row. */
  key?: string;
  times?: number;
  /** What a typing step typed. Never a password's. */
  text?: string;
  /**
   * The control on the page when the step began, in CSS pixels: its box from
   * `targets.json`, or a small box around the press for a click at a point.
   */
  box?: Rect;
  /** `steps/01.png`, for a step with a control to show. */
  crop?: string;
  /**
   * A hash of the control's own pixels in the crop, so two guides can tell
   * a control that looks different from one whose neighbours changed.
   */
  look?: string;
  /**
   * The step's control as the film shows it at `press`, in fractions of the
   * film's frame. The camera may be zoomed or moving, so this is where a
   * viewer has to click in the film, not where the control was on the page.
   * Absent when the control is outside the frame at that moment.
   */
  hotspot?: Rect;
};

export type GuideBeat = {
  /** The settle's label, as the clip's author wrote it. */
  label: string;
  /** The label as a reader sees it under the picture: in sentence case. */
  caption: string;
  /** Seconds into the film. */
  t: number;
  /** The frame the beat's picture is taken from. */
  frame: number;
  image: string;
};

export type GuideOptions = {
  /**
   * Where the app is drawn inside the film's frame, in fractions of it. All
   * of it, unless the config's presentation sets the app on a backdrop.
   */
  frameArea?: Rect;
  /**
   * The frame each beat's picture should come from, by the beat's label:
   * past a crossfade, as `frame --at` picks it. The mark's own frame when
   * not given.
   */
  beatFrame?: (label: string) => number;
  /** The film's size in pixels. */
  filmSize?: { width: number; height: number };
};

/** A step that presses the pointer but has no target box: a box around the press. */
const PRESS_BOX = 40;

/** Two digits, so the files sort in step order up to 99 steps. */
export function numbered(n: number): string {
  return String(n).padStart(2, "0");
}

export function buildGuide(
  timeline: Timeline,
  targets: Targets,
  controls: Controls,
  options: GuideOptions = {},
): Guide {
  const fps = timeline.fps;
  const timelineSteps = timeline.steps ?? [];
  // A recording older than marks, captions or the pointer's track has none
  // of them, and is read as having none rather than refused.
  const marks = timeline.marks ?? [];
  const captions = timeline.captions ?? [];
  const pointer = timeline.pointer ?? [];
  const area = options.frameArea ?? { x: 0, y: 0, w: 1, h: 1 };
  const title = timeline.meta.title;

  // The first `open` is where the clip starts, and a guide says that once,
  // above its steps. A later one goes to another page, which is a step.
  const firstOpen = timelineSteps.findIndex((s) => s.call === "open");
  const start =
    firstOpen >= 0 && controls[String(firstOpen)]?.path
      ? { path: controls[String(firstOpen)].path as string }
      : undefined;

  const steps: GuideStep[] = [];
  let lastNote: string | undefined;
  timelineSteps.forEach((step, index) => {
    if (!GUIDE_CALLS.has(step.call) || index === firstOpen) return;
    const said = controls[String(index)] ?? {};
    // Work off camera is a step only when the author said what a reader
    // does there; without words it is the clip's own setup.
    if (step.call === "offCamera" && !said.guide) return;
    const t = step.frame / fps;

    // The same key pressed again straight after is one step, said with a
    // count: "Press **Tab** three times."
    const previous = steps.at(-1);
    if (
      step.call === "press" &&
      previous?.call === "press" &&
      previous.key !== undefined &&
      previous.key === said.key
    ) {
      previous.times = (previous.times ?? 1) + 1;
      previous.sentence = sentenceFor("press", said, previous.times);
      return;
    }
    // The step ends where the next line of the script begins, whatever that
    // line is, so a press found before then is this step's own.
    const next = timelineSteps[index + 1];
    const end = next ? next.frame / fps : Infinity;
    // Work off camera presses nothing a viewer sees, whatever the clip's
    // own code did to the page.
    const down =
      step.call === "offCamera"
        ? undefined
        : pointer.find((p) => p.kind === "down" && p.t >= t && p.t < end);

    // Numbered once the list is final: steps can still merge below.
    const n = 0;
    const guideStep: GuideStep = {
      n,
      step: index,
      call: step.call,
      sentence: sentenceFor(step.call, said),
      t,
    };

    // The caption on screen as the step begins: the latest to start, if two
    // overlap.
    const caption = captions
      .filter((c) => c.t0 <= t && t < c.t1)
      .sort((a, b) => b.t0 - a.t0)[0];
    // A caption that repeats the title, or the note of the step before, says
    // nothing new under this one. A clip's opening caption is usually its
    // title, and it stays up for the whole clip.
    if (caption && caption.text !== title && caption.text !== lastNote) {
      guideStep.note = caption.text;
    }
    lastNote = caption?.text;

    if (down) guideStep.press = down.t;
    if (said.text !== undefined && !said.secret) guideStep.text = said.text;
    if (said.key !== undefined) guideStep.key = said.key;
    if (said.role || said.name || said.label || said.described) {
      const control: GuideStep["control"] = {};
      if (said.role) control.role = said.role;
      if (said.name) control.name = said.name;
      if (said.label) control.label = said.label;
      if (said.described) control.described = said.described;
      guideStep.control = control;
    }

    // The box of the control, or for a press with no locator (a click at a
    // point), a small box around where the pointer went down.
    const box =
      targets[String(index)] ??
      (down
        ? {
            x: down.at[0] - PRESS_BOX / 2,
            y: down.at[1] - PRESS_BOX / 2,
            w: PRESS_BOX,
            h: PRESS_BOX,
          }
        : undefined);
    if (box) guideStep.box = box;
    if (box && down) {
      const spot = throughCamera(box, evalCamera(timeline.camera, down.t));
      if (spot) {
        guideStep.hotspot = {
          x: area.x + spot.x * area.w,
          y: area.y + spot.y * area.h,
          w: spot.w * area.w,
          h: spot.h * area.h,
        };
      }
    }
    steps.push(guideStep);
  });

  const merged = replacements(steps);
  merged.forEach((step, i) => {
    step.n = i + 1;
    if (step.box) step.crop = `steps/${numbered(step.n)}.png`;
  });

  // The recorder labels the settle of each `open` itself; that is the start,
  // not a beat the author wrote.
  const opened = new Set(
    timelineSteps.flatMap((s, i) =>
      s.call === "open" && controls[String(i)]?.path
        ? [`open ${controls[String(i)].path}`]
        : [],
    ),
  );
  const beats = marks
    .filter((mark) => !opened.has(mark.label))
    .map((mark, i) => ({
      label: mark.label,
      caption: mark.label.charAt(0).toUpperCase() + mark.label.slice(1),
      t: mark.frame / fps,
      frame: options.beatFrame?.(mark.label) ?? mark.frame,
      image: `beats/${numbered(i + 1)}.png`,
    }));

  return {
    version: 1,
    clipId: timeline.clipId,
    title,
    recorder: timeline.meta.recorder ?? "unknown",
    appCommit: timeline.meta.appCommit,
    duration: timeline.durationFrames / fps,
    fps,
    ...(options.filmSize ? { film: options.filmSize } : {}),
    ...(start ? { start } : {}),
    steps: merged,
    beats,
  };
}

/**
 * A box on the page as the camera frames it, in fractions of the frame, or
 * null when its middle is outside the frame. Clipped to the frame's edges,
 * so a mark over a half-visible control stays inside the film.
 */
export function throughCamera(box: Rect, camera: Rect): Rect | null {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  if (
    cx < camera.x ||
    cy < camera.y ||
    cx > camera.x + camera.w ||
    cy > camera.y + camera.h
  ) {
    return null;
  }
  const x0 = Math.max(box.x, camera.x);
  const y0 = Math.max(box.y, camera.y);
  const x1 = Math.min(box.x + box.w, camera.x + camera.w);
  const y1 = Math.min(box.y + box.h, camera.y + camera.h);
  return {
    x: (x0 - camera.x) / camera.w,
    y: (y0 - camera.y) / camera.h,
    w: (x1 - x0) / camera.w,
    h: (y1 - y0) / camera.h,
  };
}

export type OutlineItem =
  { kind: "step"; step: GuideStep } | { kind: "beat"; beat: GuideBeat };

/**
 * The steps and the beats in the order they happen: each beat after the
 * step that led to it. A dialog that opens after the first of two clicks is
 * read between them, not after both.
 */
export function outline(guide: Guide): OutlineItem[] {
  const items: OutlineItem[] = [];
  const beats = [...guide.beats].sort((a, b) => a.t - b.t);
  let b = 0;
  guide.steps.forEach((step, i) => {
    // Beats before the first step, which a clip rarely has.
    if (i === 0) {
      for (; b < beats.length && beats[b].t < step.t; b += 1) {
        items.push({ kind: "beat", beat: beats[b] });
      }
    }
    items.push({ kind: "step", step });
    const next = guide.steps[i + 1];
    for (; b < beats.length && (!next || beats[b].t < next.t); b += 1) {
      items.push({ kind: "beat", beat: beats[b] });
    }
  });
  for (; b < beats.length; b += 1) items.push({ kind: "beat", beat: beats[b] });
  return items;
}

/** Roles of a field a reader types into. */
const FIELDS: ReadonlySet<string> = new Set([
  "textbox",
  "searchbox",
  "combobox",
  "spinbutton",
]);

/**
 * The usual way a clip edits a field that already holds text: click it,
 * select everything, type. Three steps for one thing a reader does, so they
 * read as one: 'Replace the text in **Name** with "Mira Halloran".' Only
 * when all three are about the same field, and never for a secret, whose
 * text the guide does not print. The step keeps the click's press, picture
 * and mark, which is where the reader starts.
 */
function replacements(steps: GuideStep[]): GuideStep[] {
  const out: GuideStep[] = [];
  for (let i = 0; i < steps.length; i += 1) {
    const [click, select, typing] = [steps[i], steps[i + 1], steps[i + 2]];
    const field = click.control ? shownName(click.control) : undefined;
    const same =
      typing?.control &&
      shownName(typing.control) === field &&
      typing.text !== undefined;
    if (
      click.call === "click" &&
      field &&
      FIELDS.has(click.control?.role ?? "") &&
      select?.call === "press" &&
      /^(ControlOrMeta|Control|Meta)\+a$/i.test(select.key ?? "") &&
      select.times === undefined &&
      (typing?.call === "type" || typing?.call === "typeInto") &&
      same
    ) {
      out.push({
        ...click,
        sentence: `Replace the text in ${nameMarkdown(click.control ?? {})} with "${typing.text}".`,
        text: typing.text,
        note: click.note ?? select.note ?? typing.note,
      });
      i += 2;
      continue;
    }
    out.push(click);
  }
  return out;
}
