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
 * It looks and behaves as version.cam's player does (its bar, its words,
 * the phone's layout, Play as a video), because most readers meet that one
 * and a reader should not meet two players. Where the hosted bar names the
 * version it plays, this one says which commit and which versioncam made the
 * file. It keeps the system's fonts, since it loads nothing from anywhere.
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
  // What the hosted bar's line of provenance says, from what this file has.
  const made =
    guide.appCommit && guide.appCommit !== "unknown"
      ? `Recorded from commit ${guide.appCommit.slice(0, 7)} by versioncam ${guide.recorder}`
      : `Recorded by versioncam ${guide.recorder}`;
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
  margin: 0; display: flex; flex-direction: column; background: var(--bg); color: var(--fg);
  font: 15px/1.55 var(--sans); -webkit-text-size-adjust: 100%;
}
button { font: inherit; color: inherit; }
:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }

/* The film takes the room the bar leaves, at its own shape. The stage is
   exactly the film's size, so a mark placed in fractions of the stage
   lands on the film. */
.area { flex: 1 1 auto; min-height: 0; container-type: size; display: grid; place-items: center; }
.stage {
  position: relative; line-height: 0; overflow: hidden; background: #000;
  width: min(100cqw, calc(100cqh * ${film.width} / ${film.height}));
  aspect-ratio: ${film.width} / ${film.height};
}
.stage video { display: block; width: 100%; height: 100%; }
.catch { position: absolute; inset: 0; cursor: pointer; background: transparent; border: 0; padding: 0; }

/* The mark: four corners around the control, white with a dark edge, so
   it reads on a light app and a dark one, breathing gently. The rest of
   the film dims a little. */
.mark {
  position: absolute; padding: 0; background: transparent; border: 0; cursor: pointer;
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
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  flex-wrap: wrap; gap: 10px; padding: 16px; background: rgba(0, 0, 0, 0.72); line-height: 1.4;
}

