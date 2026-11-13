import { afterEach, describe, expect, it, vi } from "vitest";
import { outputSize, renderConfigOf, resolveConfig } from "./config.js";

const ROOT = "/tmp/app";

describe("resolveConfig", () => {
  it("fills the defaults an app should not have to state", () => {
    const c = resolveConfig({ baseUrl: "http://localhost:3000/" }, ROOT);

    expect(c.baseUrl).toBe("http://localhost:3000");
    expect(c.viewport).toEqual({ width: 1440, height: 900 });
    expect(c.dpr).toBe(2);
    expect(c.fps).toBe(60);
    expect(c.clips).toEqual(["demos/**/*.clip.ts"]);
    expect(c.settle.quietMs).toBe(150);
    expect(c.settle.ready).toBeNull();
    expect(c.auth).toBeNull();
    expect(c.scenes).toBeNull();
    // Presentation is off: the product records the product.
    expect(c.theme.presentation).toBeNull();
  });

  it("plays transitions unless told to zero them, and says so when the value is wrong", () => {
    const at = (transitions?: unknown) =>
      resolveConfig(
        { baseUrl: "http://x", capture: { transitions } } as Parameters<
          typeof resolveConfig
        >[0],
        ROOT,
      ).capture.transitions;
    expect(resolveConfig({ baseUrl: "http://x" }, ROOT).capture).toEqual({
      gate: true,
      forceCaptureEvery: 30,
      transitions: "play",
      controls: true,
    });
    expect(at("zero")).toBe("zero");
    expect(at("play")).toBe("play");
    expect(() => at("Zero")).toThrow(
      '`capture.transitions` must be "play" or "zero", got "Zero"',
    );
    expect(() => at(false)).toThrow(/`capture.transitions`/);
  });

  it("reads control names unless told not to, and says so when the value is wrong", () => {
    const at = (controls?: unknown) =>
      resolveConfig(
        { baseUrl: "http://x", capture: { controls } } as Parameters<
          typeof resolveConfig
        >[0],
        ROOT,
      ).capture.controls;
    expect(at()).toBe(true);
    expect(at(false)).toBe(false);
    expect(at(true)).toBe(true);
    expect(() => at("off")).toThrow(
      '`capture.controls` must be true or false, got "off"',
    );
  });

  it("puts everything it writes under one ignorable directory", () => {
    const c = resolveConfig({ baseUrl: "http://x" }, ROOT);
    expect(c.outDir).toBe("/tmp/app/.versioncam");
    expect(c.recordingsDir).toBe("/tmp/app/.versioncam/recordings");
    expect(c.outputDir).toBe("/tmp/app/.versioncam/out");
    expect(c.cacheDir).toBe("/tmp/app/.versioncam/.cache");
  });

  it("resolves relative paths against the config's own directory", () => {
    const c = resolveConfig(
      { baseUrl: "http://x", scenes: "demos/scenes/index.ts" },
      ROOT,
    );
    expect(c.scenes).toBe("/tmp/app/demos/scenes/index.ts");
  });

  it("keeps absolute paths absolute", () => {
    const c = resolveConfig(
      { baseUrl: "http://x", outDir: "/var/tmp/d" },
      ROOT,
    );
    expect(c.outDir).toBe("/var/tmp/d");
  });

  it("names the field it rejected", () => {
    expect(() => resolveConfig({ baseUrl: "" }, ROOT)).toThrow(/`baseUrl`/);
    expect(() => resolveConfig({ baseUrl: "http://x", dpr: 4 }, ROOT)).toThrow(
      /`dpr`/,
    );
    expect(() => resolveConfig({ baseUrl: "http://x", fps: 5 }, ROOT)).toThrow(
      /`fps`/,
    );
    expect(() =>
      resolveConfig(
        { baseUrl: "http://x", viewport: { width: 0, height: 900 } },
        ROOT,
      ),
    ).toThrow(/`viewport.width`/);
    expect(() =>
      resolveConfig(
        {
          baseUrl: "http://x",
          theme: { presentation: { padding: 0.9 } },
        },
        ROOT,
      ),
    ).toThrow(/`theme.presentation.padding`/);
  });

  it("rejects an auth block that is both shapes or neither", () => {
    expect(() =>
      resolveConfig(
        {
          baseUrl: "http://x",
          auth: {
            storageState: "a.json",
            login: async () => {},
          } as never,
        },
        ROOT,
      ),
    ).toThrow(/`auth`/);
    expect(() =>
      resolveConfig({ baseUrl: "http://x", auth: {} as never }, ROOT),
    ).toThrow(/`auth`/);
  });

  it("merges motion overrides over the defaults", () => {
    const c = resolveConfig(
      { baseUrl: "http://x", motion: { zoomDurationMs: 2000 } },
      ROOT,
    );
    expect(c.motion.zoomDurationMs).toBe(2000);
    expect(c.motion.crossfadeFrames).toBe(6);
  });

  it("gives a scroll 700 ms unless told otherwise, and refuses a length it cannot use", () => {
    expect(
      resolveConfig({ baseUrl: "http://x" }, ROOT).motion.scrollDurationMs,
    ).toBe(700);
    expect(
      resolveConfig(
        { baseUrl: "http://x", motion: { scrollDurationMs: 0 } },
        ROOT,
      ).motion.scrollDurationMs,
    ).toBe(0);
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "500"]) {
      expect(() =>
        resolveConfig(
          { baseUrl: "http://x", motion: { scrollDurationMs: bad as number } },
          ROOT,
        ),
      ).toThrow(/`motion.scrollDurationMs` must be milliseconds, 0 or more/);
    }
  });
});

