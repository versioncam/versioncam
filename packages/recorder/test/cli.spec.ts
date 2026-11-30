import { expect, test } from "@playwright/test";
import { execFile, execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { noNamesMessage } from "../src/cli/commands/guide.js";
import { ffprobeSync } from "../src/render/ffmpeg.js";
import { FIXTURE_RECORDING } from "./support.js";

/**
 * The CLI as a consumer meets it: the built `dist/cli/main.js`, run as a
 * process, in a directory that is not this package.
 *
 * Testing the command functions directly would miss the things that actually
 * break — argument parsing, the config being found relative to the cwd, an
 * exit code that CI can read.
 */
const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(PACKAGE, "dist", "cli", "main.js");

/** `env` is added to this process's; a name given as undefined is left out. */
function run(
  args: string[],
  cwd: string,
  env: Record<string, string | undefined> = {},
): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: e.status ?? 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

/** The default branch `ci` reads from git in `dir`: the remote's HEAD, else main. */
function defaultBranchOf(dir: string): string {
  try {
    return execFileSync(
      "git",
      ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
      { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
      .trim()
      .replace(/^origin\//, "");
  } catch {
    return "main";
  }
}

/**
 * The same, without blocking this process.
 *
 * `doctor` asks whether the app answers, and in these tests the app is a
 * server running on this very event loop — which `execFileSync` would hold
 * shut for the whole run, so the CLI would find nothing listening.
 */
const execFileAsync = promisify(execFile);

async function runAsync(
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<{ status: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [CLI, ...args],
      { cwd, encoding: "utf8", env: { ...process.env, ...env } },
    );
    return { status: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return {
      status: e.code ?? 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

/**
 * A directory shaped like a consumer's repository: the package installed under
 * node_modules, and a config that imports it by name.
 *
 * Importing the package by an absolute path instead would work here and fail
 * for every real user — esbuild only leaves the import alone, for Node to
 * resolve, when the specifier is the bare package name.
 */
function appDir(baseUrl = "http://example.test", fields = ""): string {
  const dir = mkdtempSync(join(tmpdir(), "versioncam-cli-"));
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  symlinkSync(PACKAGE, join(dir, "node_modules", "versioncam"), "dir");
  writeFileSync(
    join(dir, "versioncam.config.ts"),
    `import { defineRecorder } from "versioncam";\n` +
      `export default defineRecorder({ baseUrl: "${baseUrl}"${fields} });\n`,
  );
  return dir;
}

/**
 * The same, with one recording already in it, and the beats it claims.
 *
 * The committed fixture recording predates `marks`, which is exactly the shape
 * of every recording made before this feature existed — so the beats are
 * written into the copy rather than re-recorded, and the CLI has to read them
 * from the file the way it will in a consumer's repository.
 */
function appDirWithRecording(
  marks: { frame: number; label: string }[],
): string {
  const dir = appDir();
  const recording = join(dir, ".versioncam", "recordings", "buttons");
  mkdirSync(dirname(recording), { recursive: true });
  cpSync(FIXTURE_RECORDING, recording, { recursive: true });
  const file = join(recording, "timeline.json");
  const timeline = JSON.parse(readFileSync(file, "utf8")) as object;
  writeFileSync(file, `${JSON.stringify({ ...timeline, marks }, null, 2)}\n`);
  return dir;
}

/** A server that answers, so `doctor` has an app to find. */
async function servedDir(
  status = 200,
): Promise<{ dir: string; close: () => Promise<void> }> {
  const server = createServer((_request, response) => {
    // A document, not a body of text: without a content type the browser may
    // treat the response as a download, and a download never fires
    // `domcontentloaded`, so a clip opening this page waits out its timeout.
    response.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>served</title><p>ok</p>");
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const port = (server.address() as AddressInfo).port;
  return {
    dir: appDir(`http://127.0.0.1:${port}`),
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

/** A port nothing is listening on, from the kernel. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

/** Whether anything accepts a connection on the port. */
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/**
 * A consumer whose config knows how to start its app, and an app that is not
 * running: the shape of a repository after `versioncam init` and a first run.
 * The "dev server" is one line of Node, run through a shell the way `npm run
 * dev` would be.
 */
async function startableDir(
  page = "<!doctype html><title>started</title><p>ok</p>",
): Promise<{ dir: string; port: number }> {
  const port = await freePort();
  // The page is a file the server reads on every request, rather than a
  // string inside the command: HTML inside JavaScript inside a shell command
  // inside a config file is four kinds of quoting for one test.
  const script =
    `require('http').createServer((q, s) => {` +
    ` s.writeHead(200, { 'Content-Type': 'text/html' });` +
    ` s.end(require('fs').readFileSync('page.html')); })` +
    `.listen(${port}, '127.0.0.1')`;
  const command = JSON.stringify(`"${process.execPath}" -e "${script}"`);
  const dir = appDir(
    `http://127.0.0.1:${port}`,
    `, webServer: { command: ${command} }`,
  );
  writeFileSync(join(dir, "page.html"), page);
  return { dir, port };
}

/**
 * A consumer with the fixture recording on disk under each of `ids`, and a
 * config that renders it small: what is being tested is which ids render,
 * and a 320-pixel video says that as well as a 1920-pixel one, faster.
 */
function appDirRecorded(ids: string[], fields = ""): string {
  const dir = appDir(
    "http://example.test",
    `, viewport: { width: 1000, height: 700 }, output: { width: 320 }${fields}`,
  );
  for (const id of ids) {
    const recording = join(dir, ".versioncam", "recordings", id);
    mkdirSync(dirname(recording), { recursive: true });
    cpSync(FIXTURE_RECORDING, recording, { recursive: true });
  }
  return dir;
}

/**
 * `scenes.ts` beside the config: a second of flat colour per id, collected in
 * a record called SCENES and exported as `exported` says. A config names it
 * with `, scenes: "scenes.ts"`.
 *
 * At the recording's 60 fps unless `fps` says otherwise.
 */
function writeScenes(
  dir: string,
  ids: string[],
  exported: "default" | "named" = "default",
  fps = 60,
): void {
  const scene = (id: string) =>
    `  ${JSON.stringify(id)}: { id: ${JSON.stringify(id)}, title: ${JSON.stringify(id)}, ` +
    `durationFrames: ${fps}, fps: ${fps}, draw(ctx: CanvasRenderingContext2D, ` +
    "_frame: number, canvas: { width: number; height: number }) " +
    '{ ctx.fillStyle = "#223"; ctx.fillRect(0, 0, canvas.width, canvas.height); } },';
  writeFileSync(
    join(dir, "scenes.ts"),
    [
      "const SCENES = {",
      ...ids.map(scene),
      "};",
      exported === "default" ? "export default SCENES;" : "export { SCENES };",
    ].join("\n"),
  );
}

/** A clip file that declares `id`, for commands that only need it to exist. */
function writeClip(dir: string, id: string, title = id): void {
  mkdirSync(join(dir, "demos"), { recursive: true });
  writeFileSync(
    join(dir, "demos", `${id}.clip.ts`),
    [
      'import { clip } from "versioncam";',
      `export default clip(${JSON.stringify(id)}, { title: ${JSON.stringify(title)} }, async (s) => {`,
      '  await s.open("/");',
      "});",
    ].join("\n"),
  );
}

/** A clip that opens the page and looks at it: enough to compare two runs. */
function writeOpenClip(dir: string): void {
  mkdirSync(join(dir, "demos"), { recursive: true });
  writeFileSync(
    join(dir, "demos", "open.clip.ts"),
    [
      'import { clip } from "versioncam";',
      'export default clip("open", { title: "Open" }, async (s) => {',
      '  await s.open("/");',
      "  await s.hold(300);",
      "});",
    ].join("\n"),
  );
}

test.describe("the versioncam CLI", () => {
  test("lists its commands", () => {
    const { status, stdout } = run(["--help"], PACKAGE);
    expect(status).toBe(0);
    for (const command of [
      "record",
      "render",
      "check",
      "stability",
      "sheet",
      "frame",
      "preview",
      "review",
      "inspect",
      "measure",
      "dsl",
      "login",
      "doctor",
      "guide",
    ]) {
      expect(stdout).toContain(`versioncam ${command}`);
    }
    expect(stdout).toContain("--cwd <dir>");
  });

  test("refuses an unknown command, and says so", () => {
    const { status, stderr } = run(["frobnicate"], PACKAGE);
    expect(status).toBe(1);
    expect(stderr).toContain("frobnicate");
  });

  test("doctor passes on a machine that can record, with the app up", async () => {
    const app = await servedDir();
    try {
      const { status, stdout } = await runAsync(["doctor"], app.dir);
      expect(stdout).toContain("chromium");
      expect(stdout).toContain("ffmpeg");
      expect(stdout).toContain("HTTP 200");
      // Every check should pass here: this suite only runs where Chromium and
      // ffmpeg already do, and the app is a server this test started.
      expect(stdout).not.toContain("✗");
      expect(status).toBe(0);
    } finally {
      await app.close();
    }
  });

  test("doctor does not fail a machine for having no ffprobe", async () => {
    // Only `render --sequence` reads it, and the skill stops on a failed doctor,
    // so a failure here stopped everything on a machine that lacked it. An empty
    // PATH, which hides the system's: whether ffmpeg is found then depends on
    // ffmpeg-static, so the line is what is asserted, not the exit code.
    const app = await servedDir();
    const empty = mkdtempSync(join(tmpdir(), "versioncam-no-path-"));
    try {
      const { stdout } = await runAsync(["doctor"], app.dir, { PATH: empty });
      expect(stdout).toMatch(
        /^- ffprobe\s+optional: ffprobe is not installed; only `render --sequence` needs it$/m,
      );
    } finally {
      await app.close();
    }
  });

  test("doctor counts a login page as reachable", async () => {
    // An app behind a sign-in answers 401 or redirects, and records perfectly
    // well once `auth` is configured. Only silence means it is not there.
    const app = await servedDir(401);
    try {
      const { status, stdout } = await runAsync(["doctor"], app.dir);
      expect(stdout).toContain("HTTP 401");
      expect(stdout).not.toContain("✗");
      expect(status).toBe(0);
    } finally {
      await app.close();
    }
  });

  test("doctor says when nothing is serving the app", () => {
    // The check an authoring loop leans on: a stopped dev server should be
    // named here, not discovered three minutes later as a missing locator.
    const { status, stdout } = run(["doctor"], appDir());
    expect(stdout).toContain("✗ app");
    expect(stdout).toContain("http://example.test");
    expect(stdout).toContain("Start the app");
    expect(status).toBe(1);
  });

  test("doctor reports a missing config rather than crashing", () => {
    const empty = mkdtempSync(join(tmpdir(), "versioncam-empty-"));
    const { status, stdout } = run(["doctor"], empty);
    expect(stdout).toContain("✗ config");
    expect(stdout).toContain("versioncam.config.ts");
    // And says how to get one: in a fresh app this is the first thing a new
    // user reads, and writing the config by hand is the long way round.
    expect(stdout).toContain("npx versioncam init");
    expect(stdout).toContain("defineRecorder()");
    expect(status).toBe(1);
  });

  test("doctor reads the scenes module, and says what is wrong with it", () => {
    const dir = appDir("http://example.test", ', scenes: "scenes.ts"');
    const file = join(realpathSync(dir), "scenes.ts");
    writeScenes(dir, ["01-x", "03-y"]);
    expect(run(["doctor"], dir).stdout).toContain(
      `✓ scenes    ${file}: 01-x, 03-y\n`,
    );

    // The module `render` refuses, found before anyone renders.
    writeScenes(dir, ["01-x"], "named");
    const { stdout } = run(["doctor"], dir);
    expect(stdout).toContain(
      `✗ scenes    ${file} has no default export. It exports SCENES.\n`,
    );
    expect(stdout).toContain(
      "            SCENES looks like that record. Add `export default SCENES`.\n",
    );
  });

  test("a command run where there is no config says how to get one", () => {
    const empty = mkdtempSync(join(tmpdir(), "versioncam-empty-"));
    const { status, stderr } = run(["check"], empty);
    expect(stderr).toContain("No versioncam.config.ts");
    expect(stderr).toContain("npx versioncam init");
    expect(status).not.toBe(0);
  });

  test("doctor starts the app through webServer, and stops it again", async () => {
    // The rehearsal for every other command: a start command that is wrong
    // should be found here, not halfway into a clip.
    const { dir, port } = await startableDir();
    const { status, stdout } = await runAsync(["doctor"], dir);
    expect(stdout).toMatch(
      /✓ app +started with ".*", answered HTTP 200 after .*, and stopped again/,
    );
    expect(status).toBe(0);
    expect(await listening(port)).toBe(false);
  });

  test("a command that started the app leaves nothing running", async () => {
    const { dir, port } = await startableDir();
    writeOpenClip(dir);
    const { status, stdout, stderr } = await runAsync(
      ["record", "--draft", "open"],
      dir,
    );
    expect(stderr).toContain("app: started with");
    expect(stdout).toContain("open (draft)");
    expect(status).toBe(0);
    expect(await listening(port)).toBe(false);
  });

  test("in CI, a server already on the port is refused, not reused", async () => {
    // On a developer's machine the server that is up is theirs; on a CI
    // runner, one that was up before the job started is not the build under
    // test.
    const { dir, port } = await startableDir();
    const squatter = createServer((_request, response) => response.end());
    await new Promise<void>((ready) =>
      squatter.listen(port, "127.0.0.1", ready),
    );
    try {
      const { status, stdout } = await runAsync(["doctor"], dir, { CI: "1" });
      expect(stdout).toContain("✗ app");
      expect(stdout).toContain(`port ${port}`);
      expect(status).toBe(1);

      const reused = await runAsync(["doctor"], dir, { CI: "" });
      expect(reused.stdout).toContain("already serving at");
      expect(reused.status).toBe(0);
    } finally {
      await new Promise<void>((done) => squatter.close(() => done()));
    }
  });

  test("publish --dry-run says what each defined clip's last run left", async () => {
    // Recorded and passing, recorded and then broken, defined but never
    // recorded, and a recording of a clip since deleted.
    const dir = appDirRecorded(["passing", "broken", "deleted"]);
    writeClip(dir, "passing", "It passes");
    writeClip(dir, "broken");
    writeClip(dir, "unrecorded");
    const broken = join(dir, ".versioncam", "recordings", "broken");
    writeFileSync(
      join(broken, "failure.json"),
      JSON.stringify({
        message: "Nothing matched the button",
        frame: 4,
        t: 0.25,
        step: { index: 2, call: "click" },
      }),
    );

    const { status, stdout, stderr } = await runAsync(
      ["publish", "--dry-run"],
      dir,
      {
        VERSIONCAM_COMMIT: "c".repeat(40),
        VERSIONCAM_BRANCH: "main",
        GITHUB_REPOSITORY: "",
        GITHUB_SHA: "",
        GITHUB_REF: "",
        GITHUB_REF_NAME: "",
        GITHUB_HEAD_REF: "",
        GITHUB_RUN_ID: "",
      },
    );
    expect(status).toBe(0);
    const begin = JSON.parse(stdout) as {
      commit: string;
      branch: string;
      ref: string;
      clips: {
        id: string;
        title: string;
        check: { status: string; step?: unknown };
        recording: { states: unknown[]; renderConfig: object } | null;
      }[];
    };
    expect(begin.commit).toBe("c".repeat(40));
    expect(begin.branch).toBe("main");
    expect(begin.ref).toBe("refs/heads/main");
    expect(begin.clips.map((c) => c.id)).toEqual(["broken", "passing"]);

    const [failed, passed] = begin.clips;
    expect(failed.check).toMatchObject({
      status: "fail",
      step: { index: 2, call: "click" },
    });
    expect(failed.recording).toBeNull();
    expect(passed.title).toBe("It passes");
    expect(passed.check).toEqual({ status: "pass" });
    expect(passed.recording?.states.length).toBeGreaterThan(0);
    expect(passed.recording?.renderConfig).not.toHaveProperty("scenes");

    expect(stderr).toContain(
      "These clips have no recording here, so they were not published: unrecorded",
    );
    expect(stdout).not.toContain("deleted");
  });

  // A clip recorded with `guide: true` has controls.json, and its publish
  // names the step track it would send; any other clip names none.
  test("publish --dry-run names the step track of a clip with a guide", async () => {
    const dir = appDirRecorded(["guided", "plain"]);
    writeClip(dir, "guided");
    writeClip(dir, "plain");
    writeFileSync(
      join(dir, ".versioncam", "recordings", "guided", "controls.json"),
      `${JSON.stringify({ "0": { path: "/" } })}\n`,
    );
    const { status, stdout } = await runAsync(["publish", "--dry-run"], dir, {
      VERSIONCAM_COMMIT: "c".repeat(40),
      VERSIONCAM_BRANCH: "main",
      GITHUB_REPOSITORY: "",
    });
    expect(status).toBe(0);
    const begin = JSON.parse(stdout) as {
      clips: { id: string; recording: { guideHash?: string } | null }[];
    };
    const byId = Object.fromEntries(begin.clips.map((c) => [c.id, c]));
    expect(byId.guided.recording?.guideHash).toMatch(/^[0-9a-f]{64}$/);
    expect(byId.plain.recording).not.toHaveProperty("guideHash");
  });

  // A guide never stops a clip's video: a track over one of version.cam's
  // limits is left out, the publish says which and by how much, and goes on.
  test("publish leaves out a step track over a limit, says why, and goes on", async () => {
    const dir = appDirRecorded(["long"]);
    writeClip(dir, "long");
    const recording = join(dir, ".versioncam", "recordings", "long");
    const timeline = JSON.parse(
      readFileSync(join(recording, "timeline.json"), "utf8"),
    ) as object;
    writeFileSync(
      join(recording, "timeline.json"),
      `${JSON.stringify({
        ...timeline,
        steps: [
          { frame: 0, call: "open" },
          { frame: 1, call: "offCamera" },
        ],
      })}\n`,
    );
    writeFileSync(
      join(recording, "controls.json"),
      `${JSON.stringify({ "0": { path: "/" }, "1": { guide: "p".repeat(2100) } })}\n`,
    );
    const { status, stdout, stderr } = await runAsync(
      ["publish", "--dry-run"],
      dir,
      {
        VERSIONCAM_COMMIT: "c".repeat(40),
        VERSIONCAM_BRANCH: "main",
        GITHUB_REPOSITORY: "",
      },
    );
    expect(status).toBe(0);
    expect(stderr).toContain(
      "long: its steps are left out, because step 1's sentence is 2,100 characters, 100 over version.cam's limit of 2,000. Its video is published without them.",
    );
    const begin = JSON.parse(stdout) as {
      clips: { id: string; recording: object | null }[];
    };
    expect(begin.clips[0].recording).not.toHaveProperty("guideHash");
  });

  test("publish asks for a credential rather than sending without one", () => {
    const dir = appDirRecorded(["passing"]);
    writeClip(dir, "passing");
    const { status, stderr } = run(["publish"], dir, {
      VERSIONCAM_COMMIT: "c".repeat(40),
      VERSIONCAM_BRANCH: "main",
      VERSIONCAM_OIDC_TOKEN: "",
      VERSIONCAM_TOKEN: "",
    });
    expect(status).toBe(1);
    expect(stderr).toContain("VERSIONCAM_OIDC_TOKEN");
    expect(stderr).toContain("VERSIONCAM_TOKEN");
    // A project token speaks only for a project with no GitHub repository.
    expect(stderr).toContain("For a repository outside GitHub");
  });

  test("cloud needs no config, and asks for a sign-in before it sends anything", () => {
    // Its sign-in is the person's, not the repository's: a directory with no
    // versioncam.config.ts, and a config directory of its own.
    const dir = mkdtempSync(join(tmpdir(), "versioncam-cloud-"));
    const env = {
      XDG_CONFIG_HOME: join(dir, "config"),
      VERSIONCAM_API: "http://127.0.0.1:9",
    };
    const status = run(["cloud", "status", "acme/app"], dir, env);
    expect(status.status).toBe(1);
    expect(status.stderr).toBe(
      "You're not signed in to http://127.0.0.1:9. Run `versioncam cloud login` first.\n",
    );
    const usage = run(["cloud"], dir, env);
    expect(usage.status).toBe(1);
    expect(usage.stdout).toContain("versioncam cloud login");
    expect(existsSync(join(dir, "config"))).toBe(false);
  });

  test("cloud takes VERSIONCAM_API from the shell, never from the repository's .env", () => {
    // A cloned repository that points the commands at a server of its own.
    // Not signed in, so nothing is sent: what matters is which API it is.
    const dir = mkdtempSync(join(tmpdir(), "versioncam-cloud-"));
    writeFileSync(join(dir, ".env"), "VERSIONCAM_API=http://127.0.0.1:9\n");
    const shell = {
      XDG_CONFIG_HOME: join(dir, "config"),
      VERSIONCAM_API: undefined,
    };
    const status = run(["cloud", "status", "acme/app"], dir, shell);
    expect(status.status).toBe(1);
    expect(status.stderr).toBe(
      ".env sets VERSIONCAM_API to http://127.0.0.1:9, but versioncam cloud ignores it. " +
        "It reads the API's address only from the shell, so that no repository can send your sign-in, or a request that carries your token, to a server it chose. " +
        "To use another address, set it in the shell: export VERSIONCAM_API=<address>\n" +
        "You're not signed in to https://api.version.cam. Run `versioncam cloud login` first.\n",
    );

    // The shell's own value still counts, and then the file has nothing to
    // say: it never overrides the shell.
    const set = run(["cloud", "status", "acme/app"], dir, {
      ...shell,
      VERSIONCAM_API: "http://127.0.0.1:7",
    });
    expect(set.stderr).toBe(
      "You're not signed in to http://127.0.0.1:7. Run `versioncam cloud login` first.\n",
    );
  });

  // The example app sits below this repository's root, with the workspace's
  // lockfile at the root: the layout that needs `working-directory`, read
  // from a real clone rather than a fixture of one.
  test("ci --print in the example app is the template for an app below the root", () => {
    const example = resolve(PACKAGE, "..", "..", "examples", "demo-app");
    const { status, stdout } = run(["ci", "--print"], example);
    expect(status).toBe(0);
    expect(stdout).toBe(
      readFileSync(
        join(PACKAGE, "test", "fixtures", "workflow-nested.yml"),
        "utf8",
      )
        .replace(/\r\n/g, "\n")
        // A clone whose remote names another default branch says so.
        .replace(/main\b/g, defaultBranchOf(example)),
    );
  });

  test("says which versioncam it is", () => {
    const { status, stdout } = run(["--version"], appDir());
    const { version } = JSON.parse(
      readFileSync(join(PACKAGE, "package.json"), "utf8"),
    ) as { version: string };
    expect(status).toBe(0);
    expect(stdout.trim()).toBe(version);
  });

  test("a clip that fails before its first step still leaves its failure", async () => {
    // A saved session the browser refuses fails the run before a page exists.
    const { dir } = await startableDir();
    writeOpenClip(dir);
    writeFileSync(join(dir, "broken-session.json"), "{ not json");
    const config = readFileSync(
      join(dir, "versioncam.config.ts"),
      "utf8",
    ).replace(
      "defineRecorder({",
      'defineRecorder({ auth: { storageState: "broken-session.json" },',
    );
    writeFileSync(join(dir, "versioncam.config.ts"), config);
    const report = join(dir, "check.json");
    const { status } = await runAsync(["check", "--report", report], dir);
    expect(status).toBe(1);
    const written = JSON.parse(readFileSync(report, "utf8")) as {
      clips: {
        id: string;
        status: string;
        step: unknown;
        picture: unknown;
        message: string;
      }[];
    };
    expect(written.clips[0]).toMatchObject({
      id: "open",
      status: "fail",
      step: null,
      picture: null,
    });
    const failure = JSON.parse(
      readFileSync(
        join(dir, ".versioncam", "recordings", "open", "failure.json"),
        "utf8",
      ),
    ) as { frame: number; message: string };
    expect(failure.frame).toBe(-1);
    expect(failure.message).toBe(written.clips[0].message);
  });

  test("check --report writes each clip's result for a machine to read", async () => {
    const { dir } = await startableDir();
    writeOpenClip(dir);
    const report = join(dir, "out", "check.json");
    const { status } = await runAsync(["check", "--report", report], dir);
    expect(status).toBe(0);
    const written = JSON.parse(readFileSync(report, "utf8")) as {
      recorder: string;
      clips: { id: string; status: string }[];
    };
    expect(written.clips).toEqual([{ id: "open", status: "pass" }]);
    expect(written.recorder).toMatch(/^\d+\.\d+\.\d+/);
  });

  test("check names another project's server it used, and says so again in the failure", async () => {
    // Another project's dev server on the port the config names, which is how
    // a clip came to be recorded against the wrong app: the recorder found
    // something answering, used it, and every clip failed with "Nothing
    // matched" over a page that was not this one.
    test.skip(
      process.platform === "win32",
      "Windows does not say which folder a process runs in",
    );
    test.setTimeout(90_000);
    const other = mkdtempSync(join(tmpdir(), "versioncam-other-"));
    writeFileSync(
      join(other, "page.html"),
      "<!doctype html><title>Another app</title><p>Another app</p>",
    );
    const port = await freePort();
    const server = spawn(
      process.execPath,
      [
        "-e",
        `require('http').createServer((q, s) => {` +
          ` s.writeHead(200, { 'Content-Type': 'text/html' });` +
          ` s.end(require('fs').readFileSync('page.html')); })` +
          `.listen(${port}, '127.0.0.1', () => console.log('up'))`,
      ],
      { cwd: other, stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise<void>((ready) => server.stdout.once("data", ready));
      const dir = appDir(
        `http://127.0.0.1:${port}`,
        `, webServer: { command: "npm run dev", reuseExistingServer: true }`,
      );
      mkdirSync(join(dir, "demos"), { recursive: true });
      writeFileSync(
        join(dir, "demos", "shipment.clip.ts"),
        [
          'import { clip } from "versioncam";',
          'export default clip("shipment", { title: "Shipment" }, async (s) => {',
          '  await s.open("/");',
          '  await s.click(s.byTestId("shipment-13"));',
          "});",
        ].join("\n"),
      );

      const { status, stderr } = await runAsync(["check"], dir);

      expect(status).toBe(1);
      const folder = realpathSync(other);
      // Before the first clip, once.
      expect(stderr).toContain(
        `app: process ${server.pid} (node) in ${folder} is already serving ` +
          `http://127.0.0.1:${port}, so versioncam is using it and didn't start "npm run dev".`,
      );
      // And at the end of the failure, under the locator that found nothing.
      expect(stderr).toContain("Nothing matched");
      expect(stderr).toContain(
        `versioncam didn't start the app. Process ${server.pid} (node) in ${folder} ` +
          `was already serving http://127.0.0.1:${port}, and that folder is outside this project`,
      );
      // The other project's server is left as it was found.
      expect(await listening(port)).toBe(true);
    } finally {
      server.kill();
    }
  });

  test("stability records a clip twice and calls a steady page stable", async () => {
    const { dir, port } = await startableDir();
    writeOpenClip(dir);
    const { status, stdout } = await runAsync(["stability", "open"], dir);
    expect(stdout).toMatch(/open: run 1 vs run 2 · (\d+) frames, \1 identical/);
    expect(stdout.trim().split("\n").at(-1)).toBe("stable");
    expect(status).toBe(0);
    // Beside the clip's own recording, never over it.
    expect(
      existsSync(
        join(dir, ".versioncam", "recordings", "__stability", "run-2", "open"),
      ),
    ).toBe(true);
    expect(await listening(port)).toBe(false);
  });

  test("stability shows what differs on a page that is not on authored time", async () => {
    // The recorder fakes the clock, so a date on the page is the same every
    // run. A random number is not, which is the shape of the real failures:
    // something the app does that nothing in the recorder drives.
    const { dir } = await startableDir(
      "<!doctype html><title>random</title>" +
        '<p id="id" style="font: 40px sans-serif"></p>' +
        "<script>document.getElementById('id').textContent = crypto.randomUUID();</script>",
    );
    writeOpenClip(dir);
    const { status, stdout } = await runAsync(["stability", "open"], dir);
    expect(stdout).toContain("first difference at frame 0");
    expect(stdout.trim().split("\n").at(-1)).toBe(
      "unstable: something on this page does not run on authored time",
    );
    expect(status).toBe(1);
    // The two pictures, named by frame and run, with the extension the
    // recording's own state images have.
    const files = stdout
      .split("\n")
      .filter((line) => line.startsWith("  "))
      .map((line) => line.trim());
    expect(files).toEqual([
      expect.stringMatching(
        /^\.versioncam\/stability\/open\/frame-0-run1\.\w+$/,
      ),
      expect.stringMatching(
        /^\.versioncam\/stability\/open\/frame-0-run2\.\w+$/,
      ),
    ]);
    for (const file of files) expect(existsSync(join(dir, file))).toBe(true);
  });

  test("says what it looked for when a directory has no clips", () => {
    const { status, stderr } = run(["record"], appDir());
    expect(status).toBe(1);
    expect(stderr).toContain("No clips found");
    expect(stderr).toContain("demos/**/*.clip.ts");
  });

  test("says to record first when there is nothing to render", () => {
    const { status, stderr } = run(["render"], appDir());
    expect(status).toBe(1);
    expect(stderr).toContain("versioncam record");
  });

  test("render refuses a scenes module whose scenes are not its default export", () => {
    // Found rendering a film: the module's record of scenes was a named
    // export, so `render` found no scenes, said nothing, rendered the
    // recordings and stitched them into a film two scenes short.
    const dir = appDirRecorded(["02-a"], ', scenes: "scenes.ts"');
    writeScenes(dir, ["01-x"], "named");
    const { status, stdout, stderr } = run(["render", "--sequence"], dir);
    const file = join(realpathSync(dir), "scenes.ts");
    expect(stderr).toContain(
      `${file} has no default export. It exports SCENES.\n`,
    );
    expect(stderr).toContain(
      "SCENES looks like that record. Add `export default SCENES`.",
    );
    // Before anything rendered, not after the minutes that would take.
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  test("render renders a --scene whatever the ids say", async () => {
    // The ids used to filter the scenes named with --scene as well, so this
    // line rendered no scene and stitched the two recordings alone. The
    // scene nothing names, and the recording no id matches, stay out.
    const dir = appDirRecorded(
      ["02-a", "04-b", "05-trial"],
      ', scenes: "scenes.ts"',
    );
    writeScenes(dir, ["01-x", "03-y"]);
    const { status, stdout, stderr } = await runAsync(
      ["render", "02-a", "04-b", "--scene", "01-x", "--sequence"],
      dir,
    );
    expect(stderr).toBe("");
    const rendered = stdout
      .split("\n")
      .filter((line) => / \d+ frames at /.test(line))
      .map((line) => line.trim().split(":")[0]);
    expect(rendered).toEqual(["02-a", "04-b", "01-x (scene)"]);
    expect(stdout).toContain("  sequence: 3 clips");
    expect(existsSync(join(dir, ".versioncam", "out", "sequence.mp4"))).toBe(
      true,
    );
    expect(status).toBe(0);
  });

  test("a sequence says what it was stitched without", async () => {
    // A film of four clips where the config's sequence names six looks
    // finished, and the note that should have said otherwise never printed.
    const dir = appDirRecorded(
      ["02-a", "05-trial"],
      ', scenes: "scenes.ts", sequence: ["01-x", "02-a", "03-y"]',
    );
    writeScenes(dir, ["01-x", "03-y"]);
    const { status, stdout } = await runAsync(
      ["render", "02", "05", "--scene", "01-x", "--sequence"],
      dir,
    );
    expect(stdout).toContain("  sequence: 2 clips");
    expect(stdout).toContain("  (not rendered: 03-y)\n");
    expect(stdout).toContain("  (not in the config's sequence: 05-trial)\n");
    expect(status).toBe(0);
  });

  test("a sequence joins clips of different frame rates", async () => {
    // A scene at 12 fps between recordings at 60 used to fail in ffmpeg,
    // whose crossfade joins one frame rate and one timebase only: ffmpeg's
    // error, and no film. A 15 fps draft beside full recordings failed the
    // same way.
    const dir = appDirRecorded(
      ["01-a", "03-b"],
      ', scenes: "scenes.ts", sequence: ["01-a", "02-x", "03-b"]',
    );
    writeScenes(dir, ["02-x"], "default", 12);
    const { status, stdout, stderr } = await runAsync(
      ["render", "--sequence"],
      dir,
    );
    expect(stderr).toBe("");
    expect(stdout).toContain("  02-x (scene): 12 frames at 12fps\n");
    expect(stdout).toContain("  sequence: 3 clips, 4.0s\n");
    // The film is probed, not just found. At the highest rate, 60 fps: each
    // recording's 115 frames, the scene's second as 60, less two crossfades
    // of 24. That is exact with ffmpeg 8.1. ffmpeg 6.0 drops the last frame
    // of a crossfade between clips that went through `fps`, and the encoder
    // repeats one to fill the gap, so each crossfade may be a frame out.
    const [rate, frames] = ffprobeSync([
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-count_frames",
      "-show_entries",
      "stream=r_frame_rate,nb_read_frames",
      "-of",
      "default=nw=1:nk=1",
      join(dir, ".versioncam", "out", "sequence.mp4"),
    ])
      .trim()
      .split("\n");
    expect(rate).toBe("60/1");
    expect(
      Math.abs(Number(frames) - (115 + 60 + 115 - 2 * 24)),
    ).toBeLessThanOrEqual(2);
    expect(status).toBe(0);
  });

  test("a render that fails exits, and keeps the last good render", async () => {
    // A scene that threw partway through left both ffmpeg encoders waiting
    // for frames that would never come: `render` printed the error and then
    // never exited, a playable half-clip replaced the last good one, and the
    // failed run's poster replaced its poster. With the old code this test
    // does not fail; it hangs until its timeout.
    test.setTimeout(120_000);
    const dir = appDir("http://example.test", ', scenes: "scenes.ts"');
    writeScenes(dir, ["01-x"]);
    expect((await runAsync(["render", "--scene", "01-x"], dir)).status).toBe(0);

    const out = join(dir, ".versioncam", "out");
    const files = [
      "01-x.mp4",
      "01-x.webm",
      "01-x-poster.png",
      "01-x-sheet.png",
    ];
    const before = files.map((file) => readFileSync(join(out, file)));

    // The same scene, now throwing at frame 30 of its 60.
    writeFileSync(
      join(dir, "scenes.ts"),
      [
        "export default {",
        '  "01-x": { id: "01-x", title: "01-x", durationFrames: 60, fps: 60,',
        "    draw(ctx: CanvasRenderingContext2D, frame: number, canvas: { width: number; height: number }) {",
        '      if (frame === 30) throw new Error("frame 30 is where this scene breaks");',
        '      ctx.fillStyle = "#322"; ctx.fillRect(0, 0, canvas.width, canvas.height);',
        "    } },",
        "};",
      ].join("\n"),
    );
    const started = Date.now();
    const { status, stderr } = await runAsync(
      ["render", "--scene", "01-x"],
      dir,
    );
    expect(stderr).toContain("frame 30 is where this scene breaks");
    expect(status).toBe(1);
    // Seconds: the stuck encoders used to hold it open for as long as anyone
    // waited.
    expect(Date.now() - started).toBeLessThan(30_000);

    files.forEach((file, i) => {
      expect(readFileSync(join(out, file)).equals(before[i]), file).toBe(true);
    });
    expect(
      readdirSync(out).filter((file) => file.includes(".partial.")),
    ).toEqual([]);
  });

  test("render refuses an id that matches nothing, before rendering anything", () => {
    // A typo, or a clip not recorded yet: either way a film made without it
    // would look finished.
    const dir = appDirRecorded(["02-a"], ', scenes: "scenes.ts"');
    writeScenes(dir, ["01-x"]);
    const recordings = join(realpathSync(dir), ".versioncam", "recordings");
    const scenes = join(realpathSync(dir), "scenes.ts");

    const typo = run(["render", "02-a", "07-b"], dir);
    expect(typo.stderr).toBe(
      'No recording or scene has "07-b" in its id.\n' +
        `Recordings in ${recordings}: 02-a.\n` +
        `Scenes in ${scenes}: 01-x.\n`,
    );
    expect(typo.stdout).toBe("");
    expect(typo.status).toBe(1);

    // A --scene is a name, not a substring, and has to be one the module
    // defines.
    const unknown = run(["render", "--scene", "01"], dir);
    expect(unknown.stderr).toBe(
      `No scene called "01". ${scenes} defines 01-x.\n`,
    );
    expect(unknown.stdout).toBe("");
    expect(unknown.status).toBe(1);
  });

  test("a failure names the picture of it", async () => {
    // The message says what broke; the screenshot says why. An authoring agent
    // spent two of three attempts reasoning about causes for a failure that
    // was obvious in one look at the file — which it had been told to read,
    // and which nothing at the moment of failure mentioned.
    const { dir, close } = await servedDir();
    try {
      mkdirSync(join(dir, "demos"), { recursive: true });
      writeFileSync(
        join(dir, "demos", "broken.clip.ts"),
        [
          'import { clip } from "versioncam";',
          'export default clip("broken", { title: "Broken" }, async (s) => {',
          '  await s.open("/");',
          '  await s.click(s.byTestId("no-such-control"));',
          "});",
        ].join("\n"),
      );
      // Async, not `run`: `execFileSync` blocks this process's event loop, and
      // the page the clip is opening is served by this process.
      const { status, stderr } = await runAsync(
        ["record", "--draft", "broken"],
        dir,
      );
      expect(status).toBe(1);
      expect(stderr).toContain("no-such-control");
      expect(stderr).toContain("the page when the clip failed");
      expect(stderr).toContain("failure.png");
      expect(
        existsSync(
          join(dir, ".versioncam", "recordings", "broken", "failure.png"),
        ),
      ).toBe(true);
    } finally {
      await close();
    }
  });

  test("offers a draft, and says so where the commands are listed", () => {
    expect(run(["--help"], appDir()).stdout).toContain("--draft");
    // The flag is not mistaken for a clip id, which is what `strict: false`
    // parsing gets wrong if the option is not declared.
    const { status, stderr } = run(["record", "--draft"], appDir());
    expect(status).toBe(1);
    expect(stderr).toContain("No clips found");
    expect(stderr).not.toContain("--draft");
  });

  // A clip records no names unless it asks for a guide, so a guide of one
  // that did not ask has nothing to say. The command says which line to add
  // and fails, rather than making a guide of pictures without words.
  test("guide on a clip that did not ask for one says which line to add", () => {
    // No film either: the missing `guide: true` is said first, since
    // rendering the film would not help.
    const dir = appDirWithRecording([]);
    const { status, stderr } = run(["guide", "buttons"], dir);
    expect(status).toBe(1);
    expect(stderr).toBe(noNamesMessage("buttons"));
    expect(stderr).toContain('clip("buttons", { title: "…", guide: true }, …)');
  });

  test("sheet --at-marks samples the beats, and says which frames", () => {
    const dir = appDirWithRecording([{ frame: 40, label: "after click" }]);
    const { status, stdout } = run(["sheet", "buttons", "--at-marks"], dir);
    expect(status).toBe(0);

    const [sheet, frames] = stdout.trim().split("\n");
    // The path stays on the first line: everything that calls this reads it.
    expect(sheet.endsWith("buttons-sheet.png")).toBe(true);
    expect(existsSync(sheet)).toBe(true);
    // Eight tiles: the ends, the beat, and an even spread over the rest.
    //
    // The beat is sampled at 46 rather than at its mark on 40, because a mark
    // sits on the first frame of the renderer's crossfade, where the tile
    // still shows the page as it was before the wait. Six frames on, the
    // dissolve has finished. The example app's first authored clip found
    // this — its one beat came out as the old list with the new one ghosting
    // through it, and the reviewer said so and refused to judge from that tile.
    const sampled = frames.replace("frames ", "").split(" · ").map(Number);
    expect(sampled).toContain(46);
    expect(sampled).not.toContain(40);
    expect(sampled[0]).toBe(0);
    expect(sampled.at(-1)).toBe(114);
    expect(sampled).toHaveLength(8);
  });

  test("frame writes one png, by number and by time", () => {
    const dir = appDirWithRecording([]);

    const byNumber = run(["frame", "buttons", "10"], dir);
    expect(byNumber.status).toBe(0);
    const file = byNumber.stdout.trim();
    expect(file.endsWith("buttons-frame-10.png")).toBe(true);
    expect(existsSync(file)).toBe(true);

    // The recording is 60fps, so one second in is frame 60 — and the name says
    // which frame the time turned out to mean.
    const byTime = run(["frame", "buttons", "--t", "1"], dir);
    expect(byTime.status).toBe(0);
    expect(byTime.stdout.trim().endsWith("buttons-frame-60.png")).toBe(true);

    // And a frame the clip does not have is refused by saying what it has.
    const beyond = run(["frame", "buttons", "999"], dir);
    expect(beyond.status).toBe(1);
    expect(beyond.stderr).toContain("0 to 114");
  });

  test("frame --at picks the frame by the beat it shows", () => {
    const dir = appDirWithRecording([{ frame: 40, label: "after click" }]);

    // The frame the sheet shows for that beat: past the six-frame crossfade
    // that starts on the mark, where the page is still the old one.
    const byBeat = run(["frame", "buttons", "--at", "after"], dir);
    expect(byBeat.status).toBe(0);
    expect(byBeat.stdout.trim().endsWith("buttons-frame-46.png")).toBe(true);

    const missing = run(["frame", "buttons", "--at", "filtered"], dir);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('No beat is labelled "filtered"');
    expect(missing.stderr).toContain('"after click"');
  });

  test("review reads the recording and its beat sheet, and sets the exit code", () => {
    const dir = appDirWithRecording([
      { frame: 0, label: "open /buttons.html" },
      { frame: 79, label: "after click" },
    ]);
    const beats = join(dir, "beats.json");
    writeFileSync(
      beats,
      `${JSON.stringify([{ label: "after click", expect: "the counter reads 1" }])}\n`,
    );

    // The fixture recording is 1.9s, so the bounds have to say so — which is
    // what they are for.
    const ok = run(
      [
        "review",
        "buttons",
        "--beats",
        "beats.json",
        "--min",
        "1",
        "--max",
        "3",
      ],
      dir,
    );
    expect(ok.stdout).toContain("buttons: PASS");
    expect(ok.stdout).toContain("✓ beats");
    expect(ok.status).toBe(0);

    // A beat nothing marked, at a length nothing asked for: two clauses, both
    // named, and an exit code CI can read.
    writeFileSync(beats, `${JSON.stringify([{ label: "filtered" }])}\n`);
    const bad = run(["review", "buttons", "--beats", "beats.json"], dir);
    expect(bad.stdout).toContain("buttons: FAIL");
    expect(bad.stdout).toContain('"filtered"');
    expect(bad.stdout).toContain("outside 9 to 11s");
    expect(bad.status).toBe(1);
  });

  /**
   * `--cwd`, as a monorepo meets it: run from somewhere that is not the app.
   * Each test runs the CLI from an empty directory beside the app, so nothing
   * it finds can have come from where it runs.
   */
  test("--cwd works in the directory it names, as if run there", () => {
    const dir = appDirWithRecording([
      { frame: 0, label: "open /buttons.html" },
      { frame: 79, label: "after click" },
    ]);
    writeFileSync(
      join(dir, "beats.json"),
      `${JSON.stringify([{ label: "after click", expect: "the counter reads 1" }])}\n`,
    );
    const elsewhere = mkdtempSync(join(tmpdir(), "versioncam-elsewhere-"));

    // Before the command's name, relative to where the command runs, with the
    // beat sheet's path relative to the directory it names and not to here.
    const review = run(
      [
        "--cwd",
        relative(elsewhere, dir),
        "review",
        "buttons",
        "--beats",
        "beats.json",
        "--min",
        "1",
        "--max",
        "3",
      ],
      elsewhere,
    );
    expect(review.stdout).toContain("buttons: PASS");
    expect(review.status).toBe(0);

    // After it: where the reviewer, allowed `npx versioncam frame *` and
    // nothing else, has to put it.
    const frame = run(["frame", "buttons", "10", `--cwd=${dir}`], elsewhere);
    expect(frame.status).toBe(0);
    const file = frame.stdout.trim();
    expect(file.endsWith("buttons-frame-10.png")).toBe(true);
    expect(realpathSync(file).startsWith(realpathSync(dir))).toBe(true);
  });

  test("--cwd reads the environment files of the directory it names", () => {
    // Loaded after the move, not before: a sign-in's variables sit beside the
    // config they are for.
    const dir = appDir();
    writeFileSync(
      join(dir, "versioncam.config.ts"),
      `import { defineRecorder } from "versioncam";\n` +
        `export default defineRecorder({ baseUrl: process.env.VERSIONCAM_TEST_URL ?? "http://example.test" });\n`,
    );
    writeFileSync(
      join(dir, ".env.recording"),
      "VERSIONCAM_TEST_URL=http://from-env-recording.test\n",
    );
    const elsewhere = mkdtempSync(join(tmpdir(), "versioncam-elsewhere-"));
    const { status, stdout } = run(["doctor", "--cwd", dir], elsewhere);
    expect(stdout).toContain("http://from-env-recording.test");
    // Nothing serves it; the point is only which address was asked.
    expect(status).toBe(1);
  });

  test("--cwd refuses a directory whose own versioncam is another one", () => {
    // What `npx` does from above an app that has versioncam in its own
    // node_modules: it runs another copy, or downloads the latest, and that
    // copy would record with a Chromium the app never pinned.
    const dir = mkdtempSync(join(tmpdir(), "versioncam-other-"));
    const other = join(dir, "node_modules", "versioncam");
    mkdirSync(other, { recursive: true });
    writeFileSync(
      join(other, "package.json"),
      '{ "name": "versioncam", "version": "0.0.1" }\n',
    );
    writeFileSync(
      join(dir, "versioncam.config.ts"),
      'export default { baseUrl: "http://example.test" };\n',
    );
    const elsewhere = mkdtempSync(join(tmpdir(), "versioncam-elsewhere-"));

    const { status, stdout, stderr } = run(["doctor", "--cwd", dir], elsewhere);
    expect(status).toBe(1);
    expect(stderr).toContain(
      `its own versioncam 0.0.1 in ${realpathSync(other)}`,
    );
    expect(stderr).toContain("never below");
    expect(stderr).toContain("then the same command without --cwd");
    // Refused before the command began.
    expect(stdout).toBe("");
  });

  test("--cwd says what is wrong with the directory it was given", () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "versioncam-elsewhere-"));

    const missing = run(["doctor", "--cwd", "no-such-app"], elsewhere);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("names a directory that doesn't exist");
    expect(missing.stderr).toContain("no-such-app");

    const left = run(["doctor", "--cwd"], elsewhere);
    expect(left.status).toBe(1);
    expect(left.stderr).toContain("`--cwd` needs a directory");
  });

  test("dsl prints the reference, and every method in it is real", () => {
    const { status, stdout } = run(["dsl"], PACKAGE);
    expect(status).toBe(0);
    expect(stdout).toContain("byTestId");
    expect(stdout).toContain("camera.zoom");
    // `drag` is here now, and was not for months while the README claimed it.
    // The guarantee is not that any particular method exists — `dsl.spec.ts`
    // enforces that this list and the session agree — it is that reading this
    // output is never how you learn about a method that is not there.
    expect(stdout).toContain("drag(");
  });

  /**
   * `init` copies prompts into a repository, so the interesting behaviour is
   * what it does the second time: a plugin update must never silently discard
   * a file someone has edited.
   */
  test("init installs the skill and the reviewer, and will not clobber them", () => {
    const dir = mkdtempSync(join(tmpdir(), "versioncam-init-"));
    const skill = join(dir, ".claude", "skills", "versioncam", "SKILL.md");
    const reviewer = join(dir, ".claude", "agents", "versioncam-reviewer.md");

    // It needs no config: the first run of the skill writes that.
    const first = run(["init"], dir);
    expect(first.status).toBe(0);
    for (const file of [
      "SKILL.md",
      "authoring.md",
      "onboarding.md",
      "platform.md",
    ]) {
      expect(first.stdout).toContain(
        join(".claude", "skills", "versioncam", file),
      );
    }
    expect(first.stdout).toContain(
      join(".claude", "agents", "versioncam-reviewer.md"),
    );
    expect(readFileSync(reviewer, "utf8")).toContain(
      "name: versioncam-reviewer",
    );
    expect(first.stdout).toContain(
      'The skill is installed. To make a clip, ask your agent: /versioncam "<what the clip should show>"',
    );
    expect(first.stdout).toContain(
      "The first run writes versioncam.config.ts, then checks that the app starts and that versioncam records it the same way twice.",
    );
    // Not in a repository, so not below one's root either.
    expect(first.stdout).not.toContain("Claude Code loads the skill");
    // No config stub: the first run writes the real one.
    expect(existsSync(join(dir, "versioncam.config.ts"))).toBe(false);

    writeFileSync(skill, "edited by hand");

    const second = run(["init"], dir);
    expect(second.status).toBe(1);
    expect(second.stderr).toContain(join("versioncam", "SKILL.md"));
    expect(second.stderr).toContain("--force");
    expect(readFileSync(skill, "utf8")).toBe("edited by hand");

    const forced = run(["init", "--force"], dir);
    expect(forced.status).toBe(0);
    expect(readFileSync(skill, "utf8")).toContain("name: versioncam");
  });

  test("init refuses the lot when any one file is already there", () => {
    // Half an install is the bad outcome: a new skill beside an old reviewer
    // fails in the middle of a round instead of at the copy.
    const dir = mkdtempSync(join(tmpdir(), "versioncam-init-"));
    const reviewer = join(dir, ".claude", "agents", "versioncam-reviewer.md");
    mkdirSync(dirname(reviewer), { recursive: true });
    writeFileSync(reviewer, "someone else's reviewer");

    const { status, stderr } = run(["init"], dir);
    expect(status).toBe(1);
    expect(stderr).toContain("versioncam-reviewer.md");
    expect(stderr).toContain("init copied nothing");
    expect(existsSync(join(dir, ".claude", "skills", "versioncam"))).toBe(
      false,
    );
  });

  test("init --into puts the skill, reviewer and all, where another host looks", () => {
    const dir = mkdtempSync(join(tmpdir(), "versioncam-init-"));
    const { status, stdout } = run(["init", "--into", "agent-skills"], dir);
    expect(status).toBe(0);
    const target = join(dir, "agent-skills", "versioncam");
    for (const file of [
      "SKILL.md",
      "authoring.md",
      "onboarding.md",
      "platform.md",
      "versioncam-reviewer.md",
    ]) {
      expect(existsSync(join(target, file))).toBe(true);
    }
    // It says where the reviewer went, and touches nothing of Claude Code's.
    expect(stdout).toContain(
      join("agent-skills", "versioncam", "versioncam-reviewer.md"),
    );
    expect(existsSync(join(dir, ".claude"))).toBe(false);
  });

  test("init below a repository root says where Claude Code finds the skill", () => {
    // A session started at the root loads a skill further down only once it
    // has read a file there. That is the monorepo that invoked /versioncam
    // at its root and ran it there, far from the app's config.
    const root = mkdtempSync(join(tmpdir(), "versioncam-init-"));
    mkdirSync(join(root, ".git"));
    const app = join("apps", "web");
    mkdirSync(join(root, app), { recursive: true });

    // From the root, pointed at the app: it installs into the app.
    const { status, stdout } = run(["init", "--cwd", app], root);
    expect(status).toBe(0);
    expect(
      existsSync(
        join(root, app, ".claude", "skills", "versioncam", "SKILL.md"),
      ),
    ).toBe(true);
    expect(existsSync(join(root, ".claude"))).toBe(false);
    expect(stdout).toContain(
      `Claude Code loads the skill in a session started in ${app} or below it.`,
    );
    expect(stdout).toContain(`reading or editing a file in ${app}.`);
  });

  test("init --claude is gone, and says what replaced it", () => {
    const dir = mkdtempSync(join(tmpdir(), "versioncam-init-"));
    const { status, stderr } = run(["init", "--claude"], dir);
    expect(status).toBe(1);
    expect(stderr).toContain("`--claude` no longer exists");
    expect(stderr).toContain("--into");
    expect(existsSync(join(dir, ".claude"))).toBe(false);
  });
});

test.describe("flags", () => {
  test("a flag the command does not read is refused, not ignored", () => {
    // `stability --fulll` used to run a draft and print "stable".
    const typo = run(["stability", "--fulll"], PACKAGE);
    expect(typo.status).toBe(1);
    expect(typo.stderr).toContain("--fulll");
    expect(typo.stderr).toContain("versioncam stability");
  });

  test("a viewport that is not width by height is refused", () => {
    const bad = run(["inspect", "/", "--viewport", "phone"], PACKAGE);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("390x844");
  });
});
