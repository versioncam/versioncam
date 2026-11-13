import { outline } from "./model.js";
import type { Guide, GuideBeat, GuideStep } from "./model.js";

/**
 * The guide as one HTML page: the film, the steps beside it, and Try it, a
 * click-through in which the film stops at each control and waits for the
 * viewer to press it.
 *
 * One file with its script and styles inside, no framework and no request to
 * any other host, because it has to open from a disk, from a mail, on a
 * phone. With `--single` the film and the pictures are inside it too, as
 * data addresses; otherwise they sit beside it and the page names them.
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
};

/** Text for HTML, with nothing that could open a tag or an attribute. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * A sentence's Markdown, as HTML: `**name**` in bold, with the backslash
 * escapes `bold()` writes undone. Nothing else in a sentence is Markdown.
 */
export function sentenceHtml(markdown: string): string {
  let html = "";
  let strong = false;
  for (let i = 0; i < markdown.length; i += 1) {
    const c = markdown[i];
    if (c === "\\" && i + 1 < markdown.length) {
      html += escapeHtml(markdown[i + 1]);
      i += 1;
    } else if (c === "*" && markdown[i + 1] === "*") {
      html += strong ? "</strong>" : "<strong>";
      strong = !strong;
      i += 1;
    } else {
      html += escapeHtml(c);
    }
  }
  return strong ? `${html}</strong>` : html;
}

/** JSON inside a script element, with nothing that could close it. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export function guidePage(guide: Guide, sources: PageSources): string {
  const stepItem = (step: GuideStep) => `
      <li class="step" data-n="${step.n}">
        <button class="step-head" type="button" data-t="${step.t}">
          <span class="num">${step.n}</span>
          <span class="sentence">${sentenceHtml(step.sentence)}</span>
        </button>
        ${step.note ? `<p class="note">${escapeHtml(step.note)}</p>` : ""}
        ${
          step.crop
            ? `<img class="crop" src="${escapeHtml(sources.picture(step.crop))}" alt="Step ${step.n}" loading="lazy">`
            : ""
        }
      </li>`;
  const beatItem = (beat: GuideBeat) => `
      <li class="beat">
        <figure>
          <img src="${escapeHtml(sources.picture(beat.image))}" alt="${escapeHtml(beat.caption)}" loading="lazy">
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
  const pressing = guide.steps.filter((s) => s.press !== undefined).length;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(guide.title)}</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #ffffff;
  --fg: #16181d;
  --muted: #5d6470;
  --line: #e3e5ea;
  --card: #f6f7f9;
  --accent: #2f6fed;
  --accent-soft: rgba(47, 111, 237, 0.12);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111317;
    --fg: #eceef2;
    --muted: #9aa1ad;
    --line: #2a2e36;
    --card: #191c21;
    --accent: #6c9bff;
    --accent-soft: rgba(108, 155, 255, 0.16);
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
main { max-width: 1240px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { font-size: 26px; line-height: 1.2; margin: 0 0 4px; }
.meta { color: var(--muted); font-size: 13px; margin: 0 0 20px; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 28px; align-items: start; }
@media (max-width: 860px) { .layout { grid-template-columns: minmax(0, 1fr); } }
.stage-col { position: sticky; top: 16px; }
@media (max-width: 860px) { .stage-col { position: static; } }
.modes { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; padding: 3px; margin-bottom: 10px; }
.modes button {
  font: inherit; font-size: 14px; border: 0; background: none; color: var(--muted);
  padding: 5px 14px; border-radius: 6px; cursor: pointer;
}
.modes button[aria-pressed="true"] { background: var(--card); color: var(--fg); font-weight: 600; }
/* The stage is as big as the film and no bigger, so a mark placed in
   fractions of the stage lands on the film. A tall film (a phone clip) is
   kept within the window's height, and the stage shrinks with it. */
