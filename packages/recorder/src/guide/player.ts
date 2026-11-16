import type { Guide } from "./model.js";
import { escapeHtml, keysToGoOn, scriptJson, sentenceHtml } from "./page.js";

/**
 * The player: the clip's film in one file, which plays like any video or,
 * with `?mode=steps`, stops before each step and waits for the viewer.
 *
 * It is one of the two pieces a guide is used as. The other is the steps as
 * text (`guide.md` and its pictures). Whoever embeds the clip decides which
 * a reader gets, so this file has nothing else on it: no list of steps, no
 * title over the film. Stepping puts a bar under the film with the step's
 * sentence and Next, and never over it: the bar takes its own room, and in
 * a frame of fixed size the film is drawn smaller to leave it.
 *
 * The film and the track are inside, so the file opens from a disk, a mail
 * or a phone and asks nothing of any other host. version.cam serves the same
 * player from a published track; this is the one an author can try first.
 *
 * Every sentence a viewer reads follows the repository's voice rules. The
 * step sentences come from the track, the rest is below.
 */

export type PlayerSources = {
  /** The film as a data address, or a path beside the file. */
  film: string;
  /** Its type, so a browser that cannot play it says so rather than guess. */
  type: "video/mp4" | "video/webm";
};

export function playerPage(guide: Guide, sources: PlayerSources): string {
  const film = guide.film ?? { width: 1920, height: 1080 };
  const segments = guide.steps.map(() => "<span></span>").join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(guide.title)}</title>
<style>
/* Square corners, hairlines, a sans for what a person reads and a mono for
   labels, as on the author's preview. Light and dark from the viewer's
   setting. */
:root {
  color-scheme: light dark;
  --bg: #ffffff;
  --fg: #0b0c0e;
  --soft: #3b3f46;
  --dim: #6b7079;
  --line: #e2e4e8;
  --panel: #f6f7f8;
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
  }
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0; display: flex; flex-direction: column; background: #000; color: var(--fg);
  font: 15px/1.5 var(--sans); -webkit-text-size-adjust: 100%;
}
button { font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }

/* The film takes the room the bar leaves, at its own shape. The stage is
   exactly the film's size, so a mark placed in fractions of the stage
   lands on the film. */
.area { flex: 1 1 auto; min-height: 0; container-type: size; display: grid; place-items: center; }
.stage {
  position: relative; line-height: 0; overflow: hidden;
  width: min(100cqw, calc(100cqh * ${film.width} / ${film.height}));
  aspect-ratio: ${film.width} / ${film.height};
}
.stage video { display: block; width: 100%; height: 100%; }
.catch { position: absolute; inset: 0; display: none; cursor: pointer; background: transparent; border: 0; padding: 0; }

/* The mark: four corners around the control, white with a dark edge, so
   it reads on a light app and a dark one, breathing gently. The rest of
   the film dims a little. */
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

.end {
  position: absolute; inset: 0; display: none; align-items: center; justify-content: center;
  padding: 16px; background: rgba(0, 0, 0, 0.72); line-height: 1.4;
}
.end button {
  min-height: 36px; padding: 10px 14px; cursor: pointer; background: #fff; color: #000; border: 1px solid #fff;
  font: 11px/1.4 var(--mono); letter-spacing: 0.08em; text-transform: uppercase;
}

/* The bar, only when stepping was asked for: a segment a step, what to do
   now, the switch between playing and stepping, and Next. */
