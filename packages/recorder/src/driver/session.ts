import type { ElementHandle, Locator, Page, Request } from "playwright";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  cursorEnd,
  evalCursor,
  planMove,
  targetPoint,
} from "../core/cursor.js";
import { zoomRect } from "../core/camera.js";
import { clamp, minjerk } from "../core/easing.js";
import { cameraTrack } from "../core/camera-track.js";
import type { CameraWrite } from "../core/camera-track.js";
import { resolveFollow } from "../core/follow.js";
import type { FollowOptions } from "../core/follow.js";
import { loop as planLoop, resampleByArcLength } from "../core/loop.js";
import type { LoopPlanner } from "../core/loop.js";
import { seeded } from "../core/rng.js";
import { typingSchedule } from "../core/typing.js";
import {
  emptyTimeline,
  frameAt,
  timeAt,
  validateTimeline,
} from "../core/timeline.js";
import type { HighlightStyle, Rect, Timeline, Vec2 } from "../core/timeline.js";
import { emptyTiming } from "../core/timing.js";
import type { RecordingTiming } from "../core/timing.js";
import { TICK_MS, isNavigationError, settlePage, withinMs } from "./settle.js";
import type { SettleOptions, SettleReport } from "./settle.js";
import { FRAME_PROBE, SYNC_TRANSITIONS } from "./page-hooks.js";
import {
  argumentsSaid,
  locatorText,
  readControl,
  typingIsSecret,
} from "./controls.js";
import type { Controls, StepControl } from "./reports.js";
import { drawFileWindow, fileRows } from "./file-window.js";
import type { FileWindowOptions, StagedFile } from "./file-window.js";
import type { FrameProbe } from "./page-hooks.js";
import type { CaptureConfig, ResolvedConfig } from "../config.js";

export type SessionOptions = {
  clipId: string;
  title: string;
  /** Resolved for this clip: the config's values with the clip's overrides. */
  fps: number;
  viewport: { width: number; height: number };
  dpr: number;
  seed: number;
  outputDir: string;
  appCommit: string;
  /** The versioncam version making the recording, for its provenance. */
  recorder: string;
  capture: Required<CaptureConfig>;
  /**
   * Whether the clip asked for a guide (`guide: true`), and so whether each
   * step's control is read for `controls.json`. Off, the page is asked
   * nothing about its controls.
   */
  guide: boolean;
  /**
   * Capture at CSS scale rather than device scale, for a cheap look at a clip
   * while writing it. The page is not told: same viewport, same device pixel
   * ratio, same layout, same code paths — only the screenshot is smaller.
   */
  draft: boolean;
  config: ResolvedConfig;
  /** How long a page may take to arrive; `OPEN_SETTLE_MS` unless a test says. */
  arriveWithinMs?: number;
  /**
   * The clip's replay, when the config has one: the frame loop waits for its
   * answers, so a request made in a frame is answered in that frame, and
   * `open` signs in beside it (`aside`), so a sign-in is never written down.
   * In the mode `"live"` it answers nothing, and there is nothing to keep a
   * sign-in out of.
   */
  replay?: {
    readonly mode: "record" | "replay" | "live";
    idle(): Promise<void>;
    aside<T>(fn: () => Promise<T>): Promise<T>;
  } | null;
};

type ScheduledAction = { t: number; run: () => Promise<void> };

/**
 * Where a `scroll()` goes: by some pixels from where the element is, to a
 * position or one of its two ends, or until a target is in view.
 */
export type ScrollWhere =
  | { by: number }
  | { to: "top" | "bottom" | number }
  | { into: Locator; block?: "start" | "center" | "end" };

export type ScrollOptions = { duration?: number; axis?: "y" | "x" };

/**
 * `offCamera`'s options. `guide` is the sentence a written guide prints for
 * this step, for work a reader does that the recording cannot show.
 */
export type OffCameraOptions = { guide?: string };

/** Keys held through a click or a stroke. */
export type Modifier = "Shift" | "Alt" | "Meta" | "Control";

export type DragOptions = { duration?: number; modifiers?: Modifier[] };

/** What `fileWindow` hands back: its rows, to click and drag, and a way to close it. */
export type FileWindow = {
  /** Row `i`, as a locator, for `click`, `hover` and `drag`. */
  item(i: number): Locator;
  /** Fade it out without dropping anything. */
  close(): Promise<void>;
};

/** A `ScrollWhere`, checked, as the one form it is. */
type ScrollAsk =
  | { kind: "by"; px: number }
  | { kind: "to"; to: "top" | "bottom" | number }
  | { kind: "into"; target: Locator; block: "start" | "center" | "end" };

/**
 * Checked before anything is measured, because each wrong shape would
 * otherwise scroll nowhere and say nothing: `{ by: "40" }` is a string
 * concatenated onto an offset, `{}` is a scroll by zero, and `{ by, to }`
 * would quietly pick one of the two.
 */
function scrollAskOf(where: ScrollWhere): ScrollAsk {
  const given = (where ?? {}) as Record<string, unknown>;
  const forms = (["by", "to", "into"] as const).filter(
    (key) => given[key] !== undefined,
  );
  const shapes =
    '`{ by: px }`, `{ to: "top" | "bottom" | px }` or `{ into: locator }`';
  if (forms.length !== 1) {
    throw new TypeError(
      `scroll: say where with one of ${shapes}, got { ${Object.keys(given).join(", ")} }.`,
    );
  }
  const value = given[forms[0]];
  if (forms[0] === "by") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new TypeError(`scroll: \`by\` is pixels, got ${String(value)}.`);
    }
    return { kind: "by", px: value };
  }
  if (forms[0] === "to") {
    const end = value === "top" || value === "bottom";
    if (!end && (typeof value !== "number" || !Number.isFinite(value))) {
      throw new TypeError(
        `scroll: \`to\` is "top", "bottom" or pixels, got ${JSON.stringify(value)}.`,
      );
    }
    return { kind: "to", to: value as "top" | "bottom" | number };
  }
  if (typeof (value as Locator | null)?.elementHandle !== "function") {
    throw new TypeError(
      "scroll: `into` is a locator, such as `s.byTestId(...)`.",
    );
  }
  const block = given.block ?? "center";
  if (block !== "start" && block !== "center" && block !== "end") {
    throw new TypeError(
      `scroll: \`block\` is "start", "center" or "end", got ${JSON.stringify(block)}.`,
    );
  }
  return { kind: "into", target: value as Locator, block };
}

/** What a scroll needs to know of its element, read once, as it starts. */
type ScrollGeometry = {
  /** The scroll offset now. */
  at: number;
  /** The furthest it can go. */
  max: number;
  /** How far the `into` target is from where it is asked to be; else null. */
  offBy: number | null;
};

/**
 * Measured in the page, in one round trip: the element's offset and range
 * along the axis, and for `into`, how far the target's box is from the place
 * in the element's visible box that `block` names.
 *
 * The element's visible box is its client area (inside its borders, without
 * its scrollbar), which `locator.boundingBox()` cannot give: that box
 * includes both. For the page it is the viewport.
 */
function measureScroll(
  el: Element,
  args: { axis: "x" | "y"; into: Element | null; block: string },
): ScrollGeometry {
  const y = args.axis === "y";
  const at = y ? el.scrollTop : el.scrollLeft;
  const max = y
    ? el.scrollHeight - el.clientHeight
    : el.scrollWidth - el.clientWidth;
  if (!args.into) return { at, max, offBy: null };
  const page = el === document.scrollingElement;
  const box = el.getBoundingClientRect();
  const start = page
    ? 0
    : y
      ? box.top + el.clientTop
      : box.left + el.clientLeft;
  const size = y ? el.clientHeight : el.clientWidth;
  const target = args.into.getBoundingClientRect();
  const from = y ? target.top : target.left;
  const length = y ? target.height : target.width;
  const offBy =
    args.block === "start"
      ? from - start
      : args.block === "end"
        ? from + length - (start + size)
        : from + length / 2 - (start + size / 2);
  return { at, max, offBy };
}

/**
 * Sets the offset outright. `instant` overrides a `scroll-behavior: smooth`
 * the element has, which would otherwise make each of these steps an
 * animation of its own, on the compositor's clock.
 */
function setScroll(el: Element, args: { axis: "x" | "y"; to: number }): void {
  el.scrollTo(
    args.axis === "y"
      ? { top: args.to, behavior: "instant" }
      : { left: args.to, behavior: "instant" },
  );
}

/** Members a script calls that are not steps: locator factories, and the driver's own. */
const NOT_A_STEP =
  /^(by[A-Z]|css$|constructor$|finish$|forClipBody$|evidence$)/;