.stage {
  position: relative; width: fit-content; max-width: 100%; margin: 0 auto;
  border-radius: 10px; overflow: hidden; background: #000; line-height: 0;
}
.stage video { display: block; width: auto; height: auto; max-width: 100%; max-height: calc(100vh - 150px); }
.mark {
  position: absolute; display: none; border: 3px solid var(--accent); border-radius: 8px;
  box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.85); cursor: pointer; padding: 0; background: transparent;
  animation: pulse 1.4s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.85), 0 0 0 6px rgba(47, 111, 237, 0.35); }
  50% { box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.85), 0 0 0 14px rgba(47, 111, 237, 0); }
}
@media (prefers-reduced-motion: reduce) { .mark { animation: none; } }
.catch { position: absolute; inset: 0; display: none; cursor: pointer; background: transparent; border: 0; padding: 0; }
.end {
  position: absolute; inset: 0; display: none; align-items: center; justify-content: center; gap: 12px;
  background: rgba(10, 12, 16, 0.55); line-height: 1.5;
}
.end button, .prompt button {
  font: inherit; font-size: 15px; border-radius: 8px; padding: 8px 16px; cursor: pointer;
  border: 1px solid transparent;
}
.end .primary { background: var(--accent); color: #fff; }
.end .secondary { background: #fff; color: #16181d; }
.prompt {
  display: none; margin-top: 10px; padding: 12px 14px; border-radius: 10px;
  background: var(--accent-soft); border: 1px solid var(--line);
}
.prompt .progress { color: var(--muted); font-size: 13px; margin: 0 0 2px; }
.prompt .say { margin: 0; font-size: 17px; }
.prompt .hint { color: var(--muted); font-size: 13px; margin: 4px 0 0; }
.trying .prompt { display: block; }
.steps-col h2 { font-size: 15px; margin: 0 0 8px; color: var(--muted); font-weight: 600; }
.start { margin: 0 0 12px; }
code { font: 14px ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--card); padding: 1px 5px; border-radius: 4px; }
ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.step { border: 1px solid var(--line); border-radius: 10px; padding: 10px; background: var(--bg); }
.step.current { border-color: var(--accent); background: var(--accent-soft); }
.step-head {
  all: unset; display: flex; gap: 10px; align-items: baseline; cursor: pointer; width: 100%;
}
.step-head:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; border-radius: 4px; }
.num {
  flex: none; width: 24px; height: 24px; border-radius: 50%; background: var(--card); border: 1px solid var(--line);
  display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600;
}
.step.current .num { background: var(--accent); border-color: var(--accent); color: #fff; }
.note { margin: 4px 0 0 34px; color: var(--muted); font-size: 14px; }
.crop { display: block; width: 100%; height: auto; margin-top: 10px; border-radius: 6px; border: 1px solid var(--line); }
.beat { padding: 2px 0; }
.beat figure { margin: 0; }
.beat figcaption { margin-top: 6px; font-size: 14px; color: var(--muted); }
.beat img { display: block; width: 100%; height: auto; border-radius: 6px; border: 1px solid var(--line); }
</style>
</head>
<body>
<main>
  <h1>${escapeHtml(guide.title)}</h1>
  <p class="meta">${guide.steps.length} ${guide.steps.length === 1 ? "step" : "steps"}, ${Math.round(guide.duration)} seconds. Recorded from the app's commit ${escapeHtml(guide.appCommit.slice(0, 7))} by versioncam ${escapeHtml(guide.recorder)}.</p>
  <div class="layout" id="layout">
    <div class="stage-col">
      <div class="modes" role="group" aria-label="Mode">
        <button type="button" id="watch" aria-pressed="true">Watch</button>
        <button type="button" id="try" aria-pressed="false"${pressing === 0 ? " disabled" : ""}>Try it</button>
      </div>
      <div class="stage" id="stage">
        <video id="film"${size} controls muted playsinline preload="auto">
          <source src="${escapeHtml(sources.film)}" type="video/mp4">
          ${sources.webm ? `<source src="${escapeHtml(sources.webm)}" type="video/webm">` : ""}
        </video>
        <button class="catch" id="catch" type="button" aria-label="Go on"></button>
        <button class="mark" id="mark" type="button" aria-label="Press this"></button>
        <div class="end" id="end">
          <button type="button" class="primary" id="again-try">Try it again</button>
          <button type="button" class="secondary" id="again-watch">Watch again</button>
        </div>
      </div>
      <div class="prompt" id="prompt" aria-live="polite">
        <p class="progress" id="progress"></p>
        <p class="say" id="say"></p>
        <p class="hint" id="hint">Click the marked control, or press the right arrow key.</p>
      </div>
    </div>
    <div class="steps-col">
      <h2>Steps</h2>
      ${start}
      <ol id="steps">${items}
      </ol>
    </div>
  </div>
</main>
<script type="application/json" id="guide">${scriptJson(guide)}</script>
<script>
(() => {
  const guide = JSON.parse(document.getElementById("guide").textContent);
  const film = document.getElementById("film");
  const layout = document.getElementById("layout");
  const mark = document.getElementById("mark");
  const catcher = document.getElementById("catch");
  const end = document.getElementById("end");
  const say = document.getElementById("say");
  const progress = document.getElementById("progress");
  const hint = document.getElementById("hint");
  const items = [...document.querySelectorAll(".step")];
  const watchButton = document.getElementById("watch");
  const tryButton = document.getElementById("try");
  const sentences = new Map(items.map((li) => [Number(li.dataset.n), li.querySelector(".sentence").innerHTML]));

  // The film's own frame rate, for stopping on the frame before a press.
  const FPS = guide.fps;
  const stops = guide.steps.filter((s) => s.press !== undefined);
  let mode = "watch";
  let next = 0; // the index in stops of the stop the film is playing towards
  let waiting = null; // the stop the film is paused at

  function current(t) {
    let n = 0;
    for (const step of guide.steps) if (step.t <= t + 0.001) n = step.n;
    return n;
  }
  function markStep(n) {
    for (const li of items) li.classList.toggle("current", Number(li.dataset.n) === n);
  }
  function stopAt(step) {
    // A frame before the press: the cursor has arrived and nothing is pressed.
    return Math.max(0, Math.floor(step.press * FPS) / FPS - 1 / FPS);
  }

  function tick() {
    const t = film.currentTime;
    if (mode === "try" && !waiting && next < stops.length && t >= stopAt(stops[next])) {
      wait(stops[next]);
    }
    markStep(waiting ? waiting.n : current(t));
    requestAnimationFrame(tick);
  }

  function wait(step) {
    film.pause();
    film.currentTime = stopAt(step);
    waiting = step;
    say.innerHTML = sentences.get(step.n);
    progress.textContent = "Step " + step.n + " of " + guide.steps.length;
    hint.hidden = false;
    catcher.style.display = "block";
    if (step.hotspot) {
      // A few pixels of room around the control, so the ring does not
      // cover its edge, whatever size the film is shown at.
      const at = (fraction, px) => "calc(" + fraction * 100 + "% + " + px + "px)";
      mark.style.left = at(step.hotspot.x, -6);
      mark.style.top = at(step.hotspot.y, -6);
      mark.style.width = at(step.hotspot.w, 12);
      mark.style.height = at(step.hotspot.h, 12);
      mark.style.display = "block";
    }
  }

  function goOn() {
    if (mode !== "try" || !waiting) return;
    waiting = null;
    next += 1;
    mark.style.display = "none";
    catcher.style.display = "none";
    const following = stops[next];
    say.innerHTML = following ? "" : "That was the last step.";
    progress.textContent = following ? "" : "Done";
    hint.hidden = true;
    film.play();
  }

  function setMode(to) {
    mode = to;
    waiting = null;
    next = 0;
    mark.style.display = "none";
    catcher.style.display = "none";
    end.style.display = "none";
    watchButton.setAttribute("aria-pressed", String(to === "watch"));
    tryButton.setAttribute("aria-pressed", String(to === "try"));
    layout.classList.toggle("trying", to === "try");
    film.controls = to === "watch";
    film.currentTime = 0;
    say.innerHTML = "";
    progress.textContent = "";
    hint.hidden = true;
    if (to === "try") film.play();
  }

  watchButton.addEventListener("click", () => setMode("watch"));
  tryButton.addEventListener("click", () => setMode("try"));
  mark.addEventListener("click", (event) => { event.stopPropagation(); goOn(); });
  catcher.addEventListener("click", goOn);
  document.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight" && mode === "try" && waiting) { event.preventDefault(); goOn(); }
  });
  film.addEventListener("ended", () => {
    if (mode === "try") end.style.display = "flex";
  });
  document.getElementById("again-try").addEventListener("click", () => setMode("try"));
  document.getElementById("again-watch").addEventListener("click", () => { setMode("watch"); film.play(); });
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