.bar { display: none; flex: none; background: var(--panel); border-top: 1px solid var(--line); padding: 10px 16px 12px; }
.with-bar .bar { display: block; }
.segments { display: flex; gap: 4px; margin-bottom: 10px; }
.segments span { flex: 1; height: 2px; background: var(--line); transition: background 0.3s; }
.segments span.done { background: var(--fg); }
.segments span.here { background: var(--dim); }
.row { display: flex; gap: 12px 16px; align-items: center; }
.told { flex: 1 1 auto; min-width: 0; }
.label { margin: 0; font: 11px/1.4 var(--mono); letter-spacing: 0.08em; text-transform: uppercase; color: var(--dim); }
.say { margin: 4px 0 0; font-size: 17px; line-height: 1.4; overflow-wrap: anywhere; transition: opacity 0.25s; }
.say.fading { opacity: 0; }
.played .say { opacity: 0.5; }
.say strong { font-weight: 600; }
.say-note { margin: 2px 0 0; font-size: 14px; color: var(--soft); }
.hint { margin: 4px 0 0; font-size: 13px; color: var(--dim); }
.actions { flex: none; display: flex; gap: 10px; align-items: center; }
.switch { display: inline-flex; border: 1px solid var(--line); }
.switch button, .next {
  min-height: 36px; padding: 8px 12px; cursor: pointer; background: none; border: 0;
  font: 11px/1.4 var(--mono); letter-spacing: 0.08em; text-transform: uppercase; color: var(--dim);
}
.switch button + button { border-left: 1px solid var(--line); }
.switch button[aria-pressed="true"] { background: var(--fg); color: var(--bg); }
.next { min-width: 76px; background: var(--fg); color: var(--bg); border: 1px solid var(--fg); }
.next:disabled { background: transparent; color: var(--dim); border-color: var(--line); cursor: default; }
.next[hidden] { display: none; }
kbd {
  font: 0.82em/1 var(--mono); padding: 2px 6px 3px; white-space: nowrap;
  border: 1px solid var(--line); border-bottom-width: 2px; background: var(--bg);
}
/* A narrow frame: the switch and Next under the words. */
@media (max-width: 560px) {
  .row { flex-direction: column; align-items: stretch; }
  .actions { justify-content: space-between; }
  .say { font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .mark, .mark i { animation: none; }
  .say, .segments span { transition: none; }
}
</style>
</head>
<body>
<main class="area">
  <div class="stage" id="stage">
    <video id="film" width="${film.width}" height="${film.height}" controls muted playsinline preload="auto" aria-label="${escapeHtml(guide.title)}">
      <source src="${escapeHtml(sources.film)}" type="${sources.type}">
    </video>
    <button class="catch" id="catch" type="button" aria-label="Go on" tabindex="-1"></button>
    <button class="mark" id="mark" type="button" aria-label="Press this"><i></i><i></i><i></i><i></i></button>
    <div class="end" id="end"><button type="button" id="again">Step through again</button></div>
  </div>
</main>
<section class="bar" id="bar" aria-label="Steps">
  <div class="segments" id="segments" aria-hidden="true">${segments}</div>
  <div class="row">
    <div class="told" id="told" aria-live="polite">
      <p class="label" id="progress"></p>
      <p class="say" id="say"></p>
      <p class="say-note" id="say-note" hidden></p>
      <p class="hint" id="hint" hidden></p>
    </div>
    <div class="actions">
      <div class="switch" role="group" aria-label="Mode">
        <button type="button" id="to-play" aria-pressed="false">Play</button>
        <button type="button" id="to-steps" aria-pressed="true">Steps</button>
      </div>
      <button type="button" class="next" id="next" aria-keyshortcuts="ArrowRight">Next</button>
    </div>
  </div>
</section>
<script type="application/json" id="guide">${scriptJson(guide)}</script>
<script type="application/json" id="keys">${scriptJson(keysToGoOn(guide))}</script>
<script type="application/json" id="sentences">${scriptJson(
    Object.fromEntries(
      guide.steps.map((s) => [
        s.n,
        sentenceHtml(s.sentence, s.call === "press" ? "kbd" : "strong"),
      ]),
    ),
  )}</script>
<script>
(() => {
  const guide = JSON.parse(document.getElementById("guide").textContent);
  const keys = JSON.parse(document.getElementById("keys").textContent);
  const sentences = JSON.parse(document.getElementById("sentences").textContent);
  const $ = (id) => document.getElementById(id);
  const film = $("film");
  const mark = $("mark");
  const catcher = $("catch");
  const end = $("end");
  const told = $("told");
  const say = $("say");
  const sayNote = $("say-note");
  const progress = $("progress");
  const hint = $("hint");
  const nextButton = $("next");
  const toPlay = $("to-play");
  const toSteps = $("to-steps");
  const segments = [...$("segments").children];
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  // A phone or a tablet: no keyboard to mention, and the mark is tapped.
  const touch = matchMedia("(pointer: coarse)");

  const FPS = guide.fps;
  // Every step is a stop: the ones that press the pointer show the mark,
  // the others (a key, typing, work the film cannot show) say what to do.
  const stops = guide.steps;
  // Stepping is asked for, with ?mode=steps, and only means something when
  // the clip has steps. Without it this is a plain player, as any embed.
  const asked = new URLSearchParams(location.search).get("mode") === "steps";
  let mode = "play";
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
    let found = null;
    for (const step of stops) if (step.t <= t + 0.001) found = step;
    return found;
  }
  function stopAt(step) {
    // A frame before the step acts: before the pointer goes down, for a step
    // that presses it; before the step begins, for any other.
    const at = step.press !== undefined ? step.press : step.t;
    return Math.max(0, Math.floor(at * FPS + 1e-6) / FPS - 1 / FPS);
  }
  function showSegments(upTo) {
    segments.forEach((span, i) => {
      span.classList.toggle("done", i < upTo);
      span.classList.toggle("here", mode === "steps" && i === upTo && waiting !== null);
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
  // stop, the one where the step has already acted, never shows. While it
  // plays with the bar shown, the bar follows the film.
  function tick() {
    const t = film.currentTime;
    if (mode === "steps" && !waiting && next < stops.length && t >= stopAt(stops[next]) - 1.5 / FPS) {
      wait(stops[next]);
    } else if (mode === "play" && document.body.classList.contains("with-bar")) {
      const step = current(t);
      const n = step ? step.n : 0;
      if (told.dataset.n !== String(n)) {
        told.dataset.n = String(n);
        progress.textContent = step ? "Step " + n + " of " + stops.length : stops.length + " steps";
        say.innerHTML = step ? sentences[n] : "";
        sayNote.textContent = (step && step.note) || "";
        sayNote.hidden = !(step && step.note);
        showSegments(n);
      }
    }
    requestAnimationFrame(tick);
  }

  function wait(step) {
    film.pause();
    film.currentTime = stopAt(step);
    waiting = step;
    next = stops.indexOf(step);
    told.classList.remove("played");
    tell(sentences[step.n], step.note);
    progress.textContent = "Step " + step.n + " of " + stops.length;
    hint.innerHTML = hintFor(step);
    hint.hidden = false;
    nextButton.disabled = false;
    catcher.style.display = "block";
    end.style.display = "none";
    showSegments(next);
    // Focus follows a viewer who uses the keyboard, so Enter or Space presses
    // the mark, or Next where there is no mark.
    const using = document.activeElement && document.activeElement !== document.body;
    if (step.hotspot) {
      // A few pixels of room around the control, so the corners do not cover
      // its edge, whatever size the film is shown at.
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
    if (mode !== "steps" || !waiting) return;
    waiting = null;
    next += 1;
    mark.style.display = "none";
    catcher.style.display = "none";
    showSegments(next);
    told.classList.add("played");
    if (!stops[next]) {
      told.classList.remove("played");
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

  // Next is always there while stepping. At a stop it goes on; while the
  // film plays towards one, it goes straight to it.
  function onNext() {
    if (mode !== "steps") return;
    if (waiting) goOn();
    else if (next < stops.length) wait(stops[next]);
  }

  function finish() {
    if (mode !== "steps") return;
    end.style.display = "flex";
    $("again").focus({ preventScroll: true });
  }

  // Playing: the film with its own controls, the bar following it. Stepping:
  // from the next step after where the film is, or the first.
  function setMode(to) {
    mode = to;
    waiting = null;
    resumeWhenSeen = false;
    mark.style.display = "none";
    catcher.style.display = "none";
    end.style.display = "none";
    toPlay.setAttribute("aria-pressed", String(to === "play"));
    toSteps.setAttribute("aria-pressed", String(to === "steps"));
    film.controls = to === "play";
    nextButton.hidden = to !== "steps";
    hint.hidden = true;
    told.classList.remove("played");
    delete told.dataset.n;
    if (to === "play") {
      play();
      return;
    }
    const t = film.ended ? 0 : film.currentTime;
    const ahead = stops.find((step) => stopAt(step) >= t - 0.5 / FPS) || stops[0];
    wait(ahead);
  }

  if (asked && stops.length > 0) {
    document.body.classList.add("with-bar");
    setMode("steps");
  }

  toPlay.addEventListener("click", () => setMode("play"));
  toSteps.addEventListener("click", () => setMode("steps"));
  nextButton.addEventListener("click", onNext);
  mark.addEventListener("click", (event) => { event.stopPropagation(); goOn(); });
  catcher.addEventListener("click", goOn);
  $("again").addEventListener("click", () => { film.currentTime = 0; setMode("steps"); });
  document.addEventListener("keydown", (event) => {
    if (mode !== "steps" || event.altKey || event.ctrlKey || event.metaKey) return;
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
  // past its stop before the page could stop it. So stepping pauses with the
  // page and goes on when the page is seen again.
  document.addEventListener("visibilitychange", () => {
    if (mode !== "steps") return;
    if (document.hidden) {
      if (!film.paused) { resumeWhenSeen = true; film.pause(); }
    } else if (resumeWhenSeen) {
      resumeWhenSeen = false;
      if (!waiting) play();
    }
  });
  film.addEventListener("ended", finish);
  requestAnimationFrame(tick);
})();
</script>
</body>
</html>
`;
}
