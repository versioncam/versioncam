import type { Guide, GuideStep } from "./model.js";
import { nameMarkdown, shownName } from "./sentences.js";

/**
 * What changed between two guides of the same clip, in words: the first
 * draft of the comment a pull request would get when it changes what a guide
 * says.
 *
 * Steps are paired by what they do, in order, so a step added or removed in
 * the middle reads as that, not as every step after it changing. A paired
 * step then reports what a reader of the guide would notice: the control's
 * name, the text typed, the key, or the control looking different under the
 * same name. A control's look is its own pixels, not the whole crop: a crop
 * shows the controls around it too, and a renamed label above a field is
 * that label's change, not the field's.
 */
export type GuideChanges = {
  /** Steps of the new guide that are new or say something different. */
  changed: number;
  removed: number;
  /** The report, as Markdown, one line per change under a summary line. */
  text: string;
};

export function compareGuides(before: Guide, after: Guide): GuideChanges {
  const pairs = align(before.steps, after.steps);
  const lines: string[] = [];
  let changed = 0;
  let removed = 0;
  for (const [old, now] of pairs) {
    if (old && !now) {
      removed += 1;
      lines.push(
        `  Step ${old.n} of the old guide is gone. It read: ${old.sentence}`,
      );
      continue;
    }
    if (!old && now) {
      changed += 1;
      lines.push(`  Step ${now.n} is new: ${now.sentence}`);
      continue;
    }
    if (!old || !now) continue;
    const said = differences(old, now);
    if (said.length > 0) {
      changed += 1;
      for (const line of said) lines.push(`  Step ${now.n}: ${line}`);
    }
  }

  const total = after.steps.length;
  let summary: string;
  if (changed === 0 && removed === 0) {
    summary = `${after.title}: no step changed.`;
  } else {
    summary = `${after.title}: ${changed} of ${total} ${total === 1 ? "step" : "steps"} changed`;
    if (removed > 0) {
      summary += `, and ${removed} ${removed === 1 ? "step was" : "steps were"} removed`;
    }
    summary += ".";
  }
  return { changed, removed, text: [summary, ...lines].join("\n") + "\n" };
}

/** What a reader would notice between two versions of one step. */
function differences(old: GuideStep, now: GuideStep): string[] {
  const out: string[] = [];
  // The words on the screen first, as the sentence prints them; then the
  // name a screen reader hears, which can change under the same words.
  const oldName = shown(old);
  const newName = shown(now);
  if (oldName !== newName) {
    if (oldName && newName) out.push(`${named(old)} is now ${named(now)}.`);
    else if (newName) out.push(`the control has a name now: ${named(now)}.`);
    else if (oldName) out.push(`${named(old)} has no name now.`);
  } else if (
    newName &&
    old.control?.name &&
    now.control?.name &&
    old.control.name !== now.control.name
  ) {
    out.push(
      `${named(now)} looks the same, but a screen reader now hears "${now.control.name}" where it heard "${old.control.name}".`,
    );
  }
  const oldText = textOf(old);
  const newText = textOf(now);
  if (oldText !== newText) {
    out.push(
      `it types "${newText ?? ""}" now, where it typed "${oldText ?? ""}".`,
    );
  }
  if (old.sentence !== now.sentence && out.length === 0) {
    // The role changed (a link became a button), or the key: the sentence
    // itself is the clearest way to say it.
    out.push(`it now reads: ${now.sentence}`);
  }
  if (out.length === 0 && old.look && now.look && old.look !== now.look) {
    out.push(
      newName
        ? `${named(now)} looks different. Its name has not changed.`
        : "the control looks different in the picture.",
    );
  }
  return out;
}

/** The words a guide prints for a step's control. */
function shown(step: GuideStep): string | undefined {
  return shownName(step.control ?? {});
}

/** Those words as its sentence prints them: bold only when on the screen. */
function named(step: GuideStep): string {
  return nameMarkdown(step.control ?? {}) ?? "";
}

/** The text a typing step typed; nothing for any other step, or a secret. */
function textOf(step: GuideStep): string | undefined {
  return step.text;
}

/**
 * How alike two steps are: the same call on a control of the same name is a
 * step that stayed, the same call alone is a step that changed, anything
 * else is no pair at all.
 */
function likeness(a: GuideStep, b: GuideStep): number {
  if (a.call !== b.call) return 0;
  return a.control?.name === b.control?.name ? 2 : 1;
}

/**
 * The two lists of steps paired in order so the pairs are as alike as they
 * can be: a step on one side only is new or gone. Pairing by call alone
 * read a click added before another click as the old click renamed.
 */
function align(
  a: GuideStep[],
  b: GuideStep[],
): [GuideStep | undefined, GuideStep | undefined][] {
  const n = a.length;
  const m = b.length;
  const best: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      const pair = likeness(a[i], b[j]);
      best[i][j] = Math.max(
        pair > 0 ? best[i + 1][j + 1] + pair : 0,
        best[i + 1][j],
        best[i][j + 1],
      );
    }
  }
  const pairs: [GuideStep | undefined, GuideStep | undefined][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const pair = likeness(a[i], b[j]);
    if (pair > 0 && best[i][j] === best[i + 1][j + 1] + pair) {
      pairs.push([a[i], b[j]]);
      i += 1;
      j += 1;
    } else if (best[i + 1][j] >= best[i][j + 1]) {
      pairs.push([a[i], undefined]);
      i += 1;
    } else {
      pairs.push([undefined, b[j]]);
      j += 1;
    }
  }
  for (; i < n; i += 1) pairs.push([a[i], undefined]);
  for (; j < m; j += 1) pairs.push([undefined, b[j]]);
  return pairs;
}
