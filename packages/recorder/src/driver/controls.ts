import type { Locator, Page } from "playwright";
import type { StepControl } from "./reports.js";

/**
 * Reading what a step's control is called, without touching the page.
 *
 * The recorder's worst bugs were its own instruments disturbing what they
 * measured: a screenshot option that moved a caret, a clock left on real
 * time. So the read here is the one Playwright itself uses for
 * `toMatchAriaSnapshot`, which walks the accessibility tree in its own
 * isolated world and writes nothing: no attribute, no focus, no scroll, no
 * clock. Its "ai" mode would leave a reference on every element it passes,
 * which is why the default mode is the one asked for.
 */

/**
 * How long the read may take before the step goes on without a name. The
 * control was measured a moment earlier, so it is there; a page between two
 * documents would hold the read, and a name is never worth failing a clip.
 */
const READ_MS = 2_000;

/** Lines of the snapshot that are nodes at the top, as opposed to children. */
const TOP_LEVEL = /^- /;

/**
 * The role and name in an aria snapshot of one element, or null when the
 * snapshot does not describe a single control.
 *
 * The snapshot is YAML, one node per line: `- button "Create shipment"`,
 * `- textbox "Recipient": what it holds`, `- checkbox "Agree" [checked]`.
 * Playwright writes the name with `JSON.stringify`, and quotes the whole key
 * in single quotes when YAML would otherwise misread it (a colon in the name),
 * so both are undone here rather than parsed as YAML: the first line is all
 * that is needed, and a YAML parser would be a new dependency.
 *
 * A wrapper with no role of its own around one control (a `div` around the
 * button) comes back as that control, which is what a person would say they
 * clicked. A wrapper around several things, or bare text with no role, is
 * not one control and has no name a guide could honestly print.
 */
export function controlOf(
  snapshot: string,
): { role: string; name?: string } | null {
  const top = snapshot.split("\n").filter((line) => TOP_LEVEL.test(line));
  if (top.length !== 1) return null;
  let key = top[0].slice(2);
  if (key.startsWith("'")) key = unquoteSingle(key);
  const role = /^[a-z]+/.exec(key)?.[0];
  // `text` is how the snapshot shows a text node, not a role.
  if (!role || role === "text") return null;
  const rest = key.slice(role.length);
  const name = rest.startsWith(' "')
    ? jsonString(rest.slice(1))
    : rest.startsWith(" /")
      ? slashName(rest.slice(1))
      : undefined;
  return name ? { role, name } : { role };
}

/** A YAML single-quoted key: everything up to the closing quote, `''` being one quote. */
function unquoteSingle(text: string): string {
  let out = "";
  for (let i = 1; i < text.length; i += 1) {
    if (text[i] === "'") {
      if (text[i + 1] !== "'") break;
      i += 1;
    }
    out += text[i];
  }
  return out;
}