describe("where a caption over the app sits", () => {
  const withInset = (captionInset: unknown, width = 1920) =>
    resolveConfig(
      {
        baseUrl: "http://x",
        output: { width },
        theme: { presentation: { captionInset } as never },
      },
      ROOT,
    );

  it("takes one side and a distance from it", () => {
    expect(withInset({ right: 360 }).theme.presentation?.captionInset).toEqual({
      right: 360,
    });
    expect(withInset({ left: 0 }).theme.presentation?.captionInset).toEqual({
      left: 0,
    });
  });

  it("refuses both sides, neither, or a distance off the video", () => {
    // Each of these would draw no caption, or one in a place nobody chose,
    // and say nothing about it.
    for (const inset of [{ left: 40, right: 40 }, {}, null]) {
      expect(() => withInset(inset)).toThrow(
        "`theme.presentation.captionInset` must be `{ left: n }` or `{ right: n }`, one side only",
      );
    }
    expect(() => withInset({ right: -1 })).toThrow(
      "`theme.presentation.captionInset.right` must be pixels of the video",
    );
    expect(() => withInset({ left: "40" })).toThrow(
      /`theme.presentation.captionInset.left`.*got "40"$/,
    );
    // The video's width, not the viewport's: 1280 at `output.width: 1280`.
    expect(() => withInset({ left: 1280 }, 1280)).toThrow(
      "from 0 to under its width of 1280, got 1280",
    );
    expect(() => withInset({ left: 1279 }, 1280)).not.toThrow();
  });
});

