import { outline } from "./model.js";
import type { Guide, GuideBeat, GuideStep } from "./model.js";
import { keyName } from "./sentences.js";

/**
 * The author's preview of a guide, `preview.html`: the film, the steps
 * beside it, and Try it, a click-through in which the film stops at each
 * control and waits for the viewer to press it.
 *
 * It is for whoever wrote the clip, to check the words and the pictures
 * before using them. Readers get one of the guide's two pieces instead: the
 * player (`player.ts`), which plays the clip or steps through it, or the
 * steps as text (`guide.md` and its pictures). The page says so at its top.
 *
 * One file with its script and styles inside, no framework and no request to
 * any other host. The film and the pictures sit beside it and the page names
 * them.
 *
 * Every sentence a viewer reads here follows the repository's voice rules,
 * and none of it is generated: the step sentences come from the table in
 * `sentences.ts`, the rest is below.
 */

export type PageSources = {
  /** Where the page finds the film: `film.mp4`, or a data address. */
  film: string;
  /**
   * The same film as WebM, for a browser without H.264: Chromium as built
   * from its open source, which is what Playwright drives, plays no mp4.
   */
  webm?: string;
  /** Where the page finds a picture the guide names (`steps/01.png`). */
  picture: (path: string) => string;
  /**
   * A picture's size in pixels, read from its file, so the page keeps its
   * place before the picture loads and does not grow under a reader who is
   * already scrolling.
   */
  size?: (path: string) => { width: number; height: number } | undefined;
};

/**
 * Keys a viewer can press to go on in Try it, when the step presses that key
 * and nothing with it: the ones a browser lets a page have. A letter would
 * reach the page as typing, and a shortcut with Ctrl or Cmd belongs to the
 * browser.
 */