/* Buttons: the solid one moves forward, the quiet one is the other way. */
.btn {
  min-height: 36px; padding: 10px 14px; cursor: pointer; border-radius: 0;
  font: 11px/1.4 var(--mono); letter-spacing: 0.08em; text-transform: uppercase;
}
.btn.solid { background: var(--fg); color: var(--bg); border: 1px solid var(--fg); }
.btn.solid:hover:not(:disabled) { background: var(--soft); border-color: var(--soft); }
.btn.solid:disabled { background: transparent; color: var(--dim); border-color: var(--line); cursor: default; }
.btn.quiet { background: transparent; color: var(--fg); border: 1px solid var(--line); }
.btn.quiet:hover { border-color: var(--fg); }
.end .btn.solid { background: #fff; color: #000; border-color: #fff; }
.end .btn.quiet { color: #fff; border-color: rgba(255, 255, 255, 0.55); }

/* The bar, only when stepping was asked for: what to do now on the left,
   Next with the switch under it on the right, always in the same place,
   under the film and never over it. It keeps one height, 112 pixels, and
   160 in a frame under 520 wide, so a frame can be sized for it. */
.bar {
  display: none; flex: none; grid-template-columns: minmax(0, 1fr) auto; gap: 10px 16px; align-items: start;
  min-height: 112px; padding: 12px 16px; background: var(--bg); border-top: 1px solid var(--line);
}
.with-bar .bar { display: grid; }
/* A typing step quotes all it typed, which can run to a paragraph: the
   words scroll in the bar rather than push the film out of the frame. */
.told { min-width: 0; max-height: 40vh; overflow-y: auto; }
.head { margin: 0; display: flex; gap: 12px; align-items: baseline; justify-content: space-between; min-height: 15px; }
.count { font: 11px/1.4 var(--mono); letter-spacing: 0.08em; text-transform: uppercase; color: var(--dim); white-space: nowrap; }
.line {
  font: 11px/1.4 var(--mono); letter-spacing: 0.04em; color: var(--dim);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0;
}
.say { margin: 6px 0 0; font-size: 16px; line-height: 1.4; overflow-wrap: anywhere; transition: opacity 0.18s; }
.say.fading { opacity: 0; }
.say strong { font-weight: 500; }
.note { margin: 4px 0 0; font-size: 14px; line-height: 1.45; color: var(--soft); overflow-wrap: anywhere; }
.hint { margin: 4px 0 0; font-size: 13px; line-height: 1.4; color: var(--dim); }
.controls { display: flex; flex-direction: column; gap: 8px; align-items: stretch; }
.playing .next, .playing .hint { display: none; }
[hidden] { display: none !important; }
/* A key, drawn as the cap a reader looks for on the keyboard. */
kbd {
  font: 0.82em/1 var(--mono); padding: 2px 6px 3px; white-space: nowrap;
  border: 1px solid var(--line); border-bottom-width: 2px; background: var(--panel); color: var(--fg);
}
/* A narrow frame: Next and the switch drop below the words, side by side. */
@media (max-width: 519px) {
  .bar { grid-template-columns: minmax(0, 1fr); padding: 10px 14px; min-height: 160px; }
  .controls { flex-direction: row; }
  .controls .btn { flex: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .mark, .mark i { animation: none; }
  .say { transition: none; }
}
</style>
</head>
<body>
<main class="area">
  <div class="stage" id="stage">
    <video id="film" width="${film.width}" height="${film.height}" controls muted playsinline preload="auto" aria-label="${escapeHtml(guide.title)}">
      <source src="${escapeHtml(sources.film)}" type="${sources.type}">
    </video>
    <button class="catch" id="catch" type="button" aria-label="Go on" tabindex="-1" hidden></button>
    <button class="mark" id="mark" type="button" aria-label="Do this step" hidden><i></i><i></i><i></i><i></i></button>
    <div class="end" id="end" hidden>
      <button type="button" class="btn solid" id="again">Step through again</button>
      <button type="button" class="btn quiet" id="watch">Play as a video</button>
    </div>
  </div>
</main>
<section class="bar" id="bar" aria-label="Steps">
  <div class="told" id="told" aria-live="polite">
    <p class="head"><span class="count" id="progress"></span><span class="line">${escapeHtml(made)}</span></p>
    <p class="say" id="say"></p>
    <p class="note" id="say-note" hidden></p>
    <p class="hint" id="hint" hidden></p>
  </div>
  <div class="controls">
    <button type="button" class="btn solid next" id="next" aria-keyshortcuts="ArrowRight">Next</button>
    <button type="button" class="btn quiet switch" id="switch">Play as a video</button>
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
  const say = $("say");
  const note = $("say-note");
  const count = $("progress");
  const hint = $("hint");
  const next = $("next");
  const flip = $("switch");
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
  let ahead = 0; // the index in stops of the stop the film is playing towards
  let waiting = null; // the stop the film is paused at
  let shown = 0; // while playing with the bar, the step the bar shows
  let resumeWhenSeen = false;
  let focusMark = false;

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
    let found = 0;
    for (const step of stops) if (step.t <= t + 0.001) found = step.n;
    return found;
  }
  function stopAt(step) {
    // A frame before the step acts: before the pointer goes down, for a step
    // that presses it; before the step begins, for any other.
    const at = step.press !== undefined ? step.press : step.t;
    return Math.max(0, Math.floor(at * FPS + 1e-6) / FPS - 1 / FPS);
  }
  // A new instruction fades in rather than jumping, unless motion is unwelcome.
  function tell(html, words) {
    const show = () => {
      say.innerHTML = html;
      note.textContent = words || "";
      note.hidden = !words;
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

  // The mark goes on once the film shows the stop's frame, never over a
  // frame on the way there.
  function showMark() {
    const there = waiting && Math.abs(film.currentTime - stopAt(waiting)) < 0.5 / FPS;
    mark.hidden = !(there && waiting.hotspot && film.readyState >= 2 && !film.seeking);
    if (!mark.hidden && focusMark) {
      focusMark = false;
      mark.focus({ preventScroll: true });
    }
  }

  // Checked on every animation frame, a frame and a half ahead: the film is
  // paused before it reaches the stop and set on it, so the frame after the
  // stop, the one where the step has already acted, never shows. Playing
  // with the bar shown, the bar says the step the film is at.
  function tick() {
    const t = film.currentTime;
    if (mode === "steps" && !waiting && stops[ahead] && t >= stopAt(stops[ahead]) - 1.5 / FPS) {
      wait(stops[ahead]);
    } else if (mode === "play" && document.body.classList.contains("with-bar")) {
      const n = current(t);
      if (n !== shown) {
        shown = n;
        count.textContent = n ? "Step " + n + " of " + stops.length : "";
        say.innerHTML = n ? sentences[n] : "";
      }
    }
    requestAnimationFrame(tick);
  }

  function wait(step) {
    film.pause();
    film.currentTime = stopAt(step);
    waiting = step;
    ahead = stops.indexOf(step);
    count.textContent = "Step " + step.n + " of " + stops.length;
    tell(sentences[step.n], step.note);
    hint.innerHTML = hintFor(step);
    hint.hidden = false;
    next.disabled = false;
    catcher.hidden = false;
    end.hidden = true;
    if (step.hotspot) {
      // A few pixels of room around the control, so the corners do not
      // cover its edge, whatever size the film is drawn at.
      const at = (fraction, px) => "calc(" + fraction * 100 + "% + " + px + "px)";
      mark.style.left = at(step.hotspot.x, -4);
      mark.style.top = at(step.hotspot.y, -4);
      mark.style.width = at(step.hotspot.w, 8);
      mark.style.height = at(step.hotspot.h, 8);
    }
    // Focus follows a viewer who uses the keyboard, so Enter or Space
    // presses the mark, or Next where there is no mark. The mark can take
    // it only once it shows, when the film is on the stop's frame.
    const using = document.activeElement && document.activeElement !== document.body;
    focusMark = Boolean(using && step.hotspot);
    if (using && !step.hotspot) next.focus({ preventScroll: true });
    showMark();
  }

  function goOn() {
    if (mode !== "steps" || !waiting) return;
    waiting = null;
    focusMark = false;
    ahead += 1;
    // The mark goes, and the focus with it to the page, which would lose a
    // keyboard's place: Next, always there, holds it until the next stop
    // gives it back to that stop's mark.
    if (document.activeElement === mark) next.focus({ preventScroll: true });
    mark.hidden = true;
    catcher.hidden = true;
    if (!stops[ahead]) {
      count.textContent = "Done";
      tell("That was the last step.");
      hint.hidden = true;
      next.disabled = true;
    }
    // Still to still under reduced motion: the next stop's frame, just
    // before the next step acts, shows what this one did; after the last,
    // the film's last frame does.
    if (still.matches) {
      if (stops[ahead]) {
        wait(stops[ahead]);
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
    else if (stops[ahead]) wait(stops[ahead]);
  }

  // The end: a plate over the last frame, and the two ways on.
  function finish() {
    if (mode !== "steps") return;
    end.hidden = false;
    end.querySelector("button").focus({ preventScroll: true });
  }

  // Playing: the film from its start with its own controls, the bar saying
  // the step the film is at. Stepping: from the first stop, still, so
  // nothing moves until the viewer goes on.
  function setMode(to) {
    mode = to;
    waiting = null;
    ahead = 0;
    shown = 0;
    resumeWhenSeen = false;
    focusMark = false;
    mark.hidden = true;
    catcher.hidden = true;
    end.hidden = true;
    document.body.classList.toggle("playing", to === "play");
    film.controls = to === "play";
    flip.textContent = to === "play" ? "Step through" : "Play as a video";
    if (to === "play") {
      count.textContent = "";
      say.innerHTML = "";
      note.hidden = true;
      hint.hidden = true;
      film.currentTime = 0;
      play();
      return;
    }
    if (stops[0]) wait(stops[0]);
  }

  if (asked && stops.length > 0) {
    document.body.classList.add("with-bar");
    setMode("steps");
  }

  next.addEventListener("click", onNext);
  mark.addEventListener("click", (event) => { event.stopPropagation(); goOn(); });
  catcher.addEventListener("click", goOn);
  flip.addEventListener("click", () => setMode(mode === "play" ? "steps" : "play"));
  $("again").addEventListener("click", () => setMode("steps"));
  $("watch").addEventListener("click", () => setMode("play"));
  // A seek asked for before the film has loaded anything is dropped: the
  // first stop, set as the page opens, is set again once it can be.
  film.addEventListener("loadedmetadata", () => {
    if (waiting) film.currentTime = stopAt(waiting);
  });
  film.addEventListener("seeked", showMark);
  film.addEventListener("loadeddata", showMark);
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