describe("outputSize", () => {
  it("follows the viewport's aspect", () => {
    expect(outputSize({ width: 1440, height: 900 }, 1920)).toEqual({
      width: 1920,
      height: 1200,
    });
    expect(outputSize({ width: 1600, height: 900 }, 1920)).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(outputSize({ width: 1000, height: 700 }, 1920)).toEqual({
      width: 1920,
      height: 1344,
    });
  });

  it("always yields an even height, which H.264 requires", () => {
    for (let h = 600; h <= 1000; h += 1) {
      const size = outputSize({ width: 1440, height: h }, 1920);
      expect(size.height % 2).toBe(0);
    }
  });

  it("makes the width the longer side, so a phone clip is 1920 high", () => {
    // At 1920 wide, 390x844 would be 4155 high: no screen and no plan.
    expect(outputSize({ width: 390, height: 844 }, 1920)).toEqual({
      width: 888,
      height: 1920,
    });
    // Square takes landscape's rule, the one it always had.
    expect(outputSize({ width: 1000, height: 1000 }, 1920)).toEqual({
      width: 1920,
      height: 1920,
    });
  });

  it("yields even sides for every portrait viewport too", () => {
    for (let w = 320; w <= 480; w += 1) {
      for (const h of [568, 667, 740, 812, 844, 896, 932]) {
        const size = outputSize({ width: w, height: h }, 1920);
        expect(size.width % 2).toBe(0);
        expect(size.height).toBe(1920);
      }
    }
  });

  it("has the stated width, rounded to even, on its longer side in every shape", () => {
    // A render reads `output.width` back from this, as a recording of another
    // shape needs it again, and so does a reader of a publish.
    const shapes = [
      { width: 1440, height: 900 },
      { width: 1000, height: 1000 },
      { width: 390, height: 844 },
      { width: 1, height: 2000 },
      { width: 2000, height: 1 },
    ];
    for (const shape of shapes) {
      for (const stated of [640, 801, 1920, 3840]) {
        const { width, height } = outputSize(shape, stated);
        expect(Math.max(width, height)).toBe(2 * Math.round(stated / 2));
      }
    }
  });
});

describe("how long a clip of this app should be", () => {
  it("aims at ten seconds unless the app says otherwise", () => {
    expect(resolveConfig({ baseUrl: "http://x" }, "/tmp").review).toEqual({
      minSeconds: 9,
      maxSeconds: 11,
    });
  });

  it("takes the app's word for it", () => {
    // The example app's clips are one interaction each, and four seconds is
    // the honest length for one. A default that called them failures would be
    // a rule about the tool rather than about the clip.
    const config = resolveConfig(
      { baseUrl: "http://x", review: { minSeconds: 4, maxSeconds: 11 } },
      "/tmp",
    );
    expect(config.review).toEqual({ minSeconds: 4, maxSeconds: 11 });
  });
});

describe("webServer", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is absent unless the app asks for it", () => {
    // Without one, every command assumes the app is already up, which is how
    // this package behaved before it could start anything.
    expect(resolveConfig({ baseUrl: "http://x" }, ROOT).webServer).toBeNull();
  });

  it("fills every field, waiting on baseUrl from the config's directory", () => {
    vi.stubEnv("CI", "");
    const c = resolveConfig(
      {
        baseUrl: "http://localhost:5174/",
        webServer: { command: "npm run dev" },
      },
      ROOT,
    );
    expect(c.webServer).toEqual({
      command: "npm run dev",
      url: "http://localhost:5174",
      cwd: "/tmp/app",
      timeoutMs: 120_000,
      reuseExistingServer: true,
      env: {},
    });
  });

  it("resolves its cwd against the config's directory", () => {
    // PathGen's stack starts from the repository root, two levels above the
    // workspace its config lives in.
    const c = resolveConfig(
      {
        baseUrl: "http://x",
        webServer: { command: "make start", cwd: "../.." },
      },
      "/repo/app/demos",
    );
    expect(c.webServer?.cwd).toBe("/repo");
  });

  it("will not reuse a server in CI unless told to", () => {
    // Something already answering on a CI runner was not started by this job,
    // so it is not the build under test.
    vi.stubEnv("CI", "true");
    const server = { command: "npm run dev" };
    expect(
      resolveConfig({ baseUrl: "http://x", webServer: server }, ROOT).webServer
        ?.reuseExistingServer,
    ).toBe(false);
    expect(
      resolveConfig(
        {
          baseUrl: "http://x",
          webServer: { ...server, reuseExistingServer: true },
        },
        ROOT,
      ).webServer?.reuseExistingServer,
    ).toBe(true);
  });

  it("names the field it rejected", () => {
    const bad = (webServer: object) => () =>
      resolveConfig(
        { baseUrl: "http://x", webServer: webServer as never },
        ROOT,
      );
    expect(bad({ command: "" })).toThrow(/`webServer.command`/);
    expect(bad({ command: "  " })).toThrow(/`webServer.command`/);
    expect(bad({})).toThrow(/`webServer.command`/);
    expect(bad({ command: "x", timeoutMs: 0 })).toThrow(
      /`webServer.timeoutMs`/,
    );
    expect(bad({ command: "x", timeoutMs: 1.5 })).toThrow(
      /`webServer.timeoutMs`/,
    );
    expect(bad({ command: "x", url: "localhost:5174" })).toThrow(
      /`webServer.url`/,
    );
  });
});

