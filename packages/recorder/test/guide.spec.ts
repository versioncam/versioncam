import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  createReadStream,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import { clip, runClip } from "../src/driver/clip.js";
import { launchBrowser } from "../src/driver/launch.js";
import type { RecordingSession } from "../src/driver/session.js";
import { renderRecording } from "../src/render/render.js";
import type { Guide } from "../src/guide/model.js";
import { playerPage } from "../src/guide/player.js";
import { readTrack, trackRenderOf } from "../src/guide/track.js";
import { writeGuide } from "../src/guide/write.js";
import type { ResolvedConfig } from "../src/config.js";
import { installFixtureRoutes, testConfig } from "./support.js";

/**
 * A guide's page in a real browser, built from a real recording of a clip
 * that does what a reader does: fills a field, presses a key, types where
 * focus is, and clicks.
 *
 * Try it stops at every one of those, not only where the pointer goes down,
 * and "Step n of N" never skips. A key's stop has no mark: it says the key,
 * drawn as a key cap, and the key itself goes on, as Next does. And the page
 * is as tall when it opens as once its pictures have loaded, so it does not
 * grow under a reader who is already scrolling.
 *
 * Over HTTP, because a guide is hosted, and a film can only be sought from a
 * server that answers ranges.
 */

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".png": "image/png",
};

function serve(root: string): Promise<Server> {
  const server = createServer((req, res) => {
    const path = normalize(
      new URL(req.url ?? "/", "http://x").pathname,
    ).replace(/^(\.\.[/\\])+/, "");
    const file = join(root, path === "/" ? "preview.html" : path);
    let size: number;
    try {
      size = statSync(file).size;
    } catch {
      res.writeHead(404).end();
      return;
    }
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
    if (!range) {
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": size,
        "Accept-Ranges": "bytes",
      });
      createReadStream(file).pipe(res);
      return;
    }
    const start = range[1] ? Number(range[1]) : size - Number(range[2]);
    const end = range[1] && range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, {
      "Content-Type": type,
      "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
    });
    createReadStream(file, { start, end }).pipe(res);
  });
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () => done(server)),
  );
}

const signingIn = clip(
  "sign-in-guide",
  {
    title: "Sign in",
    viewport: { width: 1000, height: 700 },
    seed: 3,
    guide: true,
  },
  async (s: RecordingSession) => {
    await s.offCamera(installFixtureRoutes);
    await s.open("/sign-in.html");
    await s.typeInto(s.byLabel("Email"), "mira@example.com");
    await s.press("Tab");
    await s.type("not-a-real-password");
    await s.click(s.byRole("button", { name: "Sign in" }));
    await s.hold(600);
  },
);

let server: Server;
let origin: string;
let config: ResolvedConfig;
let out: string;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  config = testConfig();
  const browser = await launchBrowser();
  try {
    await runClip(browser, config, signingIn);
    await renderRecording(browser, config, signingIn.id);
  } finally {
    await browser.close();
  }
  ({ out } = await writeGuide(config, signingIn.id));
  // The player as `guide` writes it carries the mp4, which the Chromium
  // these tests drive does not play; the same player around the WebM does.
  const track = JSON.parse(
    readFileSync(join(out, "guide.json"), "utf8"),
  ) as Guide;
  writeFileSync(
    join(out, "player-webm.html"),
    playerPage(track, {
      film: `data:video/webm;base64,${readFileSync(join(out, "film.webm")).toString("base64")}`,
      type: "video/webm",
    }),
  );
  server = await serve(out);
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(() => {
  server?.close();
});

// A publish from CI has the recording and no film, so the track it sends is
// built from the recording and the config alone. It is the track the author
// previewed: the `guide.json` written after the render, but for the pixel
// hash of each step's picture (`look`), which needs the pictures.
test("the track built without a film is the guide's own", () => {
  const written = JSON.parse(readFileSync(join(out, "guide.json"), "utf8")) as {
    steps: { look?: string; crop?: string }[];
  };
  for (const step of written.steps) {
    // Only a step with a picture has a pixel hash.
    if (step.crop) expect(step.look).toMatch(/^[0-9a-f]{16}$/);
    delete step.look;
  }
  const built = readTrack(
    join(config.recordingsDir, signingIn.id),
    trackRenderOf(config),
  );
  expect(built).toEqual(written);
});

const paused = (page: Page) =>
  page.locator("#film").evaluate((v: HTMLVideoElement) => v.paused);

