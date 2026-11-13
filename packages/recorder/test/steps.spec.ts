import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clip, runClip } from "../src/driver/clip.js";
import { launchBrowser } from "../src/driver/launch.js";
import type { RecordingSession } from "../src/driver/session.js";
import { installFixtureRoutes, testConfig } from "./support.js";

/**
 * A recording says what its script did, and which versioncam made it.
 *
 * version.cam's front page plays a clip beside its source and lights the line
 * that is running, and prints the version that recorded it in the colour kept
 * for numbers that can be trusted. Both are only true if the recording
 * carries them: the steps are one per line of the script, never the calls
 * the session makes to itself, and the version is the recorder's own.
 */
test("a recording lists its script's steps, and the version that made it", async () => {
  test.setTimeout(90_000);
  const browser = await launchBrowser();
  try {
    const stepped = clip(
      "stepped",
      { title: "Stepped", viewport: { width: 1000, height: 700 }, seed: 3 },
      async (s: RecordingSession) => {
        await s.offCamera(installFixtureRoutes);
        await s.open("/fields.html");
        s.caption("A city");
        await s.hold(200);
        await s.camera.zoom(s.css("[data-testid=city]"), 1.4);
        await s.typeInto(s.byLabel("City"), "Ljubljana");
        s.camera.reset();
        await s.hold(300);
      },
    );
    const { timeline } = await runClip(browser, testConfig(), stepped);

    // One step per line, in order: typeInto is one step, not also the click
    // it makes, and a locator factory, `css` or `by…`, is an argument, not a
    // step.
    expect(timeline.steps?.map((step) => step.call)).toEqual([
      "offCamera",
      "open",
      "caption",
      "hold",
      "camera.zoom",
      "typeInto",
      "camera.reset",
      "hold",
    ]);

    const [, open, caption, hold, zoom, typeInto, reset, lastHold] =
      timeline.steps ?? [];
    expect(open.frame).toBe(0);
    // Track writes spend no time: they begin on the frame the next line does.
    expect(caption.frame).toBe(hold.frame);
    expect(zoom.frame).toBe(typeInto.frame);
    // Typing spends time, so what follows it begins later.
    expect(reset.frame).toBeGreaterThan(typeInto.frame);
    expect(lastHold.frame).toBe(reset.frame);
    expect(lastHold.frame).toBeLessThan(timeline.durationFrames);

    const { version } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(timeline.meta.recorder).toBe(version);
  } finally {
    await browser.close();
  }
});

test("a recording keeps where each step's target was, beside the timeline", async () => {
  test.setTimeout(90_000);
  const browser = await launchBrowser();
  try {
    const config = testConfig();
    const clicking = clip(
      "targets",
      { title: "Targets", viewport: { width: 1000, height: 700 }, seed: 3 },
      async (s: RecordingSession) => {
        await s.offCamera(installFixtureRoutes);
        await s.open("/fields.html");
        await s.hold(200);
        await s.typeInto(s.byLabel("City"), "Kranj");
        await s.hold(200);
      },
    );
    const { timeline, dir } = await runClip(browser, config, clicking);
    const targets = JSON.parse(
      readFileSync(`${dir}/targets.json`, "utf8"),
    ) as Record<string, { x: number; y: number; w: number; h: number }>;

    // Only the step that used a control has a target, and it is the field
    // typeInto typed into, not the click it made to get there.
    const typing = timeline.steps?.findIndex((s) => s.call === "typeInto");
    expect(Object.keys(targets)).toEqual([String(typing)]);
    const box = targets[String(typing)];
    expect(box.w).toBeGreaterThan(0);
    expect(box.h).toBeGreaterThan(0);
    expect(box.x + box.w).toBeLessThanOrEqual(1000);
    expect(box.y + box.h).toBeLessThanOrEqual(700);
  } finally {
    await browser.close();
  }
});

/**
 * A recording keeps what each step's control is called, and what the call
 * gave it, so a guide can say "Type "Kranj" into **City**" rather than point.
 *
 * The name is the one the page gives the control, read the way a screen
 * reader gets it: a `<label>`'s words for a field, a button's own text. A
 * control with no name gets its role alone, which is what lets a guide say
 * honestly that it cannot name it. A secret is never written down, in a
 * password field or in a plain field whose label says it holds a key: the
 * entry says a secret was typed, and the file does not hold it. And a bare
 * `type()`, which has no locator, is told the field that has focus.
 */
