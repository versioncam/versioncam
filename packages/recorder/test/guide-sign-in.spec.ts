import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clip, runClip } from "../src/driver/clip.js";
import { launchBrowser } from "../src/driver/launch.js";
import { CONTROLS_FILE } from "../src/driver/reports.js";
import { readTrack, trackRenderOf } from "../src/guide/track.js";
import type { ResolvedConfig } from "../src/config.js";
import { testConfig } from "./support.js";

/**
 * A guide of a clip whose app needs a sign-in, recorded beside a replay.
 *
 * Beside a replay, `open` signs in on a load of its own and films a second
 * one, so the hook's page and the filmed page are two different documents.
 * A guide reads the names of the controls a clip uses, and keeps the steps
 * and beats of what was filmed. This checks the two work together: the
 * names come from the page the clip films, never from the sign-in form the
 * hook filled; the track is the one the same clip has with no hook at all,
 * so the sign-in adds no step and no beat; and neither the replay file nor
 * `controls.json` holds the sign-in or its password.
 *
 * A real server, because a replay records what goes over the network, and
 * the sign-in has to set a cookie the filmed load is let in by.
 */

const PASSWORD = "guide-test-password-6c2e";

let server: Server;
let baseUrl = "";
/** Whether the members page sends a visitor without a session to sign in. */
let signInRequired = true;
/** Every path the app was asked for, in order. */
const seen: string[] = [];
let counted = 0;

test.beforeAll(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    seen.push(path);
    if (path === "/members.html") {
      if (
        signInRequired &&
        !/\bsession=1\b/.test(request.headers.cookie ?? "")
      ) {
        response.writeHead(302, { location: "/sign-in-form.html" });
        response.end();
        return;
      }
      // The page the clip uses: a field, a button, and an answer from the
      // app's API, which is what the replay records.
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html><body>
        <label>Note <input name="note"></label>
        <button type="button">Save</button>
        <p data-testid="count">waiting</p>
        <script>
          fetch("/api/count").then((r) => r.json()).then((a) => {
            document.querySelector("[data-testid=count]").textContent = a.text;
          });
        </script>
      </body></html>`);
    } else if (path === "/sign-in-form.html") {
      // Controls of its own, which the guide must never name.
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html><body>
        <form method="post" action="/api/session">
          <input type="password" name="password" aria-label="Password">
          <button>Sign in</button>
        </form>
      </body></html>`);
    } else if (path === "/api/session") {
      let sent = "";
      request.on("data", (chunk: Buffer) => (sent += chunk.toString("utf8")));
      request.on("end", () => {
        if (sent !== `password=${PASSWORD}`) {
          response.writeHead(403).end();
          return;
        }
        response.writeHead(303, {
          location: "/members.html",
          "set-cookie": "session=1; Path=/",
        });
        response.end();
      });
    } else if (path === "/api/count") {
      counted += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ text: `answer ${counted}` }));
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(() => {
  server?.close();
});

const members = clip(
  "members-guide",
  { title: "Save a note", seed: 5, guide: true },
  async (s) => {
    await s.open("/members.html");
    await s.typeInto(s.byLabel("Note"), "hello");
    await s.click(s.byRole("button", { name: "Save" }));
    await s.hold(300);
  },
);

/** The README's hook: sign in if the app sent us to its form, and wait. */
async function login(page: Page): Promise<void> {
  if (!new URL(page.url()).pathname.startsWith("/sign-in")) return;
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
}

test("a guide beside a login hook and a replay names only the filmed page's controls", async () => {
  const browser = await launchBrowser();
  const signedIn: ResolvedConfig = testConfig({
    baseUrl,
    replay: {
      record: ["**/api/**"],
      dir: mkdtempSync(join(tmpdir(), "versioncam-guide-replay-")),
    },
    auth: { login },
  });
  const open: ResolvedConfig = testConfig({
    baseUrl,
    replay: {
      record: ["**/api/**"],
      dir: mkdtempSync(join(tmpdir(), "versioncam-guide-replay-")),
    },
  });
  try {
    signInRequired = true;
    seen.length = 0;
    await runClip(browser, signedIn, members, { replay: "record" });
    // The hook signed in, for real, and the clip filmed a second load.
    expect(seen).toContain("/api/session");
    expect(seen.filter((path) => path === "/members.html")).toHaveLength(3);

    signInRequired = false;
    await runClip(browser, open, members, { replay: "record" });
  } finally {
    await browser.close();
  }

  const recording = join(signedIn.recordingsDir, members.id);
  const track = readTrack(recording, trackRenderOf(signedIn));
  expect(track?.steps.map((step) => step.sentence)).toEqual([
    'Type "hello" into **Note**.',
    "Click **Save**.",
  ]);

  // The sign-in adds no step and no beat, and moves none: the track is the
  // one the same clip has on an app that asks for no sign-in.
  const without = readTrack(
    join(open.recordingsDir, members.id),
    trackRenderOf(open),
  );
  expect(track).toEqual(without);

  // Neither the names the guide read nor the replay hold the sign-in.
  const controls = readFileSync(join(recording, CONTROLS_FILE), "utf8");
  expect(controls).not.toContain("Password");
  expect(controls).not.toContain("Sign in");
  expect(controls).not.toContain(PASSWORD);
  const har = readFileSync(
    join(signedIn.replay!.dir, `${members.id}.har`),
    "utf8",
  );
  expect(har).toContain("/api/count");
  expect(har).not.toContain("/api/session");
  expect(har).not.toContain(PASSWORD);
});