test("Try it stops at every step, and a key's own key goes on", async ({
  page,
}) => {
  await page.goto(`${origin}/`);
  await expect(page.locator(".step .sentence")).toHaveText([
    'Type "mira@example.com" into Email.',
    "Press Tab.",
    "Type your Password.",
    "Click Sign in.",
  ]);
  await expect(page.locator(".step .sentence kbd")).toHaveText(["Tab"]);
  await expect(page.locator("#segments span")).toHaveCount(4);

  await page.getByRole("button", { name: "Try it", exact: true }).click();
  const mark = page.getByRole("button", { name: "Press this" });
  const next = page.getByRole("button", { name: "Next", exact: true });

  // 1: a field to fill, pointed at by the mark.
  await expect(page.locator("#progress")).toHaveText("Step 1 of 4");
  await expect(mark).toBeVisible();
  expect(await paused(page)).toBe(true);
  await mark.click();

  // 2: a key. No mark; the key as a cap, and the key itself goes on.
  await expect(page.locator("#progress")).toHaveText("Step 2 of 4");
  await expect(mark).toBeHidden();
  await expect(page.locator("#say kbd")).toHaveText("Tab");
  await expect(page.locator("#hint")).toContainText("Tab");
  expect(await paused(page)).toBe(true);
  await page.keyboard.press("Tab");

  // 3: typing where focus already is: words and Next.
  await expect(page.locator("#progress")).toHaveText("Step 3 of 4");
  await expect(mark).toBeHidden();
  await expect(page.locator("#say")).toHaveText("Type your Password.");
  expect(await paused(page)).toBe(true);
  await next.click();

  // 4: the button, with the mark again.
  await expect(page.locator("#progress")).toHaveText("Step 4 of 4");
  await expect(mark).toBeVisible();
  await mark.click();

  await expect(page.locator("#progress")).toHaveText("Done");
  await expect(next).toBeDisabled();
  await expect(page.locator("#segments span.done")).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Try it again" })).toBeVisible({
    timeout: 15_000,
  });
});

// Going on and at once on again plays the film and pauses it before the
// play has started, and the browser rejects that play. Nothing breaks, but an
// uncaught rejection is an error in every console the guide is embedded in.
// A film that is ready starts at once, so the play has to begin while the
// film is still seeking to a stop: four presses in one task go on, jump to
// the next stop, go on from it mid-seek, and jump again.
test("a double press in Try it leaves no error behind", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(`${origin}/`);
  await page.getByRole("button", { name: "Try it", exact: true }).click();
  await expect(page.locator("#progress")).toHaveText("Step 1 of 4");
  await page.evaluate(() => {
    for (let i = 0; i < 4; i += 1) {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    }
  });
  await expect(page.locator("#progress")).toHaveText("Step 3 of 4");
  // A moment for a rejection to surface.
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});

// With reduced motion asked for, Try it goes from stop to stop as still
// frames: each control marked, and the frame after a step shows what it did.
// The film itself never plays.
test("with reduced motion, Try it goes from still to still", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const seen = { played: false };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const watch = () => {
      const film = document.getElementById("film") as HTMLVideoElement | null;
      if (film && !film.paused) seen.played = true;
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
  await page.goto(`${origin}/`);
  const guide = JSON.parse(
    (await page.locator("#guide").textContent()) ?? "{}",
  ) as { fps: number; steps: { t: number; press?: number }[] };
  const stopAt = (step: { t: number; press?: number }) =>
    Math.max(
      0,
      Math.floor((step.press ?? step.t) * guide.fps + 1e-6) / guide.fps -
        1 / guide.fps,
    );
  const time = () =>
    page.locator("#film").evaluate((v: HTMLVideoElement) => v.currentTime);

  await page.getByRole("button", { name: "Try it", exact: true }).click();
  const mark = page.getByRole("button", { name: "Press this" });
  const next = page.getByRole("button", { name: "Next", exact: true });
  for (const [i, go] of ["mark", "Tab", "next", "mark"].entries()) {
    await expect(page.locator("#progress")).toHaveText(`Step ${i + 1} of 4`);
    expect(await time()).toBeCloseTo(stopAt(guide.steps[i]), 3);
    if (go === "mark") await mark.click();
    else if (go === "next") await next.click();
    else await page.keyboard.press(go);
  }
  await expect(page.locator("#progress")).toHaveText("Done");
  await expect(
    page.getByRole("button", { name: "Try it again" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __seen: { played: boolean } }).__seen.played,
    ),
  ).toBe(false);
});

for (const width of [375, 1440]) {
  test(`the page is as tall before its pictures load as after, at ${width} pixels`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    // Hold every picture until the page has been measured without them.
    const held: (() => Promise<void>)[] = [];
    await page.route("**/*.png", (route) => {
      held.push(() => route.continue());
    });
    await page.goto(`${origin}/`);
    const height = () =>
      page.evaluate(() => document.documentElement.scrollHeight);
    const before = await height();
    // Released before the route goes, since removing it lets them through.
    for (const release of held) await release();
    await page.unroute("**/*.png");
    // Every picture in, the lazy ones too.
    await page.evaluate(() => {
      for (const img of document.images) img.loading = "eager";
    });
    await page.waitForFunction(() =>
      [...document.images].every((img) => img.complete && img.naturalWidth > 0),
    );
    expect(await page.locator("img").count()).toBeGreaterThan(0);
    expect(await height()).toBe(before);
  });
}

// The player: the film alone unless stepping is asked for, as any embed.
test("the player plays like a video unless stepping is asked for", async ({
  page,
}) => {
  await page.goto(`${origin}/player-webm.html`);
  await expect(page.locator("#bar")).toBeHidden();
  expect(
    await page.locator("#film").evaluate((v: HTMLVideoElement) => v.controls),
  ).toBe(true);
  await expect(page.getByRole("button", { name: "Do this step" })).toBeHidden();
});