describe("the cursor's look", () => {
  it("is the white arrow with a ripple unless the config says otherwise", () => {
    const c = resolveConfig({ baseUrl: "http://x" }, ROOT);
    expect(c.theme.cursor).toEqual({ style: "light", ripple: true });
    const dark = resolveConfig(
      { baseUrl: "http://x", theme: { cursor: { style: "dark" } } },
      ROOT,
    );
    expect(dark.theme.cursor).toEqual({ style: "dark", ripple: true });
  });

  it("refuses a style or a ripple the renderer cannot draw, by name", () => {
    expect(() =>
      resolveConfig(
        { baseUrl: "http://x", theme: { cursor: { style: "black" as never } } },
        ROOT,
      ),
    ).toThrow(/`theme.cursor.style` must be "light" or "dark", got "black"/);
    expect(() =>
      resolveConfig(
        { baseUrl: "http://x", theme: { cursor: { ripple: "no" as never } } },
        ROOT,
      ),
    ).toThrow(/`theme.cursor.ripple` must be true or false, got "no"/);
  });
});

describe("the render config", () => {
  // What `versioncam publish` sends, so what version.cam's strict schema
  // checks: a default config must send no key 0.5.3 did not.
  it("leaves out a setting added since 0.5.3 while it holds its default", () => {
    const render = renderConfigOf(resolveConfig({ baseUrl: "http://x" }, ROOT));
    expect(render.theme).not.toHaveProperty("cursor");
    expect(render.motion).not.toHaveProperty("scrollDurationMs");
    const named = renderConfigOf(
      resolveConfig(
        {
          baseUrl: "http://x",
          theme: { cursor: { style: "light", ripple: true } },
          motion: { scrollDurationMs: 700 },
        },
        ROOT,
      ),
    );
    expect(named).toEqual(render);
  });

  it("sends one the config changed", () => {
    const render = renderConfigOf(
      resolveConfig(
        {
          baseUrl: "http://x",
          theme: { cursor: { style: "dark", ripple: false } },
          motion: { scrollDurationMs: 900 },
        },
        ROOT,
      ),
    );
    expect(render.theme.cursor).toEqual({ style: "dark", ripple: false });
    expect(render.motion.scrollDurationMs).toBe(900);
    const rippleOnly = renderConfigOf(
      resolveConfig(
        { baseUrl: "http://x", theme: { cursor: { ripple: false } } },
        ROOT,
      ),
    );
    expect(rippleOnly.theme.cursor).toEqual({ style: "light", ripple: false });
  });

  it("sends the size of the config's own video, a portrait one's too", () => {
    // Not `{ width: 1920 }`: see `renderConfigOf`. A landscape project sends
    // what it always did, and a portrait one what it did in 0.7.1.
    const outputOf = (viewport: { width: number; height: number }) =>
      renderConfigOf(resolveConfig({ baseUrl: "http://x", viewport }, ROOT))
        .output;
    expect(outputOf({ width: 1440, height: 900 })).toEqual({
      width: 1920,
      height: 1200,
    });
    expect(outputOf({ width: 390, height: 844 })).toEqual({
      width: 888,
      height: 1920,
    });
  });
});
