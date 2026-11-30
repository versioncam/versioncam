import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { RequestListener, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { PNG } from "pngjs";
import { launchBrowser } from "../src/driver/launch.js";
import { clip, runClip } from "../src/driver/clip.js";
import type { RecordingSession } from "../src/driver/session.js";
import { installFixtureRoutes, testConfig } from "./support.js";

/**
 * A clip that reaches for something the app does not have must fail by saying
 * so.
 *
 * This is not a nicety. In the prototype a locator wait was unbounded, so a
 * clip written against a control that had been renamed — or, once, one that
 * was never rendered at all — hung indefinitely and surfaced later as an
 * inscrutable timeout with no indication of which step was at fault. An
 * authoring loop cannot repair what it cannot read.
 */
/**
 * A point is `[x, y]`. The object shape a bounding box returns reached
 * Playwright as a locator and failed as "locator.count is not a function" —
 * a real clip hit it — so it is refused with the fix in the message.
 */
test("a point written as { x, y } fails by saying to write [x, y]", async () => {
  test.setTimeout(90_000);
  const browser = await launchBrowser();
  try {
    const config = testConfig();
    const failing = clip(
      "object-point",
      {
        title: "Object point",
        viewport: { width: 1000, height: 700 },
        seed: 1,
      },
      async (s: RecordingSession) => {
        await s.offCamera(installFixtureRoutes);
        await s.open("/buttons.html");
        await s.moveTo({ x: 120, y: 80 } as unknown as [number, number]);
      },
    );

    const error = await runClip(browser, config, failing).then(
      () => null,
      (e: Error) => e,
    );

    expect(error?.message).toContain("A point is [x, y]");
    expect(error?.message).toContain("[120, 80]");
    expect(error?.message).not.toContain("locator.count");
  } finally {
    await browser.close();
  }
});

test("a missing locator fails by name, with the step and the moment", async () => {
  test.setTimeout(90_000);
  const browser = await launchBrowser();
  try {
    const config = testConfig();
    const failing = clip(
      "missing-control",
      { title: "Missing", viewport: { width: 1000, height: 700 }, seed: 1 },
      async (s: RecordingSession) => {
        await s.offCamera(installFixtureRoutes);
        await s.open("/buttons.html");
        await s.hold(200);
        await s.click(s.byTestId("no-such-control"));
      },
    );

    const error = await runClip(browser, config, failing).then(
      () => null,
      (e: Error) => e,
    );

    expect(error).not.toBeNull();
    expect(error?.message).toContain("Nothing matched");
    expect(error?.message).toContain("no-such-control");
    // And where it gave up, so a repair knows which beat to look at.
    expect(error?.message).toMatch(/frame \d+/);
    // Every script of this page loaded, so none is named.
    expect(error?.message).not.toContain("didn't load");

    // The evidence outlives the browser. The context closes as this returns,
    // and a message alone cannot say whether the control was absent, covered,
    // scrolled away or never reached — so the page as it stood is written out
    // before anything is torn down.
    const dir = join(config.recordingsDir, "missing-control");
    const failure = JSON.parse(
      readFileSync(join(dir, "failure.json"), "utf8"),
    ) as {
      message: string;
      frame: number;
      t: number;
      step: { index: number; call: string } | null;
    };
    expect(failure.message).toBe(error?.message);
    expect(failure.frame).toBeGreaterThanOrEqual(0);
    expect(failure.t).toBeGreaterThan(0);
    // The line of the script it stopped at: offCamera, open, hold, click.
    expect(failure.step).toEqual({ index: 3, call: "click" });

    // A real picture of the page, at the scale this recording captures in.
    const shot = PNG.sync.read(readFileSync(join(dir, "failure.png")));
    expect(shot.width).toBe(config.viewport.width * config.dpr);
    expect(shot.height).toBe(config.viewport.height * config.dpr);

    // And the waits that did work, which is how a timeout gets diagnosed.
    expect(existsSync(join(dir, "settles.json"))).toBe(true);
  } finally {
    await browser.close();
  }
});

/**
 * A locator the clip described with `.describe()` prints as its description
 * alone in Playwright, which is the right name for a guide and the wrong one
 * for a failure: whoever fixes the clip needs the selector that matched
 * nothing. The message gives both.
 */
test("a failure names a described locator by its selector as well", async () => {
  test.setTimeout(60_000);
  const browser = await launchBrowser();
  try {
    const failing = clip(
      "missing-described",
      { title: "Missing", viewport: { width: 1000, height: 700 }, seed: 1 },
      async (s: RecordingSession) => {
        await s.offCamera(installFixtureRoutes);
        await s.open("/buttons.html");
        await s.click(
          s.byTestId("no-such-control").describe("the gone button"),
        );
      },
    );
    const error = await runClip(browser, testConfig(), failing).then(
      () => null,
      (e: Error) => e,
    );
    expect(error?.message).toContain(
      `Nothing matched getByTestId('no-such-control'), described as "the gone button"`,
    );
  } finally {
    await browser.close();
  }
});

/**
 * The other locator failure, which used to be reported as this one.
 *
 * A pilot's `byText("Nairobi")` matched a table cell and a status line, and
 * Playwright's strict-mode violation reached the author as "Nothing matched" —
 * so it went looking for a control that had been on screen all along. The two
 * failures call for opposite repairs and must therefore read differently.
 */
test("a locator matching several elements says so, and how to narrow it", async () => {
  test.setTimeout(90_000);
  const browser = await launchBrowser();
  try {
    const ambiguous = clip(
      "ambiguous-text",
      { title: "Ambiguous", viewport: { width: 1000, height: 700 }, seed: 1 },
      async (s: RecordingSession) => {
        await s.offCamera(installFixtureRoutes);
        await s.open("/duplicate-text.html");
        await s.hold(200);
        await s.click(s.byText("Nairobi"));
      },
    );

    const error = await runClip(browser, testConfig(), ambiguous).then(
      () => null,
      (e: Error) => e,
    );

    expect(error).not.toBeNull();
    expect(error?.message).toContain("Matched 2 elements");
    expect(error?.message).not.toContain("Nothing matched");
    // The remedy, named: without it the count alone reads as a page problem.
    expect(error?.message).toContain("byRole");
    expect(error?.message).toContain("test id");
    expect(error?.message).toMatch(/frame \d+/);
  } finally {
    await browser.close();
  }
});

/** A real server, for what a route cannot fake: a socket that refuses. */
async function serving(
  handle: RequestListener,
): Promise<{ server: Server; origin: string }> {
  const server = createServer(handle);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  return { server, origin: `http://127.0.0.1:${port}` };
}

/**
 * The page answers 200 and its module answers 500. That is what Vite serves
 * when the `tsconfig.json` it reads extends a file that is not there: none of
 * the app's code runs, nothing is thrown, and the clip fails on the first thing
 * it looks for, with a picture of an empty page. The failure has to name the
 * script, or the empty page is all anyone has to go on.
 */
test("a page whose script answered 500 fails by naming the script and its status", async () => {
  test.setTimeout(90_000);
  const { server, origin } = await serving((request, response) => {
    if (request.url === "/src/main.ts") {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(
        "[TSCONFIG_ERROR] Failed to load tsconfig '../../tsconfig.base.json'",
      );
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(
      '<!doctype html><div id="app"></div>' +
        '<script type="module" src="/src/main.ts"></script>',
    );
  });
  const browser = await launchBrowser();
  try {
    const config = testConfig({ baseUrl: origin });
    const failing = clip(
      "script-500",
      { title: "Script 500", viewport: { width: 1000, height: 700 }, seed: 1 },
      async (s: RecordingSession) => {
        await s.open("/");
        await s.click(s.byTestId("shipment-13"));
      },
    );
    const notStarted =
      "versioncam didn't start the app. Process 7 (node) was already serving " +
      `${origin}.`;

    const error = await runClip(browser, config, failing, {
      notStarted,
    }).then(
      () => null,
      (e: Error) => e,
    );

    expect(error?.message).toContain("Nothing matched");
    expect(error?.message).toContain(
      `A script of the page didn't load during "script-500": ` +
        `${origin}/src/main.ts answered HTTP 500, so the code in it never ran. ` +
        "Open the address in a browser to see what the server says.",
    );
    // Whose app it was comes last, as a doubt about everything before it.
    expect(error?.message.endsWith(`\n\n${notStarted}`)).toBe(true);
    // And the message is the one written down for `check --report` and the
    // cloud, not only the one printed.
    const failure = JSON.parse(
      readFileSync(
        join(config.recordingsDir, "script-500", "failure.json"),
        "utf8",
      ),
    ) as { message: string };
    expect(failure.message).toBe(error?.message);
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test("scripts that did not load at all are named with the browser's reason", async () => {
  test.setTimeout(60_000);
  // A port that refuses: taken from the kernel, then given back.
  const { server: gone, origin: refused } = await serving(() => undefined);
  await new Promise<void>((done) => gone.close(() => done()));
  const { server, origin } = await serving((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(
      "<!doctype html><p>A page</p>" +
        `<script src="${refused}/vendor.js"></script>` +
        `<script src="${refused}/app.js"></script>`,
    );
  });
  const browser = await launchBrowser();
  try {
    const failing = clip(
      "script-refused",
      { title: "Refused", viewport: { width: 1000, height: 700 }, seed: 1 },
      async (s: RecordingSession) => {
        await s.open("/");
        // Any failure of the body carries it, not only a locator's.
        throw new Error("The clip stopped here.");
      },
    );

    const error = await runClip(
      browser,
      testConfig({ baseUrl: origin }),
      failing,
    ).then(
      () => null,
      (e: Error) => e,
    );

    expect(error?.message).toContain("The clip stopped here.");
    expect(error?.message).toContain(
      `2 scripts of the page didn't load during "script-refused": `,
    );
    expect(error?.message).toContain(
      `${refused}/vendor.js didn't load (net::ERR_CONNECTION_REFUSED)`,
    );
    expect(error?.message).toContain(
      `${refused}/app.js didn't load (net::ERR_CONNECTION_REFUSED)`,
    );
    expect(error?.message).toContain(
      "so the code in them never ran. Open each address in a browser",
    );
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

/**
 * A clip can pass with none of the app's code running: one that types into a
 * field the HTML already has never asks for anything the script would have
 * drawn. Its video is of a broken page, so the app's own script is named
 * beside it. Another site's is not, because a runner without network fails
 * one of those on every run.
 */
test("a clip that passes says which of the app's own scripts didn't load", async () => {
  test.setTimeout(60_000);
  const { server: gone, origin: refused } = await serving(() => undefined);
  await new Promise<void>((done) => gone.close(() => done()));
  const { server, origin } = await serving((request, response) => {
    if (request.url === "/src/main.ts") {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end("Internal server error");
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(
      '<!doctype html><input data-testid="filter">' +
        `<script src="${refused}/analytics.js"></script>` +
        '<script type="module" src="/src/main.ts"></script>',
    );
  });
  const browser = await launchBrowser();
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
  try {
    await runClip(
      browser,
      testConfig({ baseUrl: origin }),
      clip(
        "script-500-passing",
        { title: "Passing", viewport: { width: 1000, height: 700 }, seed: 1 },
        async (s: RecordingSession) => {
          await s.open("/");
          await s.typeInto(s.byTestId("filter"), "berg");
        },
      ),
    );
    const said = warned.join("\n");
    expect(said).toContain(
      `A script of the page didn't load during "script-500-passing": ` +
        `${origin}/src/main.ts answered HTTP 500, so the code in it never ran.`,
    );
    expect(said).toContain("The clip went on.");
    expect(said).not.toContain("analytics.js");
  } finally {
    console.warn = warn;
    await browser.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