/** The JSON string at the start of `text`, decoded. */
function jsonString(text: string): string | undefined {
  for (let i = 1; i < text.length; i += 1) {
    if (text[i] === "\\") {
      i += 1;
      continue;
    }
    if (text[i] === '"') {
      try {
        return JSON.parse(text.slice(0, i + 1)) as string;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * A name that starts and ends with a slash is written as it is, so it is not
 * mistaken for a quoted one ("/settings/" is a path on a breadcrumb, not a
 * regular expression). It runs to the last slash before any `[state]`.
 */
function slashName(text: string): string | undefined {
  const end = text.search(/\/(?=(?: \[|:|$))/);
  return end > 0 ? text.slice(0, end + 1) : undefined;
}

/**
 * The words a reader sees on a control, read in the page: a button's or a
 * tab's own text, a field's visible `<label>` (or the element its
 * `aria-labelledby` points at), or a field's placeholder while it is empty.
 * Null when the control shows no words, as an icon button does.
 *
 * Text a reader cannot see does not count: a span cut to one pixel for
 * screen readers is the accessible name's business, not the screen's. Text
 * longer than a label (an editor's whole document, a card's paragraph) is
 * content, not a name. Only the first line counts, so a tab with a badge is
 * its word and not its count.
 *
 * Runs in the page and only reads: text, boxes and computed styles, all of
 * which `boxOf` had the browser lay out a moment before.
 */
const VISIBLE_LABEL = (el: Element): string | null => {
  const LONGEST = 80;
  const seen = (node: Element | null): boolean => {
    if (!node) return false;
    const box = node.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) return false;
    return node.checkVisibility({
      checkOpacity: true,
      checkVisibilityCSS: true,
    });
  };
  // The first line of what an element shows, if any of it can be seen.
  const shows = (node: Element | null): string | null => {
    if (!node || !seen(node)) return null;
    let visible = false;
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      const parent = text.parentElement;
      if (!parent || !(text.nodeValue ?? "").trim()) continue;
      // A field's own value and a select's options are not its label.
      if (parent.closest("input, textarea, select, option")) continue;
      if (seen(parent)) {
        visible = true;
        break;
      }
    }
    if (!visible) return null;
    const lines = ((node as HTMLElement).innerText ?? "")
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const first = lines[0];
    // A name has a letter or a digit in it: "{" is the first line of a
    // document, not what anyone calls the editor.
    if (!first || first.length > LONGEST || !/[\p{L}\p{N}]/u.test(first)) {
      return null;
    }
    // Several lines on something that is not a control (a div, an editor) are
    // its content. A button or a tab with a second line (a count, a hint)
    // keeps its first.
    const control =
      ["BUTTON", "A", "SUMMARY", "LABEL", "OPTION"].includes(node.tagName) ||
      /^(button|link|tab|menuitem|menuitemcheckbox|menuitemradio|option|treeitem|switch|checkbox|radio)$/.test(
        node.getAttribute("role") ?? "",
      );
    if (lines.length > 1 && !control) return null;
    // Capitals a stylesheet put there (text-transform) are how the words
    // look, not how they are written: a sentence says "Templates", as the
    // page's own text does, rather than shouting "TEMPLATES".
    const written = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (
      first === first.toUpperCase() &&
      written.toUpperCase().startsWith(first) &&
      written.slice(0, first.length) !== first
    ) {
      return written.slice(0, first.length);
    }
    return first;
  };
  // The text of a `<label>` without the control inside it.
  const labelText = (label: HTMLLabelElement): string | null => {
    if (!seen(label)) return null;
    let words = "";
    const walk = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      const parent = text.parentElement;
      if (!parent || parent.closest("input, textarea, select, option"))
        continue;
      if (seen(parent)) words += ` ${text.nodeValue ?? ""}`;
    }
    words = words.replace(/\s+/g, " ").trim();
    return words && words.length <= LONGEST ? words : null;
  };

  const tag = el.tagName;
  const role = el.getAttribute("role") ?? "";
  const type = (el as HTMLInputElement).type ?? "";
  const field =
    (tag === "INPUT" &&
      !["button", "submit", "reset", "image", "checkbox", "radio"].includes(
        type,
      )) ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (el as HTMLElement).isContentEditable ||
    [
      "textbox",
      "combobox",
      "searchbox",
      "spinbutton",
      "listbox",
      "slider",
    ].includes(role);
  const toggle =
    (tag === "INPUT" && (type === "checkbox" || type === "radio")) ||
    ["checkbox", "radio", "switch"].includes(role);
  if (!field && !toggle) return shows(el);

  for (const label of Array.from((el as HTMLInputElement).labels ?? [])) {
    const words = labelText(label);
    if (words) return words;
  }
  const ids = (el.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const named = ids
    .map((id) => shows(document.getElementById(id)))
    .filter(Boolean)
    .join(" ");
  if (named) return named;
  if (toggle) return shows(el);
  // A placeholder is on screen only while the field is empty.
  const placeholder = (el.getAttribute("placeholder") ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const empty =
    !(el as HTMLInputElement).value && !(el.textContent ?? "").trim();
  return placeholder && empty && placeholder.length <= LONGEST
    ? placeholder
    : null;
};

/**
 * Roles whose element holds other things rather than being one control. A
 * list item is not among them: a row's first line is the row's own words.
 */
const CONTAINERS: ReadonlySet<string> = new Set([
  "list",
  "table",
  "grid",
  "tree",
  "treegrid",
  "group",
  "region",
  "main",
  "navigation",
  "form",
  "article",
  "dialog",
  "alertdialog",
  "document",
  "application",
  "status",
  "log",
  "feed",
  "figure",
  "toolbar",
  "tablist",
  "menu",
  "menubar",
]);

/**
 * The control's role, its accessible name, and the words a reader sees on
 * it, or null when none of them could be read. Never throws: a guide
 * without a name says "the control in the picture", and a clip must never
 * fail because a sidecar could not be written.
 *
 * Both names are kept. A guide prints what the screen says, which is what a
 * reader looks for; the accessible name is the fallback for a control that
 * shows no words, and is what a clip that finds controls by role sees, so
 * a guide's diff can say which of the two changed.
 */
export async function readControl(
  locator: Locator,
): Promise<{ role?: string; name?: string; label?: string } | null> {
  let control: { role?: string; name?: string; label?: string } | null = null;
  try {
    control = controlOf(await locator.ariaSnapshot({ timeout: READ_MS }));
  } catch {
    // Read what can be read: the words may still be there.
  }
  // A container's first line is one of its children's words, not its name:
  // a list would be called by its first row. Its accessible name, if it has
  // one, is all a guide can say.
  if (control?.role && CONTAINERS.has(control.role)) return control;
  try {
    const label = await locator.evaluate(VISIBLE_LABEL, undefined, {
      timeout: READ_MS,
    });
    if (label) control = { ...control, label };
  } catch {
    // Without the words, the accessible name stands in.
  }
  return control;
}

/**
 * What a call's own arguments say about the step, kept as the script makes
 * the call. Only what a reader of a guide would be told: the text, the key,
 * the path, the files. Never the locator, which is the author's business.
 */
export function argumentsSaid(
  call: string,
  args: readonly unknown[],
): StepControl | null {
  const [first, second] = args;
  switch (call) {
    case "typeInto":
      return typeof second === "string" ? { text: second } : null;
    case "type":
      return typeof first === "string" ? { text: first } : null;
    case "press":
      return typeof first === "string" ? { key: first } : null;
    case "open":
      return typeof first === "string" ? { path: first } : null;
    case "offCamera": {
      // The author's words for what a reader does while the recording looks
      // away: a paste, a sign-in done by a hook. Kept as written.
      const words = (second as { guide?: unknown } | undefined)?.guide;
      return typeof words === "string" && words.trim() !== ""
        ? { guide: words.trim() }
        : null;
    }
    case "fileWindow": {
      if (!Array.isArray(first)) return null;
      const files = first
        .map((file) => (file as { name?: unknown } | null)?.name)
        .filter((name): name is string => typeof name === "string");
      return files.length > 0 ? { files } : null;
    }
    default:
      return null;
  }
}

/**
 * Whether the keystrokes about to be typed are a secret: a password, a
 * one-time code, a key or a token.
 *
 * Asked of where focus really is when typing starts, not of the locator the
 * script named: that is where the characters land, it covers a bare `type()`
 * that has no locator, and it follows focus into shadow roots and frames of
 * the same origin. Focus inside a frame this page cannot see into (a payment
 * provider's card field, typically) counts as a secret: what is typed there
 * is not ours to write down.
 *
 * A field is a secret when it is a password field, when its `autocomplete`
 * says it holds a password or a one-time code, or when its name, id or label
 * has one of the words a secret's field is called by. "Key", "code" and
 * "pin" count as whole words only, so "Shipping" and "Keyboard" are not
 * secrets, while "Zip code" is. That errs on the side of leaving text out,
 * which costs a guide one quoted word; the other way would cost a secret.
 *
 * Read-only, in the page's own world, and it waits for nothing.
 */
export async function typingIsSecret(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      let el: Element | null = document.activeElement;
      for (let depth = 0; el && depth < 16; depth += 1) {
        const shadow = (el as HTMLElement).shadowRoot?.activeElement;
        if (shadow) {
          el = shadow;
          continue;
        }
        if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
          const inner = (el as HTMLIFrameElement).contentDocument;
          if (!inner) return true;
          el = inner.activeElement;
          continue;
        }
        break;
      }
      if (!el) return false;
      if (
        el.tagName === "INPUT" &&
        (el as HTMLInputElement).type === "password"
      ) {
        return true;
      }
      const autocomplete = (
        el.getAttribute("autocomplete") ?? ""
      ).toLowerCase();
      if (
        /\b(current-password|new-password|one-time-code)\b/.test(autocomplete)
      ) {
        return true;
      }
      const labels = Array.from((el as HTMLInputElement).labels ?? []).map(
        (label) => label.textContent ?? "",
      );
      const labelledBy = (el.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((id) => (id && document.getElementById(id)?.textContent) || "");
      const words = [
        el.getAttribute("name"),
        el.id,
        el.getAttribute("aria-label"),
        ...labels,
        ...labelledBy,
      ]
        .join(" ")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
      return words.some(
        (word) =>
          /password|passwd|passcode|secret|token|apikey/.test(word) ||
          ["key", "code", "pin", "otp"].includes(word),
      );
    });
  } catch {
    // Could not tell, so the text is not written.
    return true;
  }
}

/**
 * A locator as a failure message prints it: the selector, and the author's
 * description after it when the clip gave one with `.describe()`.
 *
 * Playwright's own `toString()` prints a described locator as its
 * description alone ("the left editor"), which is what a guide wants and
 * the wrong thing for a failure: the person fixing the clip needs the
 * selector that matched nothing. The selector is Playwright's private
 * `_selector`, with the description taken off its end; the recorder pins
 * Playwright's version, and where that field is missing the description
 * still says which control it was.
 */
export function locatorText(locator: Locator): string {
  const described = locator.description();
  if (!described) return locator.toString();
  const raw = (locator as unknown as { _selector?: unknown })._selector;
  const bare =
    typeof raw === "string"
      ? raw.replace(/ >> internal:describe=(?:"(?:[^"\\]|\\.)*")$/, "")
      : null;
  if (!bare || bare === raw) return `"${described}"`;
  return `${locator.page().locator(bare).toString()}, described as "${described}"`;
}