/**
 * `Array.isArray` does not narrow a readonly tuple union, and a Locator is an
 * object like any other, so both targets need real guards.
 *
 * A point is `[x, y]`. An `{ x, y }` object looks like one — it is what a
 * bounding box or a measured rect hands you — and used to be taken for a
 * locator, failing deep in Playwright with "locator.count is not a function",
 * which names neither the step nor the fix. It is refused here instead.
 */
function isPoint(target: Locator | Vec2): target is Vec2 {
  if (Array.isArray(target)) return true;
  const t = target as unknown as Record<string, unknown>;
  if (
    typeof t.count !== "function" &&
    typeof t.x === "number" &&
    typeof t.y === "number"
  ) {
    throw new TypeError(
      `A point is [x, y], not { x, y }: write [${t.x}, ${t.y}].`,
    );
  }
  return false;
}

function isRect(target: Locator | Rect): target is Rect {
  return (
    typeof target === "object" &&
    target !== null &&
    "x" in target &&
    "w" in target
  );
}

/** How long a page may take to finish on arriving: a cold open's budget. */
const OPEN_SETTLE_MS = 90_000;

/**
 * Real time after a press for a navigation it caused to reach the browser.
 *
 * Only so that the session knows of it before the next step begins. What keeps
 * the frames out of it is not this wait: Chromium holds every call to the page
 * until the new document commits, so the next frame's probe cannot return early.
 * Spent once a press, so a clip with a dozen clicks loses a third of a second.
 */
const NAVIGATION_START_MS = 25;

/**
 * How long the round trip after a press may be held before the session moves on
 * to wait for the navigation that is holding it, where the wait has a limit and
 * a report. A press that navigated spends this much more, once.
 */
const NAVIGATION_HOLD_MS = 250;

/**
 * Drives the app through an authored timeline and captures one image per
 * output frame.
 *
 * The central idea: the clip's time is declared by the script, not measured
 * from the wall clock. Each frame we apply that frame's input, advance the
 * page's fake clock by exactly 1/fps, and capture. Real latency — a DuckDB
 * query, a tile fetch, WebGL under software rendering — is absorbed by
 * `settle()`, which advances the clock without capturing. Two runs of the
 * same script therefore produce the same frames on any machine.
 */
export class RecordingSession {
  readonly page: Page;

  private readonly options: SessionOptions;
  private readonly timeline: Timeline;
  private readonly rng: () => number;
  private readonly motion: ResolvedConfig["motion"];
  private readonly statesDir: string;
  private readonly stateIndexByHash = new Map<string, number>();
  private readonly queue: ScheduledAction[] = [];
  private readonly settleReports: SettleReport[] = [];
  /**
   * What the clip asked of the camera, turned into keys by `finish()`. Not
   * keys as it goes, because a camera following the cursor depends on where
   * the cursor goes next, which only the rest of the clip says.
   */
  private readonly cameraWrites: CameraWrite[] = [];
  /** The first box each step measured, by the step's index. */
  private readonly stepTargets: Record<string, Rect> = {};
  /**
   * What each step's control was called and what the call said, by the
   * step's index: the controls sidecar, before a secret's text is dropped.
   */
  private readonly stepControls: Controls = {};
  /** Steps whose typing went into a field for a secret, by index. */
  private readonly secretSteps = new Set<string>();
  /** Where the cursor rests in frame 0, before its track has a step. */
  private readonly cursorStart: Vec2;

  /** Authored time, in seconds. */
  private t = 0;
  /** Index of the last captured frame; -1 before frame 0 exists. */
  private frame = -1;
  private cursor: Vec2;
  /**
   * The requests Playwright has not yet reported finished or failed, each with
   * the document of the main frame it belongs to, counted in commits.
   *
   * Not a plain count, because Playwright does not report every request's end.
   * When the main frame goes to a page on another site, the requests the old
   * page left open are never reported again, finished or failed: Vercel's
   * sign-in page leaves two on its way back to a preview. A count kept from the
   * reports would hold them for the rest of the clip, and every settle after
   * would wait out its whole time. So they go when the next document commits,
   * as Playwright's own network-idle check drops them.
   */
  private readonly inFlight = new Map<Request, number>();
  /** Documents the main frame has committed, so a request knows which is its. */
  private commits = 0;
  /**
   * The main frame's navigation request still on its way, and whether the
   * server has answered it.
   *
   * Playwright's `framenavigated` does not say whether a new document arrived
   * or the History API changed the address of the old one, and only the first
   * leaves the old page's requests behind. A new document is committed only
   * after its server answers, so a `framenavigated` that follows an answer is
   * the commit, and one with no navigation answered is the same document. The
   * order is measured, not assumed: response, then commit, then the new
   * page's first request, on the same site, across sites and after a redirect.
   */
  private arriving: { request: Request; answered: boolean } | null = null;
  /**
   * A navigation of the main frame has started and its document has not loaded.
   *
   * Between the two the page is on its way somewhere, and what a frame would
   * show depends on how fast the server is. Nothing is photographed until it
   * arrives.
   */
  private navigating = false;
  /** Where it is going, for the message when it does not get there. */
  private navigatingTo = "";
  /** How many documents have loaded, so a settle can tell it crossed to one. */
  private documents = 0;
  /** The document the real mouse was last placed over. */
  private documentUnderMouse = 0;
  private lastSettleFrame = -1;
  private readonly timing = emptyTiming();
  /**
   * Where the real mouse actually is. The planned cursor holds still for most
   * of a clip, and telling Chromium to move a pointer to where it already is
   * costs 8 ms and achieves nothing.
   */
  private lastMouse: Vec2 | null = null;
  /** What the page looked like to the probe when it was last photographed. */
  private lastCaptured: FrameProbe | null = null;
  private lastCapturedFrame = -1;
  /**
   * Set whenever the driver sends the page real input, and cleared by the next
   * frame's capture decision.
   *
   * Input can change what the page looks like without changing anything the
   * probe watches: `:active` while a button is held is pure CSS, driven by a
   * pointer event, touching neither the DOM nor the element under the cursor.
   * The gate would skip those frames and the clip would show a button that is
   * never pressed.
   */
  private inputPending = false;