const KEYS_TO_GO_ON: ReadonlySet<string> = new Set([
  "Escape",
  "Enter",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

/** Text for HTML, with nothing that could open a tag or an attribute. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * A sentence's Markdown, as HTML: `**name**` in bold, with the backslash
 * escapes `bold()` writes undone. Nothing else in a sentence is Markdown.
 * A key press's sentence bolds the key, which the page draws as a key cap
 * instead (`tag` "kbd"): it is something to press, not words to find.
 */
export function sentenceHtml(
  markdown: string,
  tag: "strong" | "kbd" = "strong",
): string {
  let html = "";
  let strong = false;
  for (let i = 0; i < markdown.length; i += 1) {
    const c = markdown[i];
    if (c === "\\" && i + 1 < markdown.length) {
      html += escapeHtml(markdown[i + 1]);
      i += 1;
    } else if (c === "*" && markdown[i + 1] === "*") {
      html += strong ? `</${tag}>` : `<${tag}>`;
      strong = !strong;
      i += 1;
    } else {
      html += escapeHtml(c);
    }
  }
  return strong ? `${html}</${tag}>` : html;
}

/** JSON inside a script element, with nothing that could close it. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/**
 * The `width` and `height` of a picture, so the browser holds its place at
 * the right shape before it loads (the stylesheet scales it with `height:
 * auto`). Nothing when the size is not known.
 */
function sizeAttributes(sources: PageSources, path: string): string {
  const size = sources.size?.(path);
  return size ? ` width="${size.width}" height="${size.height}"` : "";
}

/**
 * The steps whose own key goes on in a click-through, by step number, with
 * the key as its cap shows it. The preview and the player both read it.
 */
export function keysToGoOn(
  guide: Guide,
): Record<number, { key: string; cap: string }> {
  return Object.fromEntries(
    guide.steps
      .filter((s) => s.call === "press" && KEYS_TO_GO_ON.has(s.key ?? ""))
      .map((s) => [
        s.n,
        { key: s.key as string, cap: keyName(s.key as string) },
      ]),
  );
}

export function previewPage(guide: Guide, sources: PageSources): string {
  const stepItem = (step: GuideStep) => `
      <li class="step" data-n="${step.n}">
        <button class="step-head" type="button">
          <span class="num" aria-hidden="true">${String(step.n).padStart(2, "0")}</span>
          <span class="sentence">${sentenceHtml(step.sentence, step.call === "press" ? "kbd" : "strong")}</span>
        </button>
        ${step.note ? `<p class="note">${escapeHtml(step.note)}</p>` : ""}
        ${
          step.crop
            ? `<img class="crop" src="${escapeHtml(sources.picture(step.crop))}"${sizeAttributes(sources, step.crop)} alt="Step ${step.n}: ${escapeHtml(step.control?.label ?? step.control?.described ?? step.control?.name ?? "the control")}" loading="lazy">`
            : ""
        }
      </li>`;
  const beatItem = (beat: GuideBeat) => `
      <li class="beat">
        <figure>
          <img src="${escapeHtml(sources.picture(beat.image))}"${sizeAttributes(sources, beat.image)} alt="${escapeHtml(beat.caption)}" loading="lazy">
          <figcaption>${escapeHtml(beat.caption)}</figcaption>
        </figure>
      </li>`;
  const items = outline(guide)
    .map((item) =>
      item.kind === "step" ? stepItem(item.step) : beatItem(item.beat),
    )
    .join("");
  // The film's own size, so the page holds its place before it loads.
  const size = guide.film
    ? ` width="${guide.film.width}" height="${guide.film.height}"`
    : "";
  const start = guide.start
    ? `<p class="start">Open the app at <code>${escapeHtml(guide.start.path)}</code>.</p>`
    : "";
  const count = `${guide.steps.length} ${guide.steps.length === 1 ? "step" : "steps"}`;
  // Every step is a stop in Try it, so a segment for each.
  const segments = guide.steps.map(() => "<span></span>").join("");
  // The steps whose own key goes on, with the key as its cap shows it.
  const keys = keysToGoOn(guide);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(guide.title)}</title>
<style>
/* A guide is read inside someone else's docs, often in a frame, so every
   size below follows the width the guide is given (container queries), not
   the window's. Square corners, hairlines and two voices: a sans for the
   sentences a person reads, a mono for what a machine prints. */
:root {
  color-scheme: light dark;
  --bg: #ffffff;
  --fg: #0b0c0e;
  --soft: #3b3f46;
  --dim: #6b7079;
  --line: #e2e4e8;
  --panel: #f6f7f8;
  --raise: #eceef1;
  --number: #8a5a00;
  --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #000000;
    --fg: #ffffff;
    --soft: #c9ccd1;
    --dim: #8a8f98;
    --line: #2a2e35;
    --panel: #0b0c0e;
    --raise: #16181c;
    --number: #ffb000;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.55 var(--sans); }
button { font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
code { font: 13px var(--mono); background: var(--raise); padding: 1px 5px; }

.guide { container-type: inline-size; max-width: 1360px; margin: 0 auto; }
.wrap { padding: 28px 28px 56px; }
.label {
  font: 11px/1.4 var(--mono); letter-spacing: 0.08em; text-transform: uppercase; color: var(--dim);
  margin: 0;
}
h1 {
  font: 400 30px/1.15 var(--mono); letter-spacing: -0.01em; margin: 8px 0 26px;
  text-wrap: balance; overflow-wrap: anywhere;
}

.preview-note { margin: -12px 0 24px; max-width: 72ch; color: var(--soft); font-size: 14px; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 26px; }
.stage-col { min-width: 0; }

/* Watch and Try it: a hairline-framed pair, the chosen one inverted. */
.modes { display: inline-flex; border: 1px solid var(--line); margin-bottom: 14px; }
.modes button {
  border: 0; background: none; cursor: pointer; padding: 8px 14px; min-height: 36px;
  font: 11px/1.4 var(--mono); letter-spacing: 0.08em; text-transform: uppercase; color: var(--dim);
}
.modes button + button { border-left: 1px solid var(--line); }
.modes button:hover:not([aria-pressed="true"]):not(:disabled) { background: var(--raise); color: var(--fg); }
.modes button[aria-pressed="true"] { background: var(--fg); color: var(--bg); }
.modes button:disabled { opacity: 0.45; cursor: default; }

/* The film in a viewfinder: corner brackets in the page's ink, outside the
   picture, so they read on any app's colours. */
.viewfinder {
  position: relative; padding: 9px; width: fit-content; max-width: 100%; margin: 0 auto;
  --b: var(--fg);
  background:
    linear-gradient(var(--b), var(--b)) top left / 14px 2px no-repeat,
    linear-gradient(var(--b), var(--b)) top left / 2px 14px no-repeat,
    linear-gradient(var(--b), var(--b)) top right / 14px 2px no-repeat,
    linear-gradient(var(--b), var(--b)) top right / 2px 14px no-repeat,
    linear-gradient(var(--b), var(--b)) bottom left / 14px 2px no-repeat,
    linear-gradient(var(--b), var(--b)) bottom left / 2px 14px no-repeat,
    linear-gradient(var(--b), var(--b)) bottom right / 14px 2px no-repeat,
    linear-gradient(var(--b), var(--b)) bottom right / 2px 14px no-repeat;
}
/* The stage is as big as the film and no bigger, so a mark placed in
   fractions of the stage lands on the film. A tall film (a phone clip) is
   kept within the frame's height, and the stage shrinks with it. */
.stage { position: relative; background: #000; line-height: 0; overflow: hidden; }
.stage video {
  display: block; width: auto; height: auto; max-width: 100%;
  max-height: calc(100vh - 200px); min-height: 160px;
}
.catch { position: absolute; inset: 0; display: none; cursor: pointer; background: transparent; border: 0; padding: 0; }

/* The mark: four corners around the control, white with a dark edge so it
   reads on a light app and a dark one, breathing gently. The rest of the
   film dims a little, so the eye goes to it without being shouted at. */
.mark {
  position: absolute; display: none; padding: 0; background: transparent; border: 0; cursor: pointer;
  box-shadow: 0 0 0 100vmax rgba(0, 0, 0, 0.22);
  animation: arrive 0.35s ease-out;
}
.mark i {
  position: absolute; width: 14px; height: 14px; border: 3px solid #fff;
  filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.9)) drop-shadow(0 0 2px rgba(0, 0, 0, 0.5));
  animation: breathe 1.6s ease-in-out infinite;
}
.mark i:nth-child(1) { top: -5px; left: -5px; border-right: 0; border-bottom: 0; --x: -3px; --y: -3px; }
.mark i:nth-child(2) { top: -5px; right: -5px; border-left: 0; border-bottom: 0; --x: 3px; --y: -3px; }
.mark i:nth-child(3) { bottom: -5px; left: -5px; border-right: 0; border-top: 0; --x: -3px; --y: 3px; }
.mark i:nth-child(4) { bottom: -5px; right: -5px; border-left: 0; border-top: 0; --x: 3px; --y: 3px; }
.mark:focus-visible { outline: 2px solid #fff; outline-offset: 8px; }
@keyframes breathe { 50% { transform: translate(var(--x), var(--y)); } }
@keyframes arrive { from { opacity: 0; } }

/* The end: a plate over the last frame, and the two ways on. */
.end {
  position: absolute; inset: 0; display: none; align-items: center; justify-content: center;
  flex-wrap: wrap; gap: 10px; padding: 16px; background: rgba(0, 0, 0, 0.72); line-height: 1.4;
}
.btn {
  min-height: 36px; padding: 10px 14px; cursor: pointer;
  font: 11px/1.4 var(--mono); letter-spacing: 0.08em; text-transform: uppercase;
}
.btn.solid { background: #fff; color: #000; border: 1px solid #fff; }
.btn.solid:hover { background: #c9ccd1; }
.btn.quiet { background: transparent; color: #fff; border: 1px solid rgba(255, 255, 255, 0.55); }
.btn.quiet:hover { border-color: #fff; }

/* Try it's line: one segment per stop, filled as the viewer goes. */
.segments { display: none; gap: 4px; margin: 12px 0 0; }
.segments span { flex: 1; height: 2px; background: var(--line); transition: background 0.3s; }
.segments span.done { background: var(--fg); }
.segments span.here { background: var(--dim); }

/* What to do now, and Next beside it: always in the same place, so a
   viewer who cannot use the mark always has a way on. */
.prompt {
  display: none; grid-template-columns: minmax(0, 1fr) auto; gap: 12px 16px; align-items: center;
  margin-top: 12px; padding: 14px 16px; background: var(--panel); border: 1px solid var(--line);
}
.told { min-width: 0; }
.prompt .say { margin: 6px 0 0; font-size: 18px; line-height: 1.4; transition: opacity 0.25s; overflow-wrap: anywhere; }
.prompt .say.fading { opacity: 0; }
.prompt.played .say { opacity: 0.5; }
.prompt .say-note { margin: 4px 0 0; font-size: 14px; color: var(--soft); }
.prompt .hint { margin: 6px 0 0; font-size: 13px; color: var(--dim); }
.next {
  min-height: 40px; min-width: 76px; padding: 10px 16px; cursor: pointer;
  font: 11px/1.4 var(--mono); letter-spacing: 0.08em; text-transform: uppercase;
  background: var(--fg); color: var(--bg); border: 1px solid var(--fg);
}
.next:hover:not(:disabled) { background: var(--soft); border-color: var(--soft); }
.next:disabled { background: transparent; color: var(--dim); border-color: var(--line); cursor: default; }
.trying .segments { display: flex; }
.trying .prompt { display: grid; }

/* A key, drawn as the cap a reader looks for on the keyboard. */
kbd {
  font: 0.82em/1 var(--mono); padding: 2px 6px 3px; white-space: nowrap;
  border: 1px solid var(--line); border-bottom-width: 2px; background: var(--bg);
}

.readout { margin: 14px 0 0; font: 11px/1.5 var(--mono); letter-spacing: 0.04em; color: var(--dim); }
.readout b { font-weight: 400; color: var(--number); }

/* The steps: hairline rows, the number in a square, the picture below. */
.steps-col h2 { margin: 0 0 12px; }
.start { margin: 0 0 14px; color: var(--soft); }
ol { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
ol > li { border-bottom: 1px solid var(--line); padding: 16px 0 18px; }
.step-head {
  all: unset; box-sizing: border-box; display: grid; grid-template-columns: 28px minmax(0, 1fr);
  gap: 12px; align-items: baseline; width: 100%; cursor: pointer;
}
.step-head:focus-visible { outline: 2px solid var(--fg); outline-offset: 4px; }
.num {
  display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 22px;
  border: 1px solid var(--line); font: 11px/1 var(--mono); letter-spacing: 0.04em; color: var(--dim);
  transition: background 0.2s, color 0.2s;
}
.sentence { font-size: 16px; line-height: 1.45; overflow-wrap: anywhere; }
.sentence strong { font-weight: 600; }
.step.current .num { background: var(--fg); border-color: var(--fg); color: var(--bg); }
.note { margin: 6px 0 0 40px; color: var(--dim); font-size: 14px; }
.crop, .beat img {
  display: block; width: 100%; height: auto; margin-top: 12px; border: 1px solid var(--line); background: var(--panel);
}
.crop { margin-left: 40px; width: calc(100% - 40px); }
.beat figure { margin: 0; }
.beat img { margin-top: 0; }
.beat figcaption { margin-top: 8px; font-size: 14px; color: var(--soft); }

/* Room for the film beside the steps. */
@container (min-width: 880px) {
  .layout { grid-template-columns: minmax(0, 1fr) minmax(300px, 380px); gap: 40px; align-items: start; }
  .stage-col { position: sticky; top: 16px; }
  h1 { font-size: 33px; }
}
@container (min-width: 1200px) {
  .layout { grid-template-columns: minmax(0, 1fr) 420px; }
}
/* A narrow frame: in Try it the film and the instruction stay at the top
   while the steps scroll under them. */
@container (max-width: 879px) {
  .trying .stage-col {
    position: sticky; top: 0; z-index: 2; background: var(--bg);
    padding: 10px 0 12px; border-bottom: 1px solid var(--line);
  }
  .trying .stage-col .readout { display: none; }
  .trying .stage-col .modes { margin-bottom: 10px; }
  .stage video { max-height: 52vh; }
}
@container (max-width: 520px) {
  .wrap { padding: 18px 16px 40px; }
  h1 { font-size: 22px; margin-bottom: 18px; }
  .crop { margin-left: 0; width: 100%; }
  .note { margin-left: 0; }
  .prompt .say { font-size: 16px; }
  .prompt { grid-template-columns: minmax(0, 1fr); }
  .next { justify-self: start; }
}
@media (prefers-reduced-motion: reduce) {
  .mark, .mark i { animation: none; }
  .prompt .say, .segments span, .num { transition: none; }
}
</style>
</head>
<body>
<main class="guide">
 <div class="wrap">
  <p class="label">Guide · ${count}</p>
  <h1>${escapeHtml(guide.title)}</h1>
  <p class="preview-note">This page is your preview, to check the words and pictures. Readers get one of two pieces: <code>player.html</code>, which plays the clip or steps through it, or <code>guide.md</code> with the pictures in <code>steps/</code>, for an article or a README.</p>
  <div class="layout" id="layout">
    <section class="stage-col" aria-label="Film">
      <div class="modes" role="group" aria-label="Mode">
        <button type="button" id="watch" aria-pressed="true">Watch</button>
        <button type="button" id="try" aria-pressed="false"${guide.steps.length === 0 ? " disabled" : ""}>Try it</button>
      </div>
      <div class="viewfinder">
        <div class="stage" id="stage">
          <video id="film"${size} controls muted playsinline preload="auto">
            <source src="${escapeHtml(sources.film)}" type="video/mp4">
            ${sources.webm ? `<source src="${escapeHtml(sources.webm)}" type="video/webm">` : ""}
          </video>
          <button class="catch" id="catch" type="button" aria-label="Go on" tabindex="-1"></button>
          <button class="mark" id="mark" type="button" aria-label="Press this"><i></i><i></i><i></i><i></i></button>
          <div class="end" id="end">
            <button type="button" class="btn solid" id="again-try">Try it again</button>
            <button type="button" class="btn quiet" id="again-watch">Watch again</button>
          </div>
        </div>
      </div>
      <div class="segments" id="segments" aria-hidden="true">${segments}</div>
      <div class="prompt" id="prompt">
        <div class="told" aria-live="polite">
          <p class="label" id="progress"></p>
          <p class="say" id="say"></p>
          <p class="say-note" id="say-note" hidden></p>
          <p class="hint" id="hint" hidden></p>
        </div>
        <button type="button" class="next" id="next" aria-keyshortcuts="ArrowRight">Next</button>
      </div>
      <p class="readout">Recorded from commit <b>${escapeHtml(guide.appCommit.slice(0, 7))}</b> by versioncam <b>${escapeHtml(guide.recorder)}</b>, ${Math.round(guide.duration)} seconds.</p>
    </section>
    <section class="steps-col" aria-labelledby="steps-title">
      <h2 class="label" id="steps-title">Steps</h2>
      ${start}
      <ol id="steps">${items}
      </ol>
    </section>
  </div>
 </div>
</main>
<script type="application/json" id="guide">${scriptJson(guide)}</script>
<script type="application/json" id="keys">${scriptJson(keys)}</script>
<script>
(() => {
  const guide = JSON.parse(document.getElementById("guide").textContent);
  const keys = JSON.parse(document.getElementById("keys").textContent);
  const $ = (id) => document.getElementById(id);
  const film = $("film");
  const layout = $("layout");
  const mark = $("mark");
  const catcher = $("catch");
  const end = $("end");
  const say = $("say");
  const sayNote = $("say-note");
  const progress = $("progress");
  const prompt = $("prompt");
  const stageCol = document.querySelector(".stage-col");
  const hint = $("hint");
  const nextButton = $("next");
  const watchButton = $("watch");
  const tryButton = $("try");
  const items = [...document.querySelectorAll(".step")];
  const segments = [...$("segments").children];
  const sentences = new Map(items.map((li) => [Number(li.dataset.n), li.querySelector(".sentence").innerHTML]));
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  // A phone or a tablet: no keyboard to mention, and the mark is tapped.
  const touch = matchMedia("(pointer: coarse)");

  // The film's own frame rate, for stopping on the frame before a step acts.
  const FPS = guide.fps;
  // Every step is a stop: the ones that press the pointer show the mark,
  // the others (a key, typing, work the film cannot show) say what to do.
  const stops = guide.steps;
  let mode = "watch";
  let next = 0; // the index in stops of the stop the film is playing towards
  let waiting = null; // the stop the film is paused at
  let resumeWhenSeen = false;

  // The film's play() promise is rejected when a pause comes before the play
  // has started, which a quick second press does while the film is still
  // seeking to a stop. That is the pause winning, as it should; anything
  // else a browser refuses still shows.
  function play() {
    const started = film.play();
    if (started) {
      started.catch((error) => {
        if (!error || error.name !== "AbortError") throw error;
      });
    }
  }

  function current(t) {
    let n = 0;
    for (const step of guide.steps) if (step.t <= t + 0.001) n = step.n;
    return n;
  }
  function markStep(n) {
    for (const li of items) li.classList.toggle("current", Number(li.dataset.n) === n);
  }
  function stopAt(step) {
    // A frame before the step acts: before the pointer goes down, for a step
    // that presses it; before the step begins, for any other.
    const at = step.press !== undefined ? step.press : step.t;
    return Math.max(0, Math.floor(at * FPS + 1e-6) / FPS - 1 / FPS);
  }
  function showSegments() {
    segments.forEach((span, i) => {
      span.classList.toggle("done", i < next);
      span.classList.toggle("here", i === next && waiting !== null);
    });
  }
  // A new instruction fades in rather than jumping, unless motion is unwelcome.
  function tell(html, note) {
    const show = () => {
      say.innerHTML = html;
      sayNote.textContent = note || "";
      sayNote.hidden = !note;
    };
    if (still.matches) { show(); return; }
    say.classList.add("fading");
    setTimeout(() => { show(); say.classList.remove("fading"); }, 180);
  }
  function escapeText(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  // How to go on from this stop, with only the ways this viewer has.
  function hintFor(step) {
    const own = keys[step.n];
    if (touch.matches) return step.hotspot ? "Tap the mark, or Next." : "Tap Next.";
    if (step.hotspot) return "Click the marked control or Next, or press the right arrow key.";
    if (own) return "Press <kbd>" + escapeText(own.cap) + "</kbd> or the right arrow key, or click Next.";
    return "Click Next, or press the right arrow key.";
  }

  // Checked on every animation frame, a frame and a half ahead: the film is
  // paused before it reaches the stop and set on it, so the frame after the
  // stop, the one where the step has already acted, never shows.
  function tick() {
    const t = film.currentTime;
    if (mode === "try" && !waiting && next < stops.length && t >= stopAt(stops[next]) - 1.5 / FPS) {
      wait(stops[next]);
    }
    markStep(waiting ? waiting.n : current(t));
    requestAnimationFrame(tick);
  }

  // The step being tried, brought into view in the guide's own page: never
  // with scrollIntoView, which would also scroll a page the guide is
  // embedded in. Under a pinned film, it lands below the film.
  function reveal(n) {
    const li = items.find((item) => Number(item.dataset.n) === n);
    if (!li) return;
    const box = li.getBoundingClientRect();
    // Beside the film there is the whole height; under it, what the
    // pinned film leaves.
    const beside = stageCol.getBoundingClientRect().right <= box.left;
    const top = beside ? 16 : stageCol.getBoundingClientRect().height + 12;
    if (box.top >= top && box.bottom <= innerHeight) return;
    const behavior = still.matches ? "auto" : "smooth";
    window.scrollTo({ top: scrollY + box.top - top, behavior });
  }

  function wait(step) {
    film.pause();
    film.currentTime = stopAt(step);
    waiting = step;
    prompt.classList.remove("played");
    reveal(step.n);
    tell(sentences.get(step.n), step.note);
    progress.textContent = "Step " + step.n + " of " + guide.steps.length;
    hint.innerHTML = hintFor(step);
    hint.hidden = false;
    nextButton.disabled = false;
    catcher.style.display = "block";
    showSegments();
    // Focus follows the viewer who is using the guide from the keyboard, so
    // Enter or Space presses the mark, or Next where there is no mark.
    const using = document.activeElement && document.activeElement !== document.body;
    if (step.hotspot) {
      // A few pixels of room around the control, so the corners do not
      // cover its edge, whatever size the film is shown at.
      const at = (fraction, px) => "calc(" + fraction * 100 + "% + " + px + "px)";
      mark.style.left = at(step.hotspot.x, -4);
      mark.style.top = at(step.hotspot.y, -4);
      mark.style.width = at(step.hotspot.w, 8);
      mark.style.height = at(step.hotspot.h, 8);
      mark.style.display = "block";
      if (using) mark.focus({ preventScroll: true });
    } else {
      mark.style.display = "none";
      if (using) nextButton.focus({ preventScroll: true });
    }
  }

  function goOn() {
    if (mode !== "try" || !waiting) return;
    waiting = null;
    next += 1;
    mark.style.display = "none";
    catcher.style.display = "none";
    showSegments();
    prompt.classList.add("played");
    if (!stops[next]) {
      prompt.classList.remove("played");
      tell("That was the last step.");
      progress.textContent = "Done";
      hint.hidden = true;
      nextButton.disabled = true;
    }
    // With reduced motion asked for, the film does not play between stops:
    // it goes from still to still. The next stop's frame, just before the
    // next step acts, shows what this one did; after the last, the film's
    // last frame does.
    if (still.matches) {
      if (stops[next]) {
        wait(stops[next]);
      } else {
        film.currentTime = Math.max(0, guide.duration - 0.5 / FPS);
        finish();
      }
      return;
    }
    play();
  }

  // The end of Try it: a plate over the last frame, and the two ways on.
  function finish() {
    end.style.display = "flex";
    $("again-try").focus({ preventScroll: true });
  }

  // Next is always there. At a stop it goes on; while the film plays
  // towards one, it goes straight to it.
  function onNext() {
    if (mode !== "try") return;
    if (waiting) goOn();
    else if (next < stops.length) wait(stops[next]);
  }

  function setMode(to) {
    mode = to;
    waiting = null;
    next = 0;
    resumeWhenSeen = false;
    mark.style.display = "none";
    catcher.style.display = "none";
    end.style.display = "none";
    watchButton.setAttribute("aria-pressed", String(to === "watch"));
    tryButton.setAttribute("aria-pressed", String(to === "try"));
    layout.classList.toggle("trying", to === "try");
    film.controls = to === "watch";
    film.currentTime = 0;
    say.innerHTML = "";
    sayNote.hidden = true;
    prompt.classList.remove("played");
    progress.textContent = to === "try" ? "Starting" : "";
    hint.hidden = true;
    nextButton.disabled = false;
    showSegments();
    if (to !== "try") return;
    // Still to still under reduced motion: straight to the first stop.
    if (still.matches && stops[0]) wait(stops[0]);
    else play();
  }

  watchButton.addEventListener("click", () => setMode("watch"));
  tryButton.addEventListener("click", () => setMode("try"));
  nextButton.addEventListener("click", onNext);
  mark.addEventListener("click", (event) => { event.stopPropagation(); goOn(); });
  catcher.addEventListener("click", goOn);
  document.addEventListener("keydown", (event) => {
    if (mode !== "try" || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowRight") { event.preventDefault(); onNext(); return; }
    // The step's own key goes on: Esc for "Press Esc." Enter on a button
    // presses the button instead, which goes on by itself.
    const own = waiting && keys[waiting.n];
    if (!own || event.key !== own.key || event.shiftKey) return;
    if (event.key === "Enter" && event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    goOn();
  });
  // A browser slows a hidden page's animation frames, and the film would run
  // past its stop before the page could stop it. So Try it pauses with the
  // page and goes on when the page is seen again.
  document.addEventListener("visibilitychange", () => {
    if (mode !== "try") return;
    if (document.hidden) {
      if (!film.paused) { resumeWhenSeen = true; film.pause(); }
    } else if (resumeWhenSeen) {
      resumeWhenSeen = false;
      if (!waiting) play();
    }
  });
  film.addEventListener("ended", () => {
    if (mode === "try") finish();
  });
  $("again-try").addEventListener("click", () => setMode("try"));
  $("again-watch").addEventListener("click", () => { setMode("watch"); play(); });
  for (const li of items) {
    li.querySelector(".step-head").addEventListener("click", () => {
      const step = guide.steps.find((s) => s.n === Number(li.dataset.n));
      if (mode === "try") setMode("watch");
      film.currentTime = step.t;
      markStep(step.n);
    });
  }
  requestAnimationFrame(tick);
})();
</script>
</body>
</html>
`;
}
