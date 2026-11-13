import type { StepControl } from "../driver/reports.js";

/**
 * The sentence a guide prints for a step, from what the step did and what the
 * page called the control it did it to.
 *
 * Written by a table rather than by a model, so the same recording always
 * gives the same words, a reviewer can read every sentence the guide could
 * ever say in this file, and a changed sentence in a guide means the app
 * changed. The control's name goes in bold, as the reader will see it on the
 * screen; typed text goes in quotes, as the reader will type it.
 *
 * A control the page gave no name is pointed at instead: "the control in the
 * picture". Each step that has a target has a picture, cropped around it, so
 * the sentence is still true; it is just less use read aloud, and a count of
 * them says how far a guide depends on the app's accessibility.
 */

/** The calls a guide shows as steps, in the reader's words. */
export const GUIDE_CALLS: ReadonlySet<string> = new Set([
  "click",
  "typeInto",
  "type",
  "press",
  "drag",
  "lasso",
  "fileWindow",
  "open",
]);

/**
 * Steps that act on a control a reader has to find. A count of these with no
 * name is the measure of how much a guide leans on the picture.
 */
export const NEEDS_A_NAME: ReadonlySet<string> = new Set([
  "click",
  "typeInto",
  "drag",
  "lasso",
]);

/**
 * Markdown's own characters in a name, escaped, so a button called
 * "**Beta**" prints as itself. The page and `guide.md` read the same escapes.
 */
export function bold(name: string): string {
  return `**${name.replace(/([\\*_`[\]])/g, "\\$1")}**`;
}

/** Text as the reader types it, in quotes. */
function quoted(text: string): string {
  return `"${text}"`;
}

/**
 * A key as a keyboard shows it. Playwright names keys for code ("ArrowDown",
 * "Control+a"); a reader looks for the key cap, and a letter's cap is a
 * capital.
 */
export function keyName(key: string): string {
  const caps: Record<string, string> = {
    ArrowDown: "Down arrow",
    ArrowUp: "Up arrow",
    ArrowLeft: "Left arrow",
    ArrowRight: "Right arrow",
    Control: "Ctrl",
    ControlOrMeta: "Ctrl",
    Meta: "Cmd",
    Escape: "Esc",
    " ": "Space",
  };
  return key
    .split("+")
    .map(
      (part) => caps[part] ?? (part.length === 1 ? part.toUpperCase() : part),
    )
    .join("+");
}

/**
 * What the common shortcuts do, so a reader is told the intent and then the
 * keys: "Select everything (Ctrl+A, or Cmd+A on a Mac)."
 */
const SHORTCUTS: Record<string, string> = {
  a: "Select everything",
  c: "Copy",
  v: "Paste",
  x: "Cut",
  z: "Undo",
  s: "Save",
  f: "Find",
};

/** "twice", "three times": how many times, as a person says it. */
function times(count: number): string {
  const words = [
    "",
    "once",
    "twice",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
  ];
  if (count === 2) return "twice";
  return `${count < words.length ? words[count] : String(count)} times`;
}

/**
 * The sentence for pressing a key, `count` times in a row. `ControlOrMeta`
 * is Ctrl on Windows and Linux and Cmd on a Mac, so a reader is given both.
 */
export function pressSentence(key: string, count = 1): string {
  const again = count > 1 ? ` ${times(count)}` : "";
  const parts = key.split("+");
  const last = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  if (mods.length === 1 && mods[0] === "ControlOrMeta") {
    const cap = keyName(last);
    const both = `Ctrl+${cap}, or Cmd+${cap} on a Mac`;
    const intent = SHORTCUTS[last.toLowerCase()];
    if (intent && count === 1) return `${intent} (${both}).`;
    return `Press ${bold(`Ctrl+${cap}`)}${again} (${bold(`Cmd+${cap}`)} on a Mac).`;
  }
  return `Press ${bold(keyName(key))}${again}.`;
}

/** What a reader does to a control of this role, given its name in bold. */
function clickOn(role: string | undefined, name: string): string {
  switch (role) {
    case "link":
      return `Click the ${name} link.`;
    case "checkbox":
    case "radio":
    case "switch":
    case "menuitemcheckbox":
    case "menuitemradio":
      return `Select ${name}.`;
    case "tab":
      return `Open the ${name} tab.`;
    case "option":
    case "menuitem":
    case "treeitem":
      return `Choose ${name}.`;
    default:
      return `Click ${name}.`;
  }
}

/**
 * The name a guide prints for a control: the words on it as the screen shows
 * them, or, for a control that shows none, the name a screen reader hears.
 */
export function shownName(said: StepControl): string | undefined {
  return said.label ?? said.name;
}

/**
 * The sentence for one step. `said` is the step's entry in `controls.json`:
 * the control's role and names when it had them, and what the call was
 * given. `count` is how many times a key was pressed in a row.
 */
export function sentenceFor(
  call: string,
  said: StepControl = {},
  count = 1,
): string {
  const shown = shownName(said);
  const name = shown ? bold(shown) : undefined;
  switch (call) {
    case "click":
      return name
        ? clickOn(said.role, name)
        : "Click the control in the picture.";
    case "typeInto":
    case "type": {
      // What was typed into a field for a secret is never printed: the
      // reader types their own.
      if (said.secret) {
        return name ? `Type your ${name}.` : "Type the secret into the field.";
      }
      const text = quoted(said.text ?? "");
      if (name) return `Type ${text} into ${name}.`;
      return call === "typeInto"
        ? `Type ${text} into the field in the picture.`
        : `Type ${text}.`;
    }
    case "press":
      return pressSentence(said.key ?? "Enter", count);
    case "drag":
      return name ? `Drag ${name}.` : "Drag the control in the picture.";
    case "lasso":
      return name
        ? `Draw a loop around the points you want in ${name}.`
        : "Draw a loop around the points you want in the picture.";
    case "fileWindow": {
      const files = (said.files ?? []).map(bold);
      if (files.length === 0) return "Open the files you want to add.";
      const list =
        files.length === 1
          ? files[0]
          : `${files.slice(0, -1).join(", ")} and ${files.at(-1)}`;
      return `Open your files and find ${list}.`;
    }
    case "open":
      return `Go to ${bold(said.path ?? "/")}.`;
    default:
      return name ? `Use ${name}.` : "Use the control in the picture.";
  }
}