  constructor(page: Page, options: SessionOptions) {
    this.page = page;
    this.options = options;
    this.rng = seeded(options.seed);
    this.motion = options.config.motion;
    this.statesDir = join(options.outputDir, "states");
    // Where frame 0 finds the pointer. Parking it on a control means the clip
    // opens with that control's tooltip already up, or its focus ring showing —
    // which a reviewer will fail, and has, on two different apps. There is no
    // default that suits every layout, so `cursorStart` is a config field and
    // this is only its fallback.
    const start = options.config.cursorStart;
    this.cursor = [
      options.viewport.width * start.x,
      options.viewport.height * start.y,
    ];
    this.cursorStart = this.cursor;

    this.timeline = emptyTimeline({
      clipId: options.clipId,
      fps: options.fps,
      // A draft's state images are CSS-sized, and `dpr` is how the renderer
      // maps viewport coordinates onto pixels inside them.
      viewport: { ...options.viewport, dpr: options.draft ? 1 : options.dpr },
      title: options.title,
      appCommit: options.appCommit,
      baseUrl: options.config.baseUrl,
      // Fixed, so two recordings of the same script differ in no byte at all.
      recordedAt: "1970-01-01T00:00:00.000Z",
      recorder: options.recorder,
    });

    const isNavigation = (request: Request): boolean => {
      if (!request.isNavigationRequest()) return false;
      try {
        return request.frame() === page.mainFrame();
      } catch {
        // A navigation issued before its frame exists: an iframe's, never ours.
        return false;
      }
    };
    page.on("request", (request) => {
      if (isNavigation(request)) {
        // It belongs to the document it brings, not to the one it leaves.
        this.inFlight.set(request, this.commits + 1);
        this.arriving = { request, answered: false };
        this.navigating = true;
        this.navigatingTo = request.url();
      } else {
        this.inFlight.set(request, this.commits);
      }
    });
    page.on("requestfinished", (request) => {
      this.inFlight.delete(request);
    });
    page.on("requestfailed", (request) => {
      this.inFlight.delete(request);
      if (this.arriving?.request === request) this.arriving = null;
      // A download, or one navigation replaced by another: no document is
      // coming from this one, and the next one says so for itself.
      if (isNavigation(request)) this.navigating = false;
    });
    page.on("response", (response) => {
      const request = response.request();
      // "No content": the browser stays on the page it is on, as it does for a
      // form whose handler has nothing to show.
      const status = response.status();
      if ((status === 204 || status === 205) && isNavigation(request)) {
        this.navigating = false;
        if (this.arriving?.request === request) this.arriving = null;
        return;
      }
      // A redirect is answered too, but the request that follows it takes
      // its place before anything can commit.
      if (this.arriving?.request === request) this.arriving.answered = true;
    });
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame() || !this.arriving?.answered) return;
      this.arriving = null;
      this.commits += 1;
      // The old page and its frames are gone, and so is any answer to what
      // they asked. What the new one asks from here on is counted as before.
      for (const [request, document] of this.inFlight) {
        if (document < this.commits) this.inFlight.delete(request);
      }
    });
    page.on("load", () => {
      this.navigating = false;
      this.documents += 1;
    });

    rmSync(options.outputDir, { recursive: true, force: true });
    mkdirSync(this.statesDir, { recursive: true });
  }

  // ── locators ──────────────────────────────────────────────────────────────

  byTestId(testId: string): Locator {
    return this.page.getByTestId(testId);
  }

  byRole(
    role: Parameters<Page["getByRole"]>[0],
    options?: Parameters<Page["getByRole"]>[1],
  ): Locator {
    return this.page.getByRole(role, options);
  }

  byLabel(text: string): Locator {
    return this.page.getByLabel(text);
  }

  byPlaceholder(text: string): Locator {
    return this.page.getByPlaceholder(text);
  }

  byText(text: string | RegExp): Locator {
    return this.page.getByText(text);
  }

  css(selector: string): Locator {
    return this.page.locator(selector);
  }

  // ── time ──────────────────────────────────────────────────────────────────

  /** Hold still for `ms`, capturing frames. */
  async hold(ms: number): Promise<void> {
    const until = this.t + ms / 1000;
    this.pushHold(until);
    await this.advanceTo(until);
  }

  /**
   * Run raw Playwright without capturing or advancing authored time. For
   * setup that should not appear in the clip: seeding cohorts, warming tiles,
   * priming a chat conversation.
   *
   * The page's clock does not move either, however long `fn` takes: time the
   * app needs to finish what `fn` started is what the next `settle()` is for.
   *
   * `options.guide` is what a reader does here, in the author's words, for
   * work the film cannot show: "Paste your JSON into the left editor." The
   * step proxy keeps it from the call's arguments for `controls.json`, as it
   * keeps typed text, so it costs the recording nothing.
   */
  async offCamera<T>(
    fn: (page: Page) => Promise<T>,
    options: OffCameraOptions = {},
  ): Promise<T> {
    void options;
    return fn(this.page);
  }

  /**
   * Wait for the page to stop working. Advances the page's clock but captures
   * nothing, so the wait never reaches the timeline.
   */
  async settle(options: SettleOptions = {}): Promise<void> {
    await this.waitUntilSettled(options);
    // A labelled settle is a beat, and the beat is worth finding again: by
    // frame, for the sheet and for review. The frame after this one, because
    // a settle captures nothing and the first picture of what it waited for is
    // the next frame — which for `open()`, settling before any frame exists,
    // is frame 0.
    if (options.label) {
      this.timeline.marks.push({ frame: this.frame + 1, label: options.label });
    }
    // The next captured frame may differ wholesale from the last one; tell the
    // renderer it may crossfade here instead of cutting hard.
    if (this.frame >= 0 && this.frame !== this.lastSettleFrame) {
      this.timeline.cuts.push(this.frame);
      this.lastSettleFrame = this.frame;
    }
  }

  /**
   * The wait of a settle, without what a settle leaves in the timeline: the
   * mark its label makes, and the cut. `open` waits this way on the page it
   * signs in on, which the clip never shows; the label there only names the
   * wait in the log and in `settles.json`.
   */
  private async waitUntilSettled(options: SettleOptions): Promise<void> {
    const defaults = this.options.config.settle;
    const startedAt = performance.now();
    const wait = (timeoutMs: number | undefined): Promise<SettleReport> =>
      settlePage(
        this.page,
        () => this.inFlight.size + (this.navigating ? 1 : 0),
        {
          quietMs: defaults.quietMs,
          timeoutMs: defaults.timeoutMs,
          yieldMs: defaults.yieldMs,
          ...options,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          hook: options.hook ?? this.defaultHook(),
        },
      );
    // A page that was on its way somewhere when the wait began is a cold open
    // of its own, and gets a cold open's budget: a dev server may have a route
    // to compile.
    const crossing = this.navigating;
    let report = await wait(
      options.timeoutMs ?? (crossing ? this.arrivalBudget : undefined),
    );
    // Held on purpose: on the other side of a navigation this asks the page
    // again, and a report that kept only the second wait would lose the time
    // the page took to arrive, and whether that wait gave up.
    const crossed = report;
    if (this.frame >= 0 && this.documentUnderMouse !== this.documents) {
      // The new document has not been told where the mouse is. Chromium will
      // tell it on a timer of its own, once layout settles, and a hover
      // starting then lands on a frame the clip did not author. So it is told
      // now, and the wait goes on until whatever that started has finished.
      this.documentUnderMouse = this.documents;
      this.lastMouse = null;
      await this.moveMouse(this.cursor);
      const after = await wait(options.timeoutMs);
      report = {
        ...after,
        elapsedMs: crossed.elapsedMs + after.elapsedMs,
        ticks: crossed.ticks + after.ticks,
        timedOut: crossed.timedOut || after.timedOut,
        lastBlocker: crossed.timedOut ? crossed.lastBlocker : after.lastBlocker,
      };
      // However alike two pages are, the next frame is of a different one.
      this.inputPending = true;
    }
    this.timing.settleMs += performance.now() - startedAt;
    this.settleReports.push(report);
    if (report.elapsedMs > 1000) {
      console.log(
        `[recorder] ${report.label} took ${report.elapsedMs}ms (last blocker: ${report.lastBlocker})`,
      );
    }
  }

  private defaultHook(): (() => Promise<boolean>) | undefined {
    const ready = this.options.config.settle.ready;
    if (!ready) return undefined;
    return () => ready(this.page);
  }

  // ── navigation ────────────────────────────────────────────────────────────

  /**
   * Open a path, sign in if the app needs it, wait for the page to be
   * genuinely finished, and capture frame 0.
   *
   * Signing in is the app's own business: how it knows it is signed out, which
   * fields, which button, what counts as done. The config supplies either a
   * saved browser session — in which case there is nothing to do here — or a
   * hook, which is called unconditionally after the navigation and decides for
   * itself whether anything is needed.
   *
   * Beside a replay that is recording or answering, the hook gets a load of
   * the page to itself, and the page is opened a second time for the clip:
   * see `signInBeside`.
   */
  async open(
    path: string,
    options: { settleTimeoutMs?: number } = {},
  ): Promise<void> {
    const url = path.startsWith("http")
      ? path
      : `${this.options.config.baseUrl}${path}`;
    const settleTimeoutMs = options.settleTimeoutMs ?? OPEN_SETTLE_MS;
    const startedAt = performance.now();
    // Signing in beside a replay waits in a settle of its own, counted there.
    const settledBefore = this.timing.settleMs;

    const login = this.options.config.auth?.login;
    const replay = this.options.replay;
    if (login && replay && replay.mode !== "live") {
      const leftAt = await this.signInBeside(replay, url, login, {
        settleTimeoutMs,
      });
      await this.page.goto(leftAt, { waitUntil: "domcontentloaded" });
    } else {
      await this.page.goto(url, { waitUntil: "domcontentloaded" });
      if (login) await this.signIn(login);
    }
    this.timing.openMs +=
      performance.now() - startedAt - (this.timing.settleMs - settledBefore);

    await this.settle({ label: `open ${path}`, timeoutMs: settleTimeoutMs });

    // A clip that opens a second page goes on from where it is. Frame 0 exists,
    // and the clip's time does not start again.
    if (this.frame >= 0) return;
    this.documentUnderMouse = this.documents;

    const framesAt = performance.now();
    await this.moveMouse(this.cursor);
    await this.captureFrame(
      0,
      await this.page.evaluate<FrameProbe>(
        FRAME_PROBE(0, this.cursor[0], this.cursor[1]),
      ),
    );
    this.timing.framesMs += performance.now() - framesAt;
    this.frame = 0;
  }

  /**
   * Run the login hook.
   *
   * Signing in is the one stretch where the page is in someone else's hands
   * and the recorder cannot know what the app is waiting for — a redirect on
   * a timer, a debounced field — so the page's clock runs alongside real
   * time for it, as it would in any browser. Nothing is filmed until the
   * settle after it has had its say.
   */
  private async signIn(login: (page: Page) => Promise<void>): Promise<void> {
    await this.whileTicking(() => login(this.page));
  }

  /**
   * Open `url` and sign in with the replay out of the way, leave the page
   * for an empty one, and say where the hook had left it. The caller opens
   * that address again, and that second load is the one the clip films.
   *
   * A replay keeps a sign-in out of its file by letting everything through
   * for as long as the hook runs (`aside`). But that is a stretch of time,
   * and the page does not stop working for it. What the page asked for as it
   * loaded can reach the recorder after the hook has begun: the test of a
   * sign-in beside a replay failed once in 250 runs that way, and a request
   * made on `DOMContentLoaded` was lost in 40 runs of 40. What the app loads once
   * it is signed in is asked for while the hook still waits for it: with
   * the README's own hook, 39 runs of 40 left the landing page's first
   * request out of the file, so the clip showed that day's live answer. And
   * what a hook sends without waiting arrives after it has returned: such a
   * sign-in was written down, password and all, 40 times of 40. Whose
   * request it is cannot be told from when it arrives, and a request does
   * not say when it was made.
   *
   * So nothing here is told apart. The whole first load is the hook's: the
   * page it finds, the sign-in, and whatever the app loads because of it all
   * go to the app, unrecorded and unserved. Then the page is loaded again
   * with the replay answering, and every request of the page that is filmed
   * is made after the hook is done.
   */
  private async signInBeside(
    replay: NonNullable<SessionOptions["replay"]>,
    url: string,
    login: (page: Page) => Promise<void>,
    options: { settleTimeoutMs: number },
  ): Promise<string> {
    return replay.aside(async () => {
      await this.page.goto(url, { waitUntil: "domcontentloaded" });
      await this.signIn(login);
      // A hook should return signed in, and one that returns with its
      // sign-in still on the way has always worked, because the settle
      // after it waited. Leaving now would cut that sign-in off, so the
      // same wait happens here.
      await this.waitUntilSettled({
        label: "sign in",
        timeoutMs: options.settleTimeoutMs,
      });
      if (this.navigating) throw this.stillOnItsWay(options.settleTimeoutMs);
      // Where the hook left the page, which need not be where `open` went:
      // a clip stays wherever its hook goes.
      const leftAt = this.page.url();
      // The replay goes back to answering when this returns, so by then no
      // request of the first load may still be on its way to the recorder:
      // it would be recorded, or answered from the file, as the clip's own.
      // A page that is still open can ask at any moment. One that has been
      // left cannot, and what it had asked is cancelled or already here.
      // Measured, not assumed: in 900 recordings on a loaded machine, 300
      // of them of pages that send a request as they are left, none arrived
      // after this call returned. The empty page in between also means the
      // second load's own requests all start after that point, the
      // document's included.
      await this.page.goto("about:blank");
      return leftAt;
    });
  }

  // ── pointer ───────────────────────────────────────────────────────────────

  /** Glide to a target without pressing anything. */
  async moveTo(
    target: Locator | Vec2,
    options: { duration?: number } = {},
  ): Promise<void> {
    const point = await this.resolvePoint(target);
    const size = await this.resolveSize(target);
    const segment = planMove(this.cursor, point, this.t, this.rng, {
      targetSize: size,
      duration: options.duration,
    });
    this.timeline.cursor.push(segment);
    await this.advanceTo(segment.t1);
    this.cursor = point;
  }

  /** Move to a target and pause on it, the way a person does before clicking. */
  async hover(
    target: Locator | Vec2,
    options: { dwell?: number; duration?: number } = {},
  ): Promise<void> {
    await this.moveTo(target, { duration: options.duration });
    await this.hold(options.dwell ?? this.motion.hoverDwellMs);
  }

  /**
   * A full click: approach, a short dwell on the target, press, release.
   *
   * Implemented on `page.mouse` rather than `locator.click()`, which would
   * teleport the pointer to the element — the approach *is* the thing being
   * recorded.
   */
  async click(
    target?: Locator | Vec2,
    options: { dwell?: number; modifiers?: Modifier[] } = {},
  ): Promise<void> {
    if (target) await this.moveTo(target);
    const dwell =
      options.dwell ??
      this.motion.clickDwellMinMs +
        this.rng() *
          (this.motion.clickDwellMaxMs - this.motion.clickDwellMinMs);
    this.pushHold(this.t + dwell / 1000);
    await this.advanceTo(this.t + dwell / 1000);

    // Held around the press alone, as a hand holds Shift for a shift-click:
    // a key down during the approach would change what hovering does in
    // some apps, and is not what anyone watching expects.
    for (const modifier of options.modifiers ?? []) {
      await this.page.keyboard.down(modifier);
    }
    await this.pressMouse("down");

    const pressMs =
      this.motion.pressMinMs +
      this.rng() * (this.motion.pressMaxMs - this.motion.pressMinMs);
    this.pushHold(this.t + pressMs / 1000);
    await this.advanceTo(this.t + pressMs / 1000);

    await this.pressMouse("up");
    for (const modifier of options.modifiers ?? []) {
      await this.page.keyboard.up(modifier);
    }
  }

  /**
   * Draw a lasso: press, follow a smoothed closed loop at constant speed,
   * release. `planner` comes from `loop([...])` and is expressed in fractions
   * of the target's box, so the stroke survives a layout change.
   */
  /**
   * Drag across a target, in fractions of its own box.
   *
   * A brush, a slider, a range handle: controls that respond to a stroke and
   * ignore a click. The README promised this method for months before it
   * existed, and the gap was not academic — a date-histogram clip on the
   * first app this recorded clicked a bar to filter by month, which sets a
   * zero-width d3 brush, which *clears* the filter rather than applying one.
   * That clip never showed the thing its caption claimed, and nothing said
   * so: the click lands, the page changes enough for a pixel diff, and the
   * recording looks fine.
   *
   * Fractions rather than pixels for the same reason `lasso` uses them: a
   * stroke authored against a real box survives the next padding change.
   * `{ x1: 0.18, y1: 0.5, x2: 0.36, y2: 0.5 }` drags left-to-right across the
   * middle. Beware the edges — a chart's axis labels live inside its own box,
   * and a drag starting at x 0.08 selects that text instead of the control.
   */
  async drag(
    from: Locator | Vec2,
    to: Locator | Vec2,
    options?: DragOptions,
  ): Promise<void>;
  async drag(
    target: Locator | Rect,
    from: { x: number; y: number },
    to: { x: number; y: number },
    options?: DragOptions,
  ): Promise<void>;
  /**
   * The second form, from one thing to another: a file onto a dropzone, a
   * card onto a column. Told apart by its second argument, which is a
   * locator or a point there and a fraction `{ x, y }` in the first form.
   */
  async drag(
    a: Locator | Rect | Vec2,
    b: Locator | Vec2 | { x: number; y: number },
    c?: { x: number; y: number } | DragOptions,
    d: DragOptions = {},
  ): Promise<void> {
    let start: Vec2;
    let end: Vec2;
    let options: DragOptions;
    const isTarget = (v: unknown): v is Locator | Vec2 =>
      Array.isArray(v) ||
      typeof (v as Locator | null)?.elementHandle === "function";
    if (isTarget(b)) {
      if (isRect(a as Locator | Rect)) {
        throw new TypeError(
          "drag: from one thing to another takes two locators or points; a rect goes with fractions of it.",
        );
      }
      start = await this.resolvePoint(a as Locator | Vec2);
      end = await this.resolvePoint(b);
      options = (c as DragOptions | undefined) ?? {};
    } else {
      const target = a as Locator | Rect;
      const box = isRect(target) ? target : await this.boxOf(target);
      const at = (f: { x: number; y: number }): Vec2 => [
        box.x + box.w * f.x,
        box.y + box.h * f.y,
      ];
      start = at(b);
      end = at(c as { x: number; y: number });
      options = d;
    }

    const durationMs = options.duration ?? this.motion.lassoDurationMs;
    const frames = Math.max(
      2,
      Math.round((durationMs / 1000) * this.options.fps),
    );

    await this.moveTo(start);
    await this.hold(this.motion.hoverDwellMs);

    for (const modifier of options.modifiers ?? []) {
      await this.page.keyboard.down(modifier);
    }

    await this.pressMouse("down");

    // One authored point per frame, as `lasso` does: the stroke advances at
    // exactly the rate the video plays, so the app is never asked to keep up
    // with a drag that outruns its own rendering.
    const frameSeconds = 1 / this.options.fps;
    for (let step = 1; step <= frames; step += 1) {
      const u = step / frames;
      const point: Vec2 = [
        start[0] + (end[0] - start[0]) * u,
        start[1] + (end[1] - start[1]) * u,
      ];
      const previous = this.cursor;
      this.timeline.cursor.push({
        kind: "move",
        t0: this.t,
        t1: this.t + frameSeconds,
        from: previous,
        to: point,
        ctrl: [(previous[0] + point[0]) / 2, (previous[1] + point[1]) / 2],
        ease: "minjerk",
      });
      this.cursor = point;
      await this.advanceTo(this.t + frameSeconds);
    }

    await this.pressMouse("up");

    for (const modifier of options.modifiers ?? []) {
      await this.page.keyboard.up(modifier);
    }
  }

  async lasso(
    target: Locator,
    planner: LoopPlanner,
    options: { duration?: number; modifiers?: ("Shift" | "Alt")[] } = {},
  ): Promise<void> {
    const box = await this.boxOf(target);
    const path = planner(box, this.rng);
    const durationMs = options.duration ?? this.motion.lassoDurationMs;
    const frames = Math.max(
      2,
      Math.round((durationMs / 1000) * this.options.fps),
    );
    const points = resampleByArcLength(path, frames);

    await this.moveTo(points[0]);
    await this.hold(this.motion.hoverDwellMs);

    for (const modifier of options.modifiers ?? []) {
      await this.page.keyboard.down(modifier);
    }

    await this.pressMouse("down");

    // One authored point per frame: the stroke advances exactly as fast as the
    // video does, so it can never outrun what the map has drawn.
    const frameSeconds = 1 / this.options.fps;
    for (const point of points.slice(1)) {
      const from = this.cursor;
      this.timeline.cursor.push({
        kind: "move",
        t0: this.t,
        t1: this.t + frameSeconds,
        from,
        to: point,
        ctrl: [(from[0] + point[0]) / 2, (from[1] + point[1]) / 2],
        ease: "minjerk",
      });
      this.cursor = point;
      await this.advanceTo(this.t + frameSeconds);
    }

    await this.pressMouse("up");

    for (const modifier of options.modifiers ?? []) {
      await this.page.keyboard.up(modifier);
    }
  }

  /**
   * Scroll a pane, or the page, on the clip's clock.
   *
   * There was no way to do this that held still between runs. A wheel turned
   * from `offCamera`, or `scrollIntoView`, hands the motion to the browser,
   * whose smooth scrolling is an animation on the compositor's real clock,
   * so the frames inside it showed the page wherever the machine had got it
   * to, and two recordings of one clip differed there. Here the driver sets
   * the offset itself, one minimum-jerk step a frame, before the frame's tick
   * and its picture, so the same frame shows the same offset every run.
   *
   * The end is clamped to what the element can scroll, and the clamped
   * value is what the timeline records. An element that cannot scroll at
   * all is refused: it is nearly always the wrong element, a wrapper around
   * the one that overflows, and a scroll that silently did nothing would
   * pass every check and show nothing.
   *
   * The cursor holds where it is. A clip that wants this to read as a wheel
   * moves the cursor over the pane first.
   */
  async scroll(
    target: Locator | "page",
    where: ScrollWhere,
    options: ScrollOptions = {},
  ): Promise<void> {
    const ask = scrollAskOf(where);
    const axis = options.axis ?? "y";
    if (axis !== "y" && axis !== "x") {
      throw new TypeError(
        `scroll: \`axis\` is "y" or "x", got ${JSON.stringify(axis)}.`,
      );
    }
    const durationMs = options.duration ?? this.motion.scrollDurationMs;
    if (!(Number.isFinite(durationMs) && durationMs >= 0)) {
      throw new TypeError(
        `scroll: \`duration\` is milliseconds, 0 or more, got ${durationMs}.`,
      );
    }

    // Measured through `boxOf` first, so a target that is not there fails
    // here with the step named, and the box the step is known by is the
    // pane's.
    const rect: Rect =
      target === "page"
        ? {
            x: 0,
            y: 0,
            w: this.options.viewport.width,
            h: this.options.viewport.height,
          }
        : await this.boxOf(target);
    if (ask.kind === "into") await this.boxOf(ask.target);
    const element: ElementHandle<Element> | null =
      target === "page"
        ? (
            await this.page.evaluateHandle(
              () => document.scrollingElement ?? document.documentElement,
            )
          ).asElement()
        : await target.elementHandle();
    const into = ask.kind === "into" ? await ask.target.elementHandle() : null;

    try {
      if (!element || (ask.kind === "into" && !into)) {
        throw new Error(
          `scroll: ${target === "page" ? "the page" : locatorText(target)} left the page as the scroll began.`,
        );
      }
      const geometry = await element.evaluate(measureScroll, {
        axis,
        into,
        block: ask.kind === "into" ? ask.block : "center",
      });
      if (geometry.max <= 0) {
        const name = target === "page" ? "The page" : locatorText(target);
        throw new Error(
          `${name} does not scroll ${axis === "y" ? "vertically" : "horizontally"}: ` +
            "everything in it fits. The element that scrolls is usually one inside " +
            "it, with `overflow: auto`; `versioncam inspect` at this moment shows it.",
        );
      }
      const from = geometry.at;
      const asked =
        ask.kind === "by"
          ? from + ask.px
          : ask.kind === "into"
            ? from + (geometry.offBy ?? 0)
            : ask.to === "top"
              ? 0
              : ask.to === "bottom"
                ? geometry.max
                : ask.to;
      const to = clamp(asked, 0, geometry.max);

      // One step a frame, keyed to the frames themselves: the step for frame
      // f is due at exactly the time `advanceTo` gives frame f, so each frame
      // takes one step, never two and never none. The last step is the end
      // itself, rather than arithmetic that lands a hair beside it.
      const fps = this.options.fps;
      const frames = Math.max(2, Math.round((durationMs / 1000) * fps));
      const t1 = timeAt(this.frame + frames, fps);
      for (let step = 1; step <= frames; step += 1) {
        const offset =
          step === frames ? to : from + (to - from) * minjerk(step / frames);
        this.queue.push({
          t: timeAt(this.frame + step, fps),
          run: async () => {
            await element.evaluate(setScroll, { axis, to: offset });
            // A scrolled pane changes no node, and moves nothing under a
            // cursor parked elsewhere, so the capture gate would see an
            // unchanged page and skip every frame of the scroll. The driver
            // knows it moved the page, as it knows when it pressed a key.
            this.inputPending = true;
            // And what is under the resting cursor just changed. Chromium would
            // re-decide `:hover` on a timer of its own, so a heading's hover
            // fade began a frame earlier in one run than the other (Docusaurus
            // shows a `#` beside each heading, and it was the only thing that
            // differed). Told now, it is decided on this frame, on every run.
            if (this.lastMouse) {
              await this.page.mouse.move(this.lastMouse[0], this.lastMouse[1]);
            }
          },
        });
      }
      (this.timeline.scrolls ??= []).push({
        t0: this.t,
        t1,
        rect,
        axis,
        from,
        to,
      });
      this.pushHold(t1);
      await this.advanceTo(t1);
    } finally {
      await element?.dispose();
      await into?.dispose();
    }
  }

  /**
   * A file window drawn over the page, listing `files`, to select and drag
   * onto the app's dropzone: the upload a clip can film, since the
   * browser's own file dialog is outside the page. See `file-window.ts`.
   *
   * Opening it is a beat, so this waits for its fade, a settle's worth,
   * before it returns. Its rows are locators on what it drew.
   */
  async fileWindow(
    files: StagedFile[],
    options: FileWindowOptions = {},
  ): Promise<FileWindow> {
    const rows = fileRows(files);
    const at = options.at ?? { x: 0.52, y: 0.42 };
    if (!(at.x >= 0 && at.x < 1 && at.y >= 0 && at.y < 1)) {
      throw new TypeError(
        `fileWindow: \`at\` is fractions of the viewport, from 0 to under 1, got ${JSON.stringify(at)}.`,
      );
    }
    await this.page.evaluate(drawFileWindow, {
      rows,
      title: options.title ?? "Files",
      // Kept inside the page, where the window is 480 wide: past the edge,
      // its rows would be out of reach of the cursor that has to drag them.
      left: Math.round(
        Math.min(
          this.options.viewport.width * at.x,
          this.options.viewport.width - 496,
        ),
      ),
      top: Math.round(this.options.viewport.height * at.y),
    });
    this.inputPending = true;
    await this.hold(300);
    const page = this.page;
    return {
      item: (i: number) =>
        page.locator(`#vc-file-window [data-vc-file="${i}"]`),
      close: async () => {
        await page.evaluate(() =>
          (
            window as unknown as { __vcCloseFileWindow?: () => void }
          ).__vcCloseFileWindow?.(),
        );
        await this.hold(250);
      },
    };
  }

  // ── keyboard ──────────────────────────────────────────────────────────────

  /**
   * Type at a human cadence into `target`, clicking it first so the keystrokes
   * have somewhere to land. Without the click the text goes to whatever had
   * focus — usually nothing — and the clip shows an empty field being
   * "typed" into.
   */
  async typeInto(target: Locator, text: string): Promise<void> {
    await this.click(target);
    await this.type(text);
  }

  /** Type at a human cadence. The cursor stays where it is. */
  async type(text: string): Promise<void> {
    // Before the first keystroke, where focus already is: a secret's text
    // never reaches the controls sidecar. Keyed by the step running now,
    // which for typeInto's own typing is the typeInto.
    const steps = this.timeline.steps ?? [];
    const index = String(steps.length - 1);
    const reading = this.options.guide;
    if (reading && steps.length > 0 && (await typingIsSecret(this.page))) {
      this.secretSteps.add(index);
    }
    // A bare `type()` has no locator, so the field it types into is the one
    // with focus: read it as `boxOf` reads a step's target, once, with the
    // same read that changes nothing. typeInto's own typing has its field
    // already.
    if (
      reading &&
      steps.at(-1)?.call === "type" &&
      !this.stepControls[index]?.role
    ) {
      const control = await readControl(this.page.locator("*:focus").last());
      if (control) {
        this.stepControls[index] = { ...this.stepControls[index], ...control };
      }
    }
    const schedule = typingSchedule(text, this.rng);
    const start = this.t;
    for (const [index, char] of [...text].entries()) {
      this.queue.push({
        t: start + schedule[index] / 1000,
        run: async () => {
          await this.page.keyboard.type(char);
          this.inputPending = true;
        },
      });
    }
    const until = start + schedule[schedule.length - 1] / 1000;
    this.pushHold(until);
    await this.advanceTo(until);
    // The last keystroke is due at `until`, and `advanceTo` stops at the frame
    // nearest it — the one before, whenever `until` falls short of the
    // midpoint. Left queued, that keystroke ran after whatever the clip did
    // next: an Enter pressed straight after typing sent the text without its
    // last character, which then began the next message.
    while (this.queue.length > 0 && this.queue[0].t <= until) {
      const keystroke = this.queue.shift();
      if (keystroke) await keystroke.run();
    }
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
    await this.letNavigationStart();
    this.inputPending = true;
  }

  // ── camera, highlight, caption ────────────────────────────────────────────

  /**
   * Each of these starts from wherever the camera is, still or moving, and
   * blends into where it is going over its `duration`: see `cameraTrack`.
   */
  readonly camera = {
    zoom: async (
      target: Locator | Rect,
      scale?: number,
      options: { duration?: number } = {},
    ): Promise<void> => {
      const box = isRect(target) ? target : await this.boxOf(target);
      const rect = zoomRect(box, this.options.viewport, {
        maxScale: scale ?? this.motion.defaultZoom,
        pad: this.motion.zoomPad,
      });
      this.frameCamera(rect, options.duration);
    },
    to: (rect: Rect, options: { duration?: number } = {}): void => {
      this.frameCamera(rect, options.duration);
    },
    reset: (options: { duration?: number } = {}): void => {
      this.frameCamera(
        {
          x: 0,
          y: 0,
          w: this.options.viewport.width,
          h: this.options.viewport.height,
        },
        options.duration,
      );
    },
    /**
     * Follow the cursor at one scale until the next camera write, keeping it
     * inside a dead zone around the frame's centre and the frame inside the
     * page. The options are checked here, so a bad one fails this line.
     */
    follow: (options: FollowOptions = {}): void => {
      const { spec, durationMs } = resolveFollow(options, this.motion);
      this.cameraWrites.push({ t: this.t, kind: "follow", spec, durationMs });
    },
    /** Stop following, and come to rest on the framing the follow was heading for. */
    release: (): void => {
      this.cameraWrites.push({ t: this.t, kind: "release" });
    },
  };

  private frameCamera(rect: Rect, durationMs?: number): void {
    this.cameraWrites.push({
      t: this.t,
      kind: "frame",
      rect,
      durationMs: durationMs ?? this.motion.zoomDurationMs,
    });
  }

  async highlight(
    target: Locator | Rect,
    style: HighlightStyle,
    options: { for?: number } = {},
  ): Promise<void> {
    const rect = isRect(target) ? target : await this.boxOf(target);
    this.timeline.highlights.push({
      t0: this.t,
      t1: this.t + (options.for ?? this.motion.highlightMs) / 1000,
      rect,
      style,
    });
  }

  /**
   * Put a line of text on the clip, from now until the next caption or the end.
   *
   * `from` defaults to the moment it is written, not to zero. Defaulting to
   * zero meant a second caption covered the whole clip on top of the first, so
   * every frame carried both lines drawn over each other — which reads on a
   * contact sheet as ghosted text rather than as a caption bug, and cost a
   * pilot most of a round to diagnose.
   */
  caption(text: string, options: { from?: number; to?: number } = {}): void {
    const t0 = options.from ?? this.t;
    const previous = this.timeline.captions[this.timeline.captions.length - 1];
    // A caption stays up until something replaces it, so writing the next one
    // is what ends the last one. `max` keeps the range well formed when a
    // caption was given an explicit `from` later than this one's.
    if (previous && previous.t1 > t0) {
      previous.t1 = Math.max(previous.t0, t0);
    }
    this.timeline.captions.push({
      t0,
      t1: options.to ?? Number.POSITIVE_INFINITY,
      text,
    });
  }

  // ── internals ─────────────────────────────────────────────────────────────

  private pushHold(until: number): void {
    if (until <= this.t) return;
    this.timeline.cursor.push({
      kind: "hold",
      t0: this.t,
      t1: until,
      at: this.cursor,
    });
  }

  /**
   * Bounded on purpose. `boundingBox()` waits indefinitely by default, so a
   * clip that reaches for a control the app did not render — a button that
   * only appears once something is selected, say — hangs forever with no clue
   * as to which step it was on. Fifteen seconds and a named failure instead.
   */
  private async boxOf(locator: Locator, timeoutMs = 15_000): Promise<Rect> {
    // Measured on the page the clip is on its way to: a box from the old one
    // would send the cursor to where that page had the control, and asking while
    // the page is between documents is held for as long as the server takes.
    await this.arrive();
    if (!(await this.untilVisible(locator, timeoutMs))) {
      throw new Error(await this.whyLocatorFailed(locator, timeoutMs));
    }
    const box = await locator.boundingBox();
    if (!box) {
      throw new Error(
        `Matched ${locatorText(locator)} but it has no box (zero-sized or detached).`,
      );
    }
    const rect = { x: box.x, y: box.y, w: box.width, h: box.height };
    // Kept for the targets sidecar: the first box a step measures is the
    // control it acts on. A step's own later measurements (typeInto clicking
    // the field it already measured) must not replace it.
    const steps = this.timeline.steps ?? [];
    const index = String(steps.length - 1);
    if (steps.length > 0 && !(index in this.stepTargets)) {
      this.stepTargets[index] = rect;
      // And what that control is called, read here and only here, so it is
      // the same element at the same moment as the box: once per step, after
      // the page has arrived, before anything moves. The read writes nothing
      // and spends no page time (see `controls.ts`), which the recordings'
      // hashes before and after it was added are the proof of.
      // Only for a clip that asked for a guide; otherwise the page is asked
      // nothing.
      if (this.options.guide) {
        const control = await readControl(locator);
        // The author's own name for a control the page leaves unnamed,
        // given in the clip with `.describe()`. Playwright keeps it on the
        // locator, so this asks the page nothing.
        const described = locator.description();
        if (control || described) {
          this.stepControls[index] = {
            ...this.stepControls[index],
            ...control,
            ...(described ? { described } : {}),
          };
        }
      }
    }
    return rect;
  }

  /**
   * Wait for a target to be on screen, advancing the page's clock a tick at a
   * time while it is not.
   *
   * The clock is paused, so a target the app shows from its own timer — a menu
   * that opens after a delay, results behind a debounce — would never arrive
   * if this only waited. Ticking as `settle()` does brings it in the same
   * number of ticks every run, and costs nothing in the usual case: a target
   * already on screen is one round trip and no page time at all.
   */
  private async untilVisible(
    locator: Locator,
    timeoutMs: number,
  ): Promise<boolean> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      try {
        if (await locator.isVisible()) return true;
      } catch {
        // Almost always a locator that matched more than one element, which
        // no amount of waiting fixes; the caller says which failure it was.
        return false;
      }
      if (performance.now() > deadline) return false;
      await this.page.clock.runFor(TICK_MS);
      await this.syncTransitions();
      await sleep(TICK_MS);
    }
  }

  /**
   * Move the page's transitions to its clock after a wait moved it, so one
   * that started during the wait is taken over within a tick, rather than
   * left running, and perhaps finishing, on real time until the next frame.
   *
   * Best effort: a wait can straddle a navigation, which destroys the page's
   * context under the call, and the next frame's probe syncs regardless.
   */
  private async syncTransitions(): Promise<void> {
    await this.page.evaluate(SYNC_TRANSITIONS).catch(() => undefined);
  }

  /**
   * Run `fn` with the page's clock ticking alongside real time, the way it
   * runs in a browser nobody is driving.
   *
   * Only for code the recorder hands the page to and cannot see into, and
   * never while a frame is being made: the ticks land wherever the machine's
   * speed puts them, which is exactly what the frames must not depend on.
   */
  private async whileTicking<T>(fn: () => Promise<T>): Promise<T> {
    let done = false;
    const ticking = (async () => {
      while (!done) {
        await sleep(TICK_MS);
        if (done) break;
        // One of the app's timers throwing is the app's business, as it
        // would be in any browser, and not a reason to fail the sign-in it
        // happened during.
        await this.page.clock.runFor(TICK_MS).catch(() => undefined);
        await this.syncTransitions();
      }
    })();
    try {
      return await fn();
    } finally {
      done = true;
      await ticking;
    }
  }

  /**
   * Which kind of locator failure this was.
   *
   * Playwright reports both of them as a rejected wait, and they call for
   * opposite repairs. Nothing matched means the clip reached for something the
   * app never rendered — look at the page again. Several matched is a
   * strict-mode violation: the locator found the text, on more than one
   * element, and the beat is fine as long as the locator names one of them.
   * Saying "nothing matched" for the second sent a pilot hunting a control
   * that was on screen the whole time.
   */
  private async whyLocatorFailed(
    locator: Locator,
    timeoutMs: number,
  ): Promise<string> {
    const when = `at t=${this.t.toFixed(2)}s (frame ${this.frame})`;
    // The count is a second round trip to a page that has just failed one, so
    // a locator that cannot even be counted falls back to the simpler report.
    const count = await locator.count().catch(() => 0);
    if (count > 1) {
      return (
        `Matched ${count} elements with ${locatorText(locator)} ${when}. ` +
        "A locator has to resolve to one. A name matches any part of the text, " +
        "so give `byRole` more of it or `{ exact: true }`, or use a test id."
      );
    }
    return (
      `Nothing matched ${locatorText(locator)} within ${timeoutMs}ms ${when}. ` +
      "The clip expected it to be on screen by this point."
    );
  }

  private async resolvePoint(target: Locator | Vec2): Promise<Vec2> {
    if (isPoint(target)) return target;
    const box = await this.boxOf(target);
    return targetPoint(box, this.rng);
  }

  private async resolveSize(target: Locator | Vec2): Promise<number> {
    if (isPoint(target)) return 24;
    const box = await this.boxOf(target);
    return Math.min(box.w, box.h);
  }

  /**
   * The frame loop. Everything that advances authored time comes through here.
   */
  private async advanceTo(t1: number): Promise<void> {
    const endFrame = frameAt(t1, this.options.fps);
    const frameMs = 1000 / this.options.fps;
    const startedAt = performance.now();
    // A navigation waited out in the loop is a settle, and counted as one.
    const settledBefore = this.timing.settleMs;

    for (let f = this.frame + 1; f <= endFrame; f += 1) {
      const tf = timeAt(f, this.options.fps);

      const position = evalCursor(this.timeline.cursor, tf);
      // First, before anything else is asked of the page: Chromium holds every
      // call to it while a navigation is under way, a tick of the clock included,
      // and a tick that went through on the far side would reach the new page.
      if (this.navigating || this.documentUnderMouse !== this.documents) {
        this.cursor = position;
        await this.arrive();
      }
      await this.moveMouse(position);

      while (this.queue.length > 0 && this.queue[0].t <= tf) {
        const action = this.queue.shift();
        if (action) await action.run();
      }

      await this.page.clock.runFor(frameMs);
      // A response the replay is serving reaches the page in this frame on
      // every run, rather than in whichever frame the disk or the network
      // let it: before the probe, so the picture is taken with it in.
      await this.options.replay?.idle();

      // One round trip, after the input and the tick, because that is the
      // state this frame will be photographed in. It scrubs the page's own CSS
      // animations to this frame's authored time — so a spinner spins at the
      // rate the clip plays rather than the rate the machine ran — moves its
      // transitions to the page's clock, which the tick just advanced, and
      // reads back what decides whether this frame needs a screenshot.
      const probe = await this.probeFrame(tf, position);

      if (this.shouldCapture(f, probe)) {
        await this.captureFrame(f, probe);
      } else {
        this.timeline.frames[f] = this.timeline.frames[f - 1];
        this.timing.skipped += 1;
      }
      this.frame = f;
    }

    this.timing.framesMs +=
      performance.now() - startedAt - (this.timing.settleMs - settledBefore);
    this.t = t1;
    this.cursor = cursorEnd(this.timeline.cursor, this.cursor);
  }

  /**
   * If the page is on its way somewhere, wait until it has arrived.
   *
   * A clip that follows a click with a settle has already waited, and this finds
   * nothing to do. One that holds, reaches for the next control at once, or whose
   * page navigates from a timer of its own gets the same wait here: anything slow
   * happens inside a settle, so the next frame of the video is of the finished
   * page, whatever the server took, on every run.
   *
   * A settle that gives up carries on, and for a slow page that is right. For a
   * page that has not arrived there is nothing to carry on with: every call to
   * it would be held as well, so the clip ends here and says where it was going.
   */
  private get arrivalBudget(): number {
    return (
      this.options.arriveWithinMs ??
      Math.max(OPEN_SETTLE_MS, this.options.config.settle.timeoutMs)
    );
  }

  private async arrive(): Promise<void> {
    // The flag alone would miss a page quick enough to have loaded already.
    if (!this.navigating && this.documentUnderMouse === this.documents) return;
    await this.settle();
    if (this.navigating) throw this.stillOnItsWay(this.arrivalBudget);
  }

  /** What ends a clip whose page never arrived, after a wait of `waitedMs`. */
  private stillOnItsWay(waitedMs: number): Error {
    return new Error(
      `The page was still on its way to ${this.navigatingTo} when the wait ` +
        `gave up after ${waitedMs / 1000} s. ` +
        "The server has not answered, which `.versioncam/webserver.log` may " +
        "say more about.",
    );
  }

  /** Read a frame's probe, through a navigation if one is under way. */
  private async probeFrame(tf: number, position: Vec2): Promise<FrameProbe> {
    for (;;) {
      if (this.navigating || this.documentUnderMouse !== this.documents) {
        this.cursor = position;
        await this.arrive();
      }
      try {
        const budget = this.arrivalBudget;
        const probe = await withinMs(
          this.page.evaluate<FrameProbe>(
            FRAME_PROBE(tf, position[0], position[1]),
          ),
          budget,
        );
        // Not a navigation, or `arrive` would have had it: a page whose main
        // thread has stopped answering. A long task only holds this a while.
        if (probe === null) {
          throw new Error(
            `The page did not answer for ${budget / 1000} s at t=${tf.toFixed(2)}s. ` +
              "Its main thread is busy or stuck.",
          );
        }
        if (!this.navigating) return probe;
      } catch (error) {
        if (!isNavigationError(error)) throw error;
        this.navigating = true;
      }
    }
  }

  /**
   * Give what a press just did the moment it needs to show.
   *
   * A click on a link or Enter in a form starts its navigation a task after the
   * input is acknowledged, and the browser reports the request a moment after
   * that. This only makes sure the session has heard: the round trip has a limit
   * because Chromium holds it for as long as the server takes, and that wait
   * belongs to the settle that comes next, which has a budget and a report. Real
   * time only: the page's clock is paused throughout.
   */
  private async letNavigationStart(): Promise<void> {
    await withinMs(
      this.page.evaluate(() => 0).catch(() => undefined),
      NAVIGATION_HOLD_MS,
    );
    await sleep(NAVIGATION_START_MS);
  }

  /**
   * Does this frame need its own screenshot?
   *
   * Every clause errs towards capturing, because the two mistakes are not
   * equal: capturing a frame that did not change wastes 25 ms, and skipping
   * one that did puts a wrong picture in the video.
   */
  private shouldCapture(frame: number, probe: FrameProbe): boolean {
    if (!this.options.capture.gate) return true;
    const last = this.lastCaptured;
    if (!last) return true;
    // Input landed since the last frame. Its effect may never reach the DOM —
    // a press that only changes `:active` styling never does — so do not ask
    // the probe, just capture.
    if (this.inputPending) {
      this.inputPending = false;
      return true;
    }
    if (probe.mutations !== last.mutations) return true;
    // A scrubbed animation, or a transition on the page's clock, repaints
    // every frame while it runs, touching nothing the other clauses watch.
    // Both are in this count, and the frame a transition finishes on is
    // caught by the previous frame's.
    if (probe.animations > 0 || last.animations > 0) return true;
    // The pointer glyph is drawn in post, so the cursor moving is not a
    // change — the cursor moving onto something else is.
    if (probe.hovered !== last.hovered) return true;
    return (
      frame - this.lastCapturedFrame >= this.options.capture.forceCaptureEvery
    );
  }

  /** Press or release, recording it and flagging the frame as changed. */
  private async pressMouse(kind: "down" | "up"): Promise<void> {
    if (kind === "down") await this.page.mouse.down();
    else {
      await this.page.mouse.up();
      await this.letNavigationStart();
    }
    this.timeline.pointer.push({
      t: this.t,
      kind,
      at: this.cursor,
      button: "left",
    });
    this.inputPending = true;
  }

  /** Move the real pointer, unless it is already there. */
  private async moveMouse(to: Vec2): Promise<void> {
    if (
      this.lastMouse &&
      this.lastMouse[0] === to[0] &&
      this.lastMouse[1] === to[1]
    ) {
      return;
    }
    await this.page.mouse.move(to[0], to[1]);
    this.lastMouse = to;
  }

  private async captureFrame(
    frame: number,
    probe: FrameProbe | null = null,
  ): Promise<void> {
    this.timing.captured += 1;
    const buffer = await this.page.screenshot({
      type: "png",
      scale: this.options.draft ? "css" : "device",
      // Not "hide", although the caret must indeed be hidden.
      //
      // Playwright hides it by injecting a style element before the shot and
      // removing it after — two DOM mutations per screenshot. The capture gate
      // decides whether to take a screenshot by asking whether the DOM changed,
      // so with "hide" every capture guarantees the next frame captures too,
      // and the gate can never skip anything. It reads its own footprint.
      //
      // `FREEZE_CSS` already sets `caret-color: transparent` on everything, as
      // part of putting the page's rendering under the recorder's control, so
      // there is nothing left for this option to do.
      caret: "initial",
      // "allow", emphatically, although this is a recorder of still frames.
      //
      // Playwright's "disabled" is built for a screenshot taken at an
      // arbitrary moment: it cancels an infinite animation to its initial
      // state, shoots, and plays it again. That is the right answer when you
      // have no control over animation time — and the wrong one here, because
      // the recorder does have control. `FREEZE_CSS` has already paused every
      // animation and the driver has already scrubbed it to this frame's
      // authored time, so "disabled" throws that away and photographs a
      // spinner at rotation zero on every frame.
      //
      // It cost more than a dead spinner. Cancelling and replaying around each
      // shot raced the scrub, so the same frame of the same clip came out a
      // few pixels different about one run in three — which is what sent us
      // looking here.
      animations: "allow",
    });
    const hash = createHash("sha1").update(buffer).digest("hex");

    let index = this.stateIndexByHash.get(hash);
    if (index === undefined) {
      index = this.timeline.states.length;
      const name = `${String(index).padStart(4, "0")}.png`;
      writeFileSync(join(this.statesDir, name), buffer);
      this.timeline.states.push(name);
      this.stateIndexByHash.set(hash, index);
    }

    this.timeline.frames[frame] = index;
    this.lastCaptured = probe;
    this.lastCapturedFrame = frame;
  }

  /** What this recording cost in real time. Diagnostics, never content. */
  get cost(): RecordingTiming {
    return { ...this.timing };
  }

  /** Every settle that happened, in order: what each waited for, and for how long. */
  get settles(): SettleReport[] {
    return [...this.settleReports];
  }

  /**
   * How far the clip had got. Meaningless as content — it is where a failure
   * happened, which is the first thing a repair needs and the one thing the
   * script cannot be read to find out.
   */
  get at(): { frame: number; t: number } {
    return { frame: this.frame, t: this.t };
  }

  /**
   * The session as the clip's script sees it.
   *
   * Every call the script makes into the DSL is logged as a step, with the
   * frame it began on. The calls the session makes to itself (`typeInto`'s
   * own click) go through `this` rather than through this view, so they log
   * nothing and a step is always a line of the script. Locator factories
   * build arguments rather than doing anything, and are not steps. Called by
   * `runClip`, never by a clip.
   */
  forClipBody(): RecordingSession {
    const steps = (this.timeline.steps ??= []);
    const view = <T extends object>(target: T, prefix: string): T =>
      new Proxy(target, {
        get: (obj, key) => {
          const value: unknown = Reflect.get(obj, key, obj);
          if (typeof key !== "string") return value;
          if (prefix === "" && key === "camera") {
            return view(value as object, "camera.");
          }
          if (typeof value !== "function" || NOT_A_STEP.test(key)) return value;
          return (...args: unknown[]) => {
            steps.push({ frame: this.frame + 1, call: prefix + key });
            // What the call asked for, for the controls sidecar. Taken here,
            // synchronously, because the arguments exist nowhere else once
            // the call returns, and because some calls (`caption`) are not
            // async and must stay that way.
            const said = argumentsSaid(prefix + key, args);
            if (said) this.stepControls[String(steps.length - 1)] = said;
            return (value as (...a: unknown[]) => unknown).apply(obj, args);
          };
        },
      });
    return view(this, "");
  }

  /**
   * What the run leaves besides its frames: where each step's target was, and
   * the step that is running now (the one that failed, when this is asked
   * after a failure). Called by `runClip`, never by a clip.
   */
  evidence(): {
    targets: Record<string, Rect>;
    controls: Controls;
    step: { index: number; call: string } | null;
  } {
    const steps = this.timeline.steps ?? [];
    const last = steps.at(-1);
    // In step order, and with a secret's text gone: that a secret was typed
    // stays known (`secret`), what was typed does not.
    const controls: Controls = {};
    const indices = Object.keys(this.stepControls).sort(
      (a, b) => Number(a) - Number(b),
    );
    for (const index of indices) {
      // The control first, then what the call said, whatever order the two
      // were learned in: the file is read by people as well.
      const { role, name, label, described, text, key, path, files, guide } =
        this.stepControls[index];
      const secret = this.secretSteps.has(index);
      const entry: StepControl = {
        role,
        name,
        label,
        described,
        text: secret ? undefined : text,
        key,
        path,
        files,
        guide,
      };
      if (secret) entry.secret = true;
      // The fields a step does not have stay undefined, which JSON leaves out.
      controls[index] = entry;
    }
    return {
      targets: { ...this.stepTargets },
      controls,
      step: last ? { index: steps.length - 1, call: last.call } : null,
    };
  }

  /** Write the timeline out. Called by `clip()` once the script has run. */
  finish(): Timeline {
    const startedAt = performance.now();
    this.timeline.durationFrames = this.timeline.frames.length;
    this.timeline.meta.captured = this.timing.captured;
    if (this.options.draft) this.timeline.meta.draft = true;

    // Only now, with the whole cursor track known: a camera that follows the
    // cursor reads ahead of where it is.
    this.timeline.camera = cameraTrack(this.cameraWrites, {
      viewport: this.options.viewport,
      fps: this.options.fps,
      durationFrames: this.timeline.durationFrames,
      cursor: this.timeline.cursor,
      cursorStart: this.cursorStart,
    });

    const finite = this.timeline.durationFrames / this.options.fps;
    for (const caption of this.timeline.captions) {
      if (!Number.isFinite(caption.t1)) caption.t1 = finite;
    }

    // A settle at the very end of a clip has no frame after it. Its mark
    // points at the last frame there is, which is the closest true picture of
    // what it produced — and leaves `review` to notice that the beat ended
    // where the one before it did.
    const lastFrame = Math.max(0, this.timeline.durationFrames - 1);
    for (const mark of this.timeline.marks) {
      if (mark.frame > lastFrame) mark.frame = lastFrame;
    }

    const problems = validateTimeline(this.timeline);
    if (problems.length > 0) {
      throw new Error(
        `Recorded an invalid timeline for ${this.options.clipId}:\n  ${problems.join("\n  ")}`,
      );
    }

    writeFileSync(
      join(this.options.outputDir, "timeline.json"),
      `${JSON.stringify(this.timeline, null, 2)}\n`,
    );
    this.timing.writeMs += performance.now() - startedAt;
    return this.timeline;
  }
}

export { planLoop as loop };
