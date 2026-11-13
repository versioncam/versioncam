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
 * The control's role and name, or null when it has none or the read did not
 * finish. Never throws: a guide without a name says "the control in the
 * picture", and a clip must never fail because a sidecar could not be written.
 */
export async function readControl(
  locator: Locator,
): Promise<{ role: string; name?: string } | null> {
  try {
    return controlOf(await locator.ariaSnapshot({ timeout: READ_MS }));
  } catch {
    return null;
  }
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
 * Whether the keystrokes about to be typed go into a password field.
 *
 * Asked of where focus really is when typing starts, not of the locator the
 * script named: that is where the characters land, it covers a bare `type()`
 * that has no locator, and it follows focus into shadow roots and frames of
 * the same origin. Focus inside a frame this page cannot see into (a payment
 * provider's card field, typically) counts as a password: what is typed
 * there is not ours to write down. Read-only, in the page's own world, and it
 * waits for nothing.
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
      return (
        el?.tagName === "INPUT" && (el as HTMLInputElement).type === "password"
      );
    });
  } catch {
    // Could not tell, so the text is not written.
    return true;
  }
}