test("a recording keeps what each step's control is called, beside the timeline", async () => {
  test.setTimeout(90_000);
  const browser = await launchBrowser();
  try {
    const secret = "not-written-anywhere";
    const key = "sk-also-not-written";
    const signingIn = clip(
      "controls",
      {
        title: "Controls",
        viewport: { width: 1000, height: 700 },
        seed: 3,
        guide: true,
      },
      async (s: RecordingSession) => {
        await s.offCamera(installFixtureRoutes);
        await s.open("/sign-in.html");
        await s.typeInto(s.byLabel("Email"), "mira@example.com");
        await s.typeInto(s.byLabel("Password"), secret);
        await s.press("Tab");
        await s.type(key);
        await s.click(s.byRole("button", { name: "Sign in" }));
        await s.click(s.byTestId("more"));
        await s.click(s.byTestId("doc"));
        await s.hold(200);
      },
    );
    const { timeline, dir } = await runClip(browser, testConfig(), signingIn);
    const raw = readFileSync(`${dir}/controls.json`, "utf8");
    const controls = JSON.parse(raw) as Record<string, unknown>;

    const calls = timeline.steps?.map((step) => step.call) ?? [];
    expect(calls).toEqual([
      "offCamera",
      "open",
      "typeInto",
      "typeInto",
      "press",
      "type",
      "click",
      "click",
      "click",
      "hold",
    ]);
    // By the step's index, and only the steps that have something to say:
    // not `offCamera`, not `hold`.
    // The words on screen (`label`) beside the accessible name; the icon
    // button shows none.
    expect(controls).toEqual({
      "1": { path: "/sign-in.html" },
      "2": {
        role: "textbox",
        name: "Email",
        label: "Email",
        text: "mira@example.com",
      },
      "3": {
        role: "textbox",
        name: "Password",
        label: "Password",
        secret: true,
      },
      "4": { key: "Tab" },
      "5": { role: "textbox", name: "API key", label: "API key", secret: true },
      "6": { role: "button", name: "Sign in", label: "Sign in" },
      "7": { role: "button" },
    });
    // Step 8 clicked a block of text: no control, and no name.
    expect(controls["8"]).toBeUndefined();
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain(key);
  } finally {
    await browser.close();
  }
});

/**
 * The read is asked for by the clip. A clip without `guide: true` records as
 * 0.8.1 did: the page is asked nothing about its controls and no
 * `controls.json` is written. With it, the frames and the timeline are the
 * same, which is the claim the read rests on.
 */
test("only a clip with guide: true is read, and its frames are the same", async () => {
  test.setTimeout(90_000);
  const browser = await launchBrowser();
  try {
    const signingIn = (guide: boolean) =>
      clip(
        "guide-or-not",
        {
          title: "Guide or not",
          viewport: { width: 1000, height: 700 },
          seed: 3,
          ...(guide ? { guide } : {}),
        },
        async (s: RecordingSession) => {
          await s.offCamera(installFixtureRoutes);
          await s.open("/sign-in.html");
          await s.typeInto(s.byLabel("Email"), "mira@example.com");
          await s.press("Tab");
          await s.type("hunter2");
          await s.click(s.byRole("button", { name: "Sign in" }));
          await s.hold(200);
        },
      );
    // The frame each recording shows, by the bytes of its state, and the
    // timeline without the commit and version it was made by.
    const frames = (dir: string) => {
      const timeline = JSON.parse(
        readFileSync(join(dir, "timeline.json"), "utf8"),
      ) as { states: string[]; frames: number[]; meta: unknown };
      const states = timeline.states.map((name) =>
        readFileSync(join(dir, "states", name)).toString("base64"),
      );
      const { meta: _meta, ...rest } = timeline;
      return {
        timeline: JSON.stringify(rest),
        frames: timeline.frames.map((i) => states[i]),
      };
    };

    const plain = await runClip(browser, testConfig(), signingIn(false));
    const read = await runClip(browser, testConfig(), signingIn(true));
    expect(existsSync(join(plain.dir, "controls.json"))).toBe(false);
    expect(existsSync(join(read.dir, "controls.json"))).toBe(true);
    const [a, b] = [frames(plain.dir), frames(read.dir)];
    expect(b.timeline).toBe(a.timeline);
    expect(b.frames.length).toBe(a.frames.length);
    expect(b.frames.every((frame, i) => frame === a.frames[i])).toBe(true);

    // A clip's options are checked nowhere else, so a typo says so.
    const yes = clip(
      "guide-yes",
      { title: "Yes", guide: "yes" as unknown as boolean },
      async () => undefined,
    );
    await expect(runClip(browser, testConfig(), yes)).rejects.toThrow(
      'Clip "guide-yes": `guide` must be true or false, got "yes".',
    );
  } finally {
    await browser.close();
  }
});

/**
 * What the clip's author says for a guide lands beside the timeline with the
 * rest: a description given with Playwright's `.describe()` for a control the
 * page gives no name, and `offCamera`'s words for work the film cannot show.
 * Neither costs the recording a frame: the off-camera step was already a step.
 */
test("a recording keeps the author's description and off-camera words", async () => {
  test.setTimeout(90_000);
  const browser = await launchBrowser();
  try {
    const described = clip(
      "described",
      {
        title: "Described",
        viewport: { width: 1000, height: 700 },
        seed: 3,
        guide: true,
      },
      async (s: RecordingSession) => {
        await s.offCamera(installFixtureRoutes);
        await s.open("/sign-in.html");
        await s.click(s.byTestId("more").describe("the more button"));
        await s.offCamera(async () => undefined, {
          guide: "Approve the sign-in on your phone.",
        });
        await s.hold(200);
      },
    );
    const { timeline, dir } = await runClip(browser, testConfig(), described);
    expect(timeline.steps?.map((step) => step.call)).toEqual([
      "offCamera",
      "open",
      "click",
      "offCamera",
      "hold",
    ]);
    const controls = JSON.parse(
      readFileSync(join(dir, "controls.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(controls["2"]).toEqual({
      role: "button",
      described: "the more button",
    });
    expect(controls["3"]).toEqual({
      guide: "Approve the sign-in on your phone.",
    });
  } finally {
    await browser.close();
  }
});