test("with ?mode=steps the player stops at every step, with the bar under the film", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/player-webm.html?mode=steps`);
  const mark = page.getByRole("button", { name: "Do this step" });
  const next = page.getByRole("button", { name: "Next", exact: true });
  await expect(page.locator("#bar")).toBeVisible();
  // The hosted player's bar: Next, the switch under it, and where the file
  // came from beside the count.
  await expect(next).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play as a video", exact: true }),
  ).toBeVisible();
  await expect(page.locator("#bar .line")).toHaveText(
    /^Recorded (from commit [0-9a-f]{7} )?by versioncam \S+$/,
  );
  for (const [i, go] of ["mark", "Tab", "next", "mark"].entries()) {
    await expect(page.locator("#progress")).toHaveText(`Step ${i + 1} of 4`);
    expect(await paused(page)).toBe(true);
    if (go === "mark") await mark.click();
    else if (go === "next") await next.click();
    else await page.keyboard.press(go);
  }
  await expect(page.locator("#progress")).toHaveText("Done");
  await expect(
    page.getByRole("button", { name: "Step through again" }),
  ).toBeVisible({ timeout: 15_000 });
  // The bar takes its own room: it never covers the film.
  const film = await page.locator("#stage").boundingBox();
  const bar = await page.locator("#bar").boundingBox();
  expect((film?.y ?? 0) + (film?.height ?? 0)).toBeLessThanOrEqual(
    (bar?.y ?? 0) + 0.5,
  );
  expect(errors).toEqual([]);
});

test("the switch plays the film from its start, and steps again from the first step", async ({
  page,
}) => {
  await page.goto(`${origin}/player-webm.html?mode=steps`);
  await expect(page.locator("#progress")).toHaveText("Step 1 of 4");
  await page
    .getByRole("button", { name: "Play as a video", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Next", exact: true }),
  ).toBeHidden();
  await expect
    .poll(() =>
      page.locator("#film").evaluate((v: HTMLVideoElement) => v.currentTime),
    )
    .toBeGreaterThan(2.5);
  // Playing, the bar says the step the film is at.
  await expect(page.locator("#progress")).toHaveText(/^Step [1-4] of 4$/);
  await page.getByRole("button", { name: "Step through", exact: true }).click();
  // As version.cam's player does: from the first step, still.
  await expect(page.locator("#progress")).toHaveText("Step 1 of 4");
  expect(await paused(page)).toBe(true);
});

test("a fast double press in the player leaves no error behind", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(`${origin}/player-webm.html?mode=steps`);
  await expect(page.locator("#progress")).toHaveText("Step 1 of 4");
  // As for the preview: the play has to begin while the film is seeking.
  await page.evaluate(() => {
    for (let i = 0; i < 4; i += 1) {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    }
  });
  await expect(page.locator("#progress")).toHaveText("Step 3 of 4");
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});

test("with reduced motion, the player steps from still to still", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const seen = { played: false };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const watch = () => {
      const film = document.getElementById("film") as HTMLVideoElement | null;
      if (film && !film.paused) seen.played = true;
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
  await page.goto(`${origin}/player-webm.html?mode=steps`);
  const mark = page.getByRole("button", { name: "Do this step" });
  const next = page.getByRole("button", { name: "Next", exact: true });
  for (const [i, go] of ["mark", "Tab", "next", "mark"].entries()) {
    await expect(page.locator("#progress")).toHaveText(`Step ${i + 1} of 4`);
    if (go === "mark") await mark.click();
    else if (go === "next") await next.click();
    else await page.keyboard.press(go);
  }
  await expect(
    page.getByRole("button", { name: "Step through again" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __seen: { played: boolean } }).__seen.played,
    ),
  ).toBe(false);
});

test("on a touch screen the player says tap, and mentions no keyboard", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/player-webm.html?mode=steps`);
    await expect(page.locator("#hint")).toHaveText("Tap the mark, or Next.");
    await page.getByRole("button", { name: "Do this step" }).tap();
    await expect(page.locator("#progress")).toHaveText("Step 2 of 4");
    await expect(page.locator("#hint")).toHaveText("Tap Next.");
  } finally {
    await context.close();
  }
});

// A plain iframe of fixed size: the film is drawn smaller to leave the bar
// its room, and nothing scrolls.
test("in a small fixed frame the player draws the film smaller for the bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 360 });
  await page.goto(`${origin}/player-webm.html?mode=steps`);
  await expect(page.locator("#progress")).toHaveText("Step 1 of 4");
  const film = await page.locator("#stage").boundingBox();
  const bar = await page.locator("#bar").boundingBox();
  expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual(360.5);
  expect((film?.y ?? 0) + (film?.height ?? 0)).toBeLessThanOrEqual(
    (bar?.y ?? 0) + 0.5,
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollHeight),
  ).toBeLessThanOrEqual(360);
});
