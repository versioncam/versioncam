import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { saveCredential } from "../../cloud/credentials.js";
import {
  offerOf,
  runCi,
  secretsRead,
  withoutComments,
  workflow,
} from "./ci.js";

/**
 * `versioncam ci` in a throwaway repository, with GitHub's API and
 * version.cam's price list faked: nothing here touches the network.
 */

const FIXTURES = new URL("../../../test/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), "utf8");

/** Git with nothing of this machine's configuration, as in repository.test.ts. */
function gitEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    VERSIONCAM_API: "https://api.version.cam",
  };
}

type Answers = {
  /** GitHub's status for the repository, or "throw" for no answer at all. */
  github?: number | "throw";
  /** What `/v1/plans` answers; unset, it is unreachable. */
  plans?: unknown;
  /** What `/v1/accounts/acme/plan` answers; unset, it is unreachable. */
  account?: unknown;
};

type Run = { code: number; out: string; err: string; asked: string[] };

/** A repository with a config at `app` (from its root) and a lockfile at `lock`. */
function repository({
  app = "",
  lock = "" as string | null,
  remote = "https://github.com/acme/app.git" as string | null,
  git = true,
  config = "export default {};\n",
} = {}) {
  const home = mkdtempSync(join(tmpdir(), "versioncam-ci-home-"));
  const root = mkdtempSync(join(tmpdir(), "versioncam-ci-"));
  const env = gitEnv(home);
  const cwd = join(root, app);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "versioncam.config.ts"), config);
  if (lock !== null) writeFileSync(join(root, lock, "package-lock.json"), "{}");
  if (git) {
    execFileSync("git", ["init", "-q", root], { env });
    if (remote) {
      execFileSync("git", ["-C", root, "remote", "add", "origin", remote], {
        env,
      });
    }
  }
  return {
    root,
    cwd,
    env,
    async run(argv: string[], answers: Answers = {}): Promise<Run> {
      const out: string[] = [];
      const err: string[] = [];
      const asked: string[] = [];
      const fake = (async (url: string | URL | Request) => {
        const at = String(url);
        asked.push(at);
        if (at.startsWith("https://api.github.com/")) {
          if (answers.github === "throw" || answers.github === undefined) {
            throw new TypeError("fetch failed");
          }
          return new Response("{}", { status: answers.github });
        }
        if (at === "https://api.version.cam/v1/plans" && "plans" in answers) {
          return new Response(JSON.stringify(answers.plans), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (
          at === "https://api.version.cam/v1/accounts/acme/plan" &&
          "account" in answers
        ) {
          return new Response(JSON.stringify(answers.account), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        throw new TypeError("fetch failed");
      }) as typeof fetch;
      const code = await runCi(argv, {
        cwd,
        env,
        out: (text) => out.push(text),
        err: (text) => err.push(text),
        fetch: fake,
      });
      return { code, out: out.join(""), err: err.join(""), asked };
    },
  };
}

const WRITTEN = join(".github", "workflows", "versioncam.yml");

const PUBLIC =
  "Wrote .github/workflows/versioncam.yml.\n" +
  "Commit it and push. On the first push to main, GitHub Actions records your clips and publishes them to version.cam, " +
  "and this repository's clips get permanent links at clips.version.cam/acme/app/<clip>. " +
  "On every pull request, the workflow checks the clips and fails the build when one no longer matches the app.\n";
const INSTALL =
  "If your app needs more than `npm ci` to start, change the install step before you push.\n";

describe("versioncam ci", () => {
  it("writes the workflow at the repository's root, byte for byte the template", async () => {
    const repo = repository();
    const { code, out, err } = await repo.run([], { github: 200 });
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(readFileSync(join(repo.root, WRITTEN), "utf8")).toBe(
      fixture("workflow.yml"),
    );
    expect(out).toBe(PUBLIC + INSTALL);
  });

  it("points the Action at a config below the root, and npm ci at the lockfile", async () => {
    // A workspace: the lockfile at the root, the app below it, as in this
    // repository's own example.
    const workspace = repository({ app: "examples/demo-app", lock: "" });
    expect((await workspace.run([], { github: 200 })).code).toBe(0);
    expect(readFileSync(join(workspace.root, WRITTEN), "utf8")).toBe(
      fixture("workflow-nested.yml"),
    );
    expect(existsSync(join(workspace.cwd, ".github"))).toBe(false);

    // An app with a lockfile of its own installs there.
    const own = repository({ app: "web", lock: "web" });
    await own.run([], { github: 200 });
    const text = readFileSync(join(own.root, WRITTEN), "utf8");
    expect(text).toContain(
      "          cache-dependency-path: web/package-lock.json\n" +
        "      - run: npm ci\n" +
        "        working-directory: web\n",
    );
    expect(text).toContain(
      "          mode: publish\n          working-directory: web\n",
    );
  });

  it("leaves a workflow that is there alone, and exits 1", async () => {
    const repo = repository();
    mkdirSync(join(repo.root, ".github", "workflows"), { recursive: true });
    writeFileSync(join(repo.root, WRITTEN), "mine\n");
    const { code, out, err } = await repo.run([], { github: 200 });
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe(
      ".github/workflows/versioncam.yml already exists. " +
        "`npx versioncam ci --print` shows what this command would write, and `--force` replaces the file.\n",
    );
    expect(readFileSync(join(repo.root, WRITTEN), "utf8")).toBe("mine\n");
  });

  it("replaces it with --force", async () => {
    const repo = repository();
    mkdirSync(join(repo.root, ".github", "workflows"), { recursive: true });
    writeFileSync(join(repo.root, WRITTEN), "mine\n");
    expect((await repo.run(["--force"], { github: 200 })).code).toBe(0);
    expect(readFileSync(join(repo.root, WRITTEN), "utf8")).toBe(
      fixture("workflow.yml"),
    );
  });

  it("prints the workflow with --print, and writes and asks nothing", async () => {
    const repo = repository();
    const { code, out, asked } = await repo.run(["--print"], { github: 200 });
    expect(code).toBe(0);
    expect(out).toBe(fixture("workflow.yml"));
    expect(asked).toEqual([]);
    expect(existsSync(join(repo.root, ".github"))).toBe(false);
  });

  it("uses the remote's default branch when git knows it", async () => {
    const repo = repository();
    execFileSync(
      "git",
      [
        "-C",
        repo.root,
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/trunk",
      ],
      { env: repo.env },
    );
    const { out } = await repo.run(["--print"]);
    expect(out).toBe(
      fixture("workflow.yml")
        .replace("branches: [main]", "branches: [trunk]")
        .replace("# On main:", "# On trunk:"),
    );
  });

  // The trial's window, open whenever this runs, and checkout closed: as
  // version.cam's price list says it in December 2026.
  const december = {
    plans: [],
    beta: { opens: "2000-01-01", until: "2998-12-31", days: 30 },
    checkout: { opens: "2027-01-01" },
    founding: {
      percentOff: 50,
      months: null,
      customers: 100,
      until: "2999-01-31",
      left: 87,
    },
    privateBeta: null,
  };
  const PRIVATE =
    "This repository is private. The workflow will still check your clips on every pull request. ";
  const APP_STEP =
    "install the Versioncam GitHub App on this repository at https://github.com/apps/versioncam, so version.cam knows who may see the clips";

  it("asks GitHub without a token, and says how a private repository gets its clips hosted", async () => {
    const repo = repository();
    const trial = await repo.run([], { github: 404, plans: december });
    expect(trial.code).toBe(0);
    expect(trial.out).toBe(
      PUBLIC +
        PRIVATE +
        "version.cam hosts clips from private repositories on the Pro plan. " +
        "A new account has Pro for free for 30 days, with no card. " +
        "In this order: run `npx versioncam cloud login` to create your account; " +
        `then ${APP_STEP}; then push to main. ` +
        "To keep Pro after that: https://app.version.cam/upgrade?account=acme (checkout opens on 1 January 2027).\n" +
        INSTALL,
    );
    expect(trial.asked).toEqual([
      "https://api.github.com/repos/acme/app",
      "https://api.version.cam/v1/plans",
    ]);
    expect(trial.out).not.toMatch(/beta|first ten|email|write to/i);
  });

  it("says when the account's free Pro ends, when this machine is signed in", async () => {
    const repo = repository();
    saveCredential(repo.env, "https://api.version.cam", {
      token: "vc_made_up_for_the_test",
      login: "acme",
      expiresAt: "2999-01-01T00:00:00.000Z",
    });
    const signedIn = await repo.run([], {
      github: 404,
      plans: december,
      account: {
        account: "acme",
        plan: {
          name: "pro",
          title: "Pro",
          source: "beta",
          // Free Pro through 8 January, as the service sends it: the last
          // day at 10:30 UTC.
          until: "2027-01-08T10:30:00.000Z",
          quantity: 10,
        },
        upgrade: "https://app.version.cam/upgrade?account=acme",
        billing: null,
      },
    });
    expect(signedIn.out).toBe(
      PUBLIC +
        PRIVATE +
        "version.cam hosts clips from private repositories on the Pro plan, and acme has Pro for free until 8 January 2027. " +
        `In this order: ${APP_STEP}; then push to main. ` +
        "To keep Pro after that: https://app.version.cam/upgrade?account=acme (checkout opens on 1 January 2027).\n" +
        INSTALL,
    );
    // Signed in, but the account answers nothing: as if it were not.
    const unanswered = await repo.run(["--force"], {
      github: 404,
      plans: december,
    });
    expect(unanswered.out).toContain("A new account has Pro for free");
  });

  it("points to the upgrade page outside the trial's window, and never to the private beta", async () => {
    const closedWindow = {
      ...december,
      beta: { opens: null, closes: null, days: 30 },
    };
    const closed = await repository().run([], {
      github: 404,
      plans: closedWindow,
    });
    expect(closed.out).toBe(
      PUBLIC +
        PRIVATE +
        "version.cam hosts clips from private repositories on the Pro plan. " +
        "In this order: run `npx versioncam cloud login` to create your account; " +
        "switch to Pro at https://app.version.cam/upgrade?account=acme (checkout opens on 1 January 2027); " +
        `then ${APP_STEP}; then push to main.\n` +
        INSTALL,
    );

    // Checkout open, an older service's private beta, or no answer: the
    // upgrade page, and nothing of a beta or of writing to us.
    for (const plans of [
      { plans: [], checkout: null, privateBeta: null },
      { plans: [], privateBeta: { ask: "hello@version.cam" } },
      { plans: [] },
      undefined,
    ]) {
      const after = await repository().run(
        [],
        plans === undefined ? { github: 404 } : { github: 404, plans },
      );
      expect(after.out).toBe(
        PUBLIC +
          PRIVATE +
          "version.cam hosts clips from private repositories on the Pro plan. " +
          "In this order: run `npx versioncam cloud login` to create your account; " +
          "switch to Pro at https://app.version.cam/upgrade?account=acme; " +
          `then ${APP_STEP}; then push to main.\n` +
          INSTALL,
      );
    }
  });

  it("says what it cannot know when GitHub does not answer, or there is no GitHub remote", async () => {
    const unknown =
      "If the repository is private, its clips need the Pro plan; `npx versioncam cloud plan` says more once you are signed in.\n";
    for (const github of [500, 403, "throw"] as const) {
      const { code, out } = await repository().run([], { github });
      expect(code).toBe(0);
      expect(out).toBe(PUBLIC + unknown + INSTALL);
    }

    const elsewhere = repository({ remote: "https://gitlab.com/acme/app.git" });
    const { out, asked } = await elsewhere.run([], { github: 200 });
    expect(asked).toEqual([]);
    expect(out).toBe(
      PUBLIC.replace(
        "clips.version.cam/acme/app/",
        "clips.version.cam/<owner>/<repo>/",
      ) +
        "There is no GitHub remote named origin here. The workflow runs on GitHub Actions, so it does nothing until the repository is on GitHub.\n" +
        unknown +
        INSTALL,
    );
  });

  it("writes into the directory it runs in outside git, and says so", async () => {
    const loose = repository({ git: false });
    const { code, out } = await loose.run([]);
    expect(code).toBe(0);
    expect(out.split("\n")[0]).toBe(
      "This directory is not in a git repository, so the workflow goes here.",
    );
    expect(existsSync(join(loose.cwd, WRITTEN))).toBe(true);
  });

  it("says when there is no lockfile for npm ci", async () => {
    const { out } = await repository({ lock: null }).run([], { github: 200 });
    expect(out.trimEnd().split("\n").at(-1)).toBe(
      "There is no package-lock.json here or above it, and `npm ci` needs one. Change the install step to the one your package manager uses.",
    );
  });

  it("needs a config to point the workflow at", async () => {
    const repo = repository();
    const empty = mkdtempSync(join(tmpdir(), "versioncam-ci-empty-"));
    const err: string[] = [];
    const code = await runCi([], {
      cwd: empty,
      env: repo.env,
      out: () => undefined,
      err: (text) => void err.push(text),
      fetch: globalThis.fetch,
    });
    expect(code).toBe(1);
    expect(err.join("").split("\n")[0]).toBe(
      `No versioncam.config.ts in ${empty}.`,
    );
    expect(existsSync(join(empty, ".github"))).toBe(false);
  });
});

/** A config for an app recorded where it is deployed, as the README shows it. */
const DEPLOYED_CONFIG = `import { defineRecorder } from "versioncam";

export default defineRecorder({
  baseUrl: process.env.VERSIONCAM_BASE_URL ?? "http://localhost:3000",
  headers: {
    "x-vercel-protection-bypass": process.env.VERCEL_AUTOMATION_BYPASS_SECRET,
  },
  auth: {
    login: async (page) => {
      await page.getByLabel("Email").fill(process.env.RECORDING_USER ?? "");
      await page.getByLabel("Password").fill(process.env["RECORDING_PASS"] ?? "");
    },
  },
});
`;

describe("versioncam ci --deployed", () => {
  it("writes the workflow that waits for each commit's deployment, with the config's secrets", async () => {
    const repo = repository({ config: DEPLOYED_CONFIG });
    const { code, out, err } = await repo.run(["--deployed"], { github: 200 });
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(readFileSync(join(repo.root, WRITTEN), "utf8")).toBe(
      fixture("workflow-deployed.yml"),
    );
    expect(out).toBe(
      "Wrote .github/workflows/versioncam.yml.\n" +
        "On every pull request, the workflow records your clips against the pull request's Preview deployment and fails the build when one no longer matches the app. " +
        "On every push to main, it records them against that commit's Production deployment and publishes them to version.cam, " +
        "where this repository's clips get permanent links at clips.version.cam/acme/app/<clip>. " +
        "It doesn't build or start the app: it installs your packages, versioncam among them, and waits for your host to deploy.\n" +
        "Before you push:\n" +
        "- Add these repository secrets, which your config reads and the workflow passes to it: RECORDING_PASS, RECORDING_USER, VERCEL_AUTOMATION_BYPASS_SECRET. " +
        "They go in the repository's Settings, under Secrets and variables, then Actions.\n" +
        "- Make sure your host creates a GitHub deployment for each commit. " +
        "On Vercel, turn on deployment_status Events in the project's Settings, under Git: new projects start with it off. " +
        "If yours names its environments something other than Preview and Production, run this again with `--preview <name>` and `--production <name>` and `--force`.\n" +
        "Then commit the workflow and push.\n",
    );
  });

  it("records against the environments --preview and --production name", async () => {
    const repo = repository({ app: "apps/web", lock: "" });
    const { code } = await repo.run(
      [
        "--deployed",
        "--preview",
        "Preview - web",
        "--production",
        "Production - web",
      ],
      { github: 200 },
    );
    expect(code).toBe(0);
    const text = readFileSync(join(repo.root, WRITTEN), "utf8");
    expect(text).toContain(
      "        with:\n          deployment: Preview - web\n          working-directory: apps/web\n",
    );
    expect(text).toContain("          deployment: Production - web\n");
    expect(text).toContain(
      "          mode: publish\n          working-directory: apps/web\n",
    );
    // A config that reads no secret gets no env block.
    expect(text).not.toContain("env:");
  });

  it("refuses an environment YAML would have to quote, and the names without --deployed", async () => {
    const repo = repository();
    const quoted = await repo.run(["--deployed", "--preview", "Preview: web"]);
    expect(quoted.code).toBe(1);
    expect(quoted.err).toContain("--preview must be a GitHub environment name");
    const alone = await repo.run(["--preview", "Staging"]);
    expect(alone.code).toBe(1);
    expect(alone.err).toContain("Add `--deployed`.");
    expect(existsSync(join(repo.root, WRITTEN))).toBe(false);
  });

  it("says a config's webServer must stay off where the workflow records", async () => {
    const repo = repository({
      config:
        'export default { baseUrl: process.env.VERSIONCAM_BASE_URL ?? "http://localhost:3000", webServer: { command: "npm run dev" } };\n',
    });
    const { out } = await repo.run(["--deployed"], { github: 200 });
    expect(out).toContain(
      "- Your config has a `webServer`. In this workflow nothing should start the app",
    );
  });

  it("is today's workflow without the flag", async () => {
    const repo = repository({ config: DEPLOYED_CONFIG });
    await repo.run([], { github: 200 });
    expect(readFileSync(join(repo.root, WRITTEN), "utf8")).toBe(
      fixture("workflow.yml"),
    );
  });
});

describe("a config read without its comments", () => {
  it("drops line and block comments and keeps strings whole", () => {
    expect(
      withoutComments(
        [
          "// There is no webServer: the app is opened where it runs.",
          'const base = process.env.VERSIONCAM_BASE_URL ?? "http://localhost:3000"; // not a comment start',
          "/* process.env.OLD_TOKEN, before the move */ const quote = 'it\\'s // still a string';",
        ].join("\n"),
      ),
    ).toBe(
      [
        "",
        'const base = process.env.VERSIONCAM_BASE_URL ?? "http://localhost:3000"; ',
        "  const quote = 'it\\'s // still a string';",
      ].join("\n"),
    );
  });

  it("finds no webServer or secret that only a comment names", async () => {
    const repo = repository({
      config: [
        'import { defineRecorder } from "versioncam";',
        "export default defineRecorder({",
        "  // CI sets the address; there is no webServer, nothing starts the app.",
        '  baseUrl: process.env.VERSIONCAM_BASE_URL ?? "http://localhost:3000",',
        "  // headers: { authorization: process.env.OLD_TOKEN },",
        '  headers: { "x-vercel-protection-bypass": process.env.VERCEL_AUTOMATION_BYPASS_SECRET },',
        "});",
      ].join("\n"),
    });
    const { code, out } = await repo.run(["--deployed"], { github: 200 });
    expect(code).toBe(0);
    expect(out).not.toContain("webServer");
    expect(out).toContain(
      "which your config reads and the workflow passes to it: VERCEL_AUTOMATION_BYPASS_SECRET. ",
    );
  });
});

describe("the secrets a config reads", () => {
  it("are its process.env names, but never the runner's or versioncam's own", () => {
    expect(
      secretsRead(
        [
          "process.env.VERSIONCAM_BASE_URL",
          "process.env.VERSIONCAM_STORAGE_STATE",
          "process.env.GITHUB_SHA",
          "process.env.CI",
          "process.env.NODE_ENV",
          "process.env.STAGING_TOKEN",
          "process.env['CF_ACCESS_CLIENT_ID']",
          'process.env[ "CF_ACCESS_CLIENT_SECRET" ]',
          "process.env.STAGING_TOKEN",
        ].join("\n"),
      ),
    ).toEqual([
      "CF_ACCESS_CLIENT_ID",
      "CF_ACCESS_CLIENT_SECRET",
      "STAGING_TOKEN",
    ]);
  });
});

describe("what the price list says about buying now", () => {
  const now = new Date("2026-12-10T12:00:00.000Z");
  const answer = {
    plans: [],
    beta: { opens: "2026-12-02", until: "2027-01-31", days: 30 },
    checkout: { opens: "2027-01-01" },
    founding: {
      percentOff: 50,
      months: null,
      customers: 100,
      until: "2027-01-31",
      left: 87,
    },
  };

  it("is the trial, the day checkout opens and the founding price, as the service says them", () => {
    expect(offerOf(answer, now)).toEqual({
      trialDays: 30,
      checkoutOpens: "2027-01-01",
      founding: {
        percentOff: 50,
        customers: 100,
        until: "2027-01-31",
        left: 87,
      },
    });
  });

  it("says nothing the service did not, or that has ended", () => {
    const nothing = { trialDays: null, checkoutOpens: null, founding: null };
    // An older service, no answer, or something else.
    for (const plans of [
      { plans: [], privateBeta: { ask: "hello@version.cam" } },
      null,
      undefined,
      "Service Unavailable",
    ])
      expect(offerOf(plans, now)).toEqual(nothing);
    // After the window, after the last day (ended everywhere, noon UTC on
    // 1 February), with no places left, or with no count.
    expect(
      offerOf(answer, new Date("2027-02-01T11:59:00.000Z")).founding,
    ).not.toBeNull();
    // The window's last day, 31 January, counts until it has ended
    // everywhere, as the founding price's does.
    expect(
      offerOf(answer, new Date("2027-02-01T11:59:00.000Z")).trialDays,
    ).toBe(30);
    // An older service's window, an instant it closes at, is read as it was.
    expect(
      offerOf(
        { beta: { opens: "2026-12-02", closes: "2027-02-01", days: 30 } },
        new Date("2027-01-31T23:00:00.000Z"),
      ).trialDays,
    ).toBe(30);
    const february = new Date("2027-02-01T12:00:00.000Z");
    expect(offerOf(answer, february)).toMatchObject({
      trialDays: null,
      founding: null,
    });
    expect(
      offerOf({ ...answer, founding: { ...answer.founding, left: 0 } }, now)
        .founding,
    ).toBeNull();
    // The service could not count them: no number, so no founding line.
    expect(
      offerOf({ ...answer, founding: { ...answer.founding, left: null } }, now)
        .founding,
    ).toBeNull();
    // Fields that are not what they say.
    expect(
      offerOf(
        {
          beta: { opens: "2026-12-02", until: "2027-01-31", days: "30" },
          checkout: { opens: "soon; rm -rf /" },
          founding: { ...answer.founding, until: "whenever" },
        },
        now,
      ),
    ).toEqual(nothing);
  });
});

describe("the template", () => {
  it("is the fixture at the root, on main", () => {
    expect(workflow({ branch: "main", app: "", install: "" })).toBe(
      fixture("workflow.yml"),
    );
  });
});
