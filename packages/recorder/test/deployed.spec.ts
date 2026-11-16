import { expect, test } from "@playwright/test";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clip, runClip } from "../src/driver/clip.js";
import { launchBrowser } from "../src/driver/launch.js";
import { testConfig } from "./support.js";

/**
 * Recording a deployed app: the config's `headers` on the app's requests
 * and on no other host's, a sign-in that never reaches a replay file, and a
 * replay that answers the app on whatever host it is deployed to.
 *
 * Two real servers on two origins, each writing down the headers of every
 * request it gets: the app, and a host the app's page loads an image from
 * and redirects to, standing in for a font host, an analytics script and an
 * identity provider. What each server received is the test.
 */

const SECRET = "bypass-secret-7f3a9c";
const PASSWORD = "test-account-password-41d9";

type Seen = { path: string; headers: IncomingHttpHeaders };
let app: Server;
let other: Server;
let appUrl = "";
let otherUrl = "";
const seen: { app: Seen[]; other: Seen[] } = { app: [], other: [] };
let answered = 0;
/** How many times `/api/count` has answered: each answer says which it is. */
let counted = 0;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test.beforeAll(async () => {
  app = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    seen.app.push({ path, headers: request.headers });
    if (path === "/page.html") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html><body>
        <img src="${otherUrl}/pixel.png" width="1" height="1">
        <p data-testid="answer">waiting</p>
        <script>
          fetch("/api/answer").then((r) => r.json()).then((a) => {
            document.querySelector("[data-testid=answer]").textContent = a.text;
          });
        </script>
      </body></html>`);
    } else if (path === "/api/answer") {
      answered += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ text: "answered" }));
    } else if (path === "/api/sign-in") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ signedIn: true }));
    } else if (path === "/sign-in") {
      // An app sending its sign-in to an identity provider on another host.
      response.writeHead(302, { location: `${otherUrl}/authorize` });
      response.end();
    } else if (path === "/ready.html") {
      // A page that asks once its document is parsed, as a `defer` script or
      // a framework's start does: the last moment before a login hook runs.
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html><body>
        <p data-testid="answer">waiting</p>
        <script>
          document.addEventListener("DOMContentLoaded", () => {
            fetch("/api/answer").then((r) => r.json()).then((a) => {
              document.querySelector("[data-testid=answer]").textContent = a.text;
            });
          });
        </script>
      </body></html>`);
    } else if (path === "/members.html") {
      // An app with accounts: a visitor who is not signed in is sent to the
      // sign-in form, and back here once they are.
      if (!/\bsession=1\b/.test(request.headers.cookie ?? "")) {
        response.writeHead(302, { location: "/sign-in-form.html" });
        response.end();
        return;
      }
      // The image holds the page's load event back, as a real page's do, so
      // a hook waiting for the page is still waiting when the page asks.
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html><body>
        <img src="/slow.png" width="1" height="1">
        <p data-testid="count">waiting</p>
        <script>
          fetch("/api/count").then((r) => r.json()).then((a) => {
            document.querySelector("[data-testid=count]").textContent = a.text;
          });
        </script>
      </body></html>`);
    } else if (path === "/sign-in-form.html") {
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
    } else if (path === "/slow.png") {
      setTimeout(() => {
        response.writeHead(200, { "content-type": "image/png" });
        response.end();
      }, 150);
    } else {
      response.writeHead(404).end();
    }
  });
  other = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    seen.other.push({ path, headers: request.headers });
    if (path === "/authorize") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<p>Sign in with the provider</p>");
    } else {
      response.writeHead(200, { "content-type": "image/png" });
      response.end();
    }
  });
  appUrl = await listen(app);
  otherUrl = await listen(other);
});

test.afterAll(() => {
  app.close();
  other.close();
});

test.beforeEach(() => {
  seen.app.length = 0;
  seen.other.length = 0;
});

test("the headers reach the app's requests, no other host's, and no replay file", async () => {
  const browser = await launchBrowser();
  const dir = mkdtempSync(join(tmpdir(), "versioncam-headers-"));
  try {
    await runClip(
      browser,
      testConfig({
        baseUrl: appUrl,
        headers: { "X-Test-Bypass": SECRET, "x-test-empty": "" },
        replay: { record: ["**/api/**"], dir },
      }),
      clip("headers", { title: "Headers" }, async (s) => {
        await s.open("/page.html");
        await s.hold(100);
        expect(
          await s.offCamera((page) => page.getByTestId("answer").innerText()),
        ).toBe("answered");
      }),
      { replay: "record" },
    );

    const paths = seen.app.map((r) => r.path);
    expect(paths).toContain("/page.html");
    expect(paths).toContain("/api/answer");
    for (const request of seen.app) {
      expect(request.headers["x-test-bypass"]).toBe(SECRET);
      expect(request.headers["x-test-empty"]).toBeUndefined();
    }
    expect(seen.other.map((r) => r.path)).toContain("/pixel.png");
    for (const request of seen.other) {
      expect(request.headers["x-test-bypass"]).toBeUndefined();
    }

    // The replay fetched /api/answer with the header (the server saw it,
    // above) and wrote down neither its value nor its name.
    const files = readdirSync(dir);
    expect(files).toEqual(["headers.har"]);
    const har = readFileSync(join(dir, "headers.har"), "utf8");
    expect(har).toContain("/api/answer");
    expect(har).not.toContain(SECRET);
    expect(har.toLowerCase()).not.toContain('"x-test-bypass"');
    expect(har).toContain("the config's headers (x-test-bypass, x-test-empty)");
  } finally {
    await browser.close();
  }
});

test("a redirect that takes the headers to another host is named", async () => {
  // The one way they leave the app's origin: Chromium keeps a request's
  // headers through its redirects, and no route sees the hop.
  const browser = await launchBrowser();
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
  try {
    await runClip(
      browser,
      testConfig({ baseUrl: appUrl, headers: { "X-Test-Bypass": SECRET } }),
      clip("headers-redirect", { title: "Redirect" }, async (s) => {
        await s.open("/sign-in");
        await s.hold(100);
      }),
    );
    const host = new URL(otherUrl).host;
    const said = warned.join("\n");
    expect(said).toContain(`redirected a request to ${host}`);
    expect(said).toContain("X-Test-Bypass");
    expect(said).not.toContain(SECRET);
    // What the warning says happened, happened.
    expect(
      seen.other.find((r) => r.path === "/authorize")?.headers["x-test-bypass"],
    ).toBe(SECRET);
  } finally {
    console.warn = warn;
    await browser.close();
  }
});

test("a config whose headers are all empty sends none and says nothing", async () => {
  const browser = await launchBrowser();
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
  try {
    await runClip(
      browser,
      testConfig({ baseUrl: appUrl, headers: { "X-Test-Bypass": "" } }),
      clip("headers-empty", { title: "Empty" }, async (s) => {
        await s.open("/sign-in");
        await s.hold(100);
      }),
    );
    for (const request of [...seen.app, ...seen.other]) {
      expect(request.headers["x-test-bypass"]).toBeUndefined();
    }
    expect(warned.join("\n")).not.toContain("headers:");
  } finally {
    console.warn = warn;
    await browser.close();
  }
});

test("a sign-in in the login hook goes to the app and never into a replay", async () => {
  // A replay writes request bodies down, and a sign-in's body holds the
  // password: on 2026-11-10 one landed in a HAR this way (WP20, A1).
  const browser = await launchBrowser();
  const dir = mkdtempSync(join(tmpdir(), "versioncam-sign-in-"));
  try {
    await runClip(
      browser,
      testConfig({
        baseUrl: appUrl,
        replay: { record: ["**/api/**"], dir },
        auth: {
          login: async (page) => {
            await page.evaluate(async (password) => {
              await fetch("/api/sign-in", {
                method: "POST",
                headers: {
                  "content-type": "application/x-www-form-urlencoded",
                },
                body: `email=demo%40example.com&password=${password}`,
              });
            }, PASSWORD);
          },
        },
      }),
      clip("sign-in", { title: "Sign in" }, async (s) => {
        await s.open("/page.html");
        await s.hold(100);
      }),
      { replay: "record" },
    );
    expect(seen.app.map((r) => r.path)).toContain("/api/sign-in");
    const har = readFileSync(join(dir, "sign-in.har"), "utf8");
    expect(har).toContain("/api/answer");
    expect(har).not.toContain("/api/sign-in");
    expect(har).not.toContain(PASSWORD);
  } finally {
    await browser.close();
  }
});

test("what a page asks for as it finishes loading is recorded, login hook or not", async () => {
  // The same sign-in as above, and a page that asks a moment later than
  // that one does: on `DOMContentLoaded`, which is also what `open` waits
  // for before it calls the hook. Until 0.8.1 the hook had begun by the time
  // this request reached the recorder, so it was taken for the hook's own
  // and never written down.
  const browser = await launchBrowser();
  const dir = mkdtempSync(join(tmpdir(), "versioncam-ready-"));
  try {
    await runClip(
      browser,
      testConfig({
        baseUrl: appUrl,
        replay: { record: ["**/api/**"], dir },
        auth: {
          login: async (page) => {
            await page.evaluate(async (password) => {
              await fetch("/api/sign-in", {
                method: "POST",
                headers: {
                  "content-type": "application/x-www-form-urlencoded",
                },
                body: `email=demo%40example.com&password=${password}`,
              });
            }, PASSWORD);
          },
        },
      }),
      clip("ready", { title: "Ready" }, async (s) => {
        await s.open("/ready.html");
        await s.hold(100);
      }),
      { replay: "record" },
    );
    expect(seen.app.map((r) => r.path)).toContain("/api/sign-in");
    const har = readFileSync(join(dir, "ready.har"), "utf8");
    expect(har).toContain("/api/answer");
    expect(har).not.toContain("/api/sign-in");
    expect(har).not.toContain(PASSWORD);
  } finally {
    await browser.close();
  }
});

test("a login hook that returns before its sign-in is sent keeps it out of the replay", async () => {
  // A hook should wait until the app is signed in, and not every hook does.
  // This one is back before its request has reached anything, and until
  // 0.8.1 the request then arrived as one of the clip's: the password was
  // written into the replay file on every run.
  const browser = await launchBrowser();
  const dir = mkdtempSync(join(tmpdir(), "versioncam-early-"));
  try {
    await runClip(
      browser,
      testConfig({
        baseUrl: appUrl,
        replay: { record: ["**/api/**"], dir },
        auth: {
          login: async (page) => {
            await page.evaluate((password) => {
              void fetch("/api/sign-in", {
                method: "POST",
                headers: {
                  "content-type": "application/x-www-form-urlencoded",
                },
                body: `email=demo%40example.com&password=${password}`,
              });
            }, PASSWORD);
          },
        },
      }),
      clip("early", { title: "Early" }, async (s) => {
        await s.open("/page.html");
        await s.hold(100);
      }),
      { replay: "record" },
    );
    // The sign-in was not cut off by the second load: the app got it.
    expect(seen.app.map((r) => r.path)).toContain("/api/sign-in");
    const har = readFileSync(join(dir, "early.har"), "utf8");
    expect(har).toContain("/api/answer");
    expect(har).not.toContain("/api/sign-in");
    expect(har).not.toContain(PASSWORD);
  } finally {
    await browser.close();
  }
});

test("the page a sign-in lands on is recorded, and replayed on the next run", async () => {
  // The hook the README gives: sign in if the app sent us to its sign-in
  // page, and wait until it has sent us back. The app loads the page the
  // visitor asked for while the hook is still waiting, so until 0.8.1 what
  // that page asked for went to the app unrecorded, on every run, and the
  // clip showed whatever the app answered that day.
  const browser = await launchBrowser();
  const dir = mkdtempSync(join(tmpdir(), "versioncam-members-"));
  const config = () =>
    testConfig({
      baseUrl: appUrl,
      replay: { record: ["**/api/**"], dir },
      auth: {
        login: async (page) => {
          if (!new URL(page.url()).pathname.startsWith("/sign-in")) return;
          await page.getByLabel("Password").fill(PASSWORD);
          await page.getByRole("button", { name: "Sign in" }).click();
          await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
        },
      },
    });
  let shown = "";
  const body = clip("members", { title: "Members" }, async (s) => {
    await s.open("/members.html");
    await s.hold(100);
    shown = await s.offCamera((page) => page.getByTestId("count").innerText());
  });
  try {
    await runClip(browser, config(), body, { replay: "record" });
    expect(seen.app.map((r) => r.path)).toContain("/api/session");
    const text = readFileSync(join(dir, "members.har"), "utf8");
    expect(text).not.toContain("/api/session");
    expect(text).not.toContain(PASSWORD);
    const har = JSON.parse(text) as {
      log: {
        entries: {
          request: { url: string };
          response: { content: { text: string } };
        }[];
      };
    };
    const counts = har.log.entries.filter((entry) =>
      entry.request.url.endsWith("/api/count"),
    );
    expect(counts).toHaveLength(1);
    // The answer in the file is the one the filmed page showed.
    const recorded = (
      JSON.parse(counts[0].response.content.text) as {
        text: string;
      }
    ).text;
    expect(shown).toBe(recorded);

    // The next run signs in again, for real: a replayed sign-in would set
    // no cookie. And it shows the recorded answer, though the app's own
    // has moved on since.
    seen.app.length = 0;
    await runClip(browser, config(), body, { replay: "replay" });
    expect(seen.app.map((r) => r.path)).toContain("/api/session");
    expect(shown).toBe(recorded);
  } finally {
    await browser.close();
  }
});

test("a page is loaded twice only for a login hook beside a replay", async () => {
  // The second load costs a page load, so only a clip that needs it pays.
  const loads = () => seen.app.filter((r) => r.path === "/page.html").length;
  const login = async (): Promise<void> => undefined;
  const body = clip("once", { title: "Once" }, async (s) => {
    await s.open("/page.html");
    await s.hold(100);
  });
  const browser = await launchBrowser();
  const dir = mkdtempSync(join(tmpdir(), "versioncam-once-"));
  try {
    await runClip(
      browser,
      testConfig({ baseUrl: appUrl, auth: { login } }),
      body,
    );
    expect(loads()).toBe(1);

    seen.app.length = 0;
    await runClip(
      browser,
      testConfig({
        baseUrl: appUrl,
        replay: { record: ["**/api/**"], dir, mode: "live" },
        auth: { login },
      }),
      body,
    );
    expect(loads()).toBe(1);

    seen.app.length = 0;
    await runClip(
      browser,
      testConfig({
        baseUrl: appUrl,
        replay: { record: ["**/api/**"], dir },
        auth: { login },
      }),
      body,
      { replay: "record" },
    );
    expect(loads()).toBe(2);
  } finally {
    await browser.close();
  }
});

test("a later open in the same clip signs in beside the replay too", async () => {
  // The hook runs on every `open`. Mid-clip that is three more documents,
  // the empty one among them, and none of them is the reload that fails a
  // clip: the frames before it are kept and the clip's time carries on.
  const browser = await launchBrowser();
  const dir = mkdtempSync(join(tmpdir(), "versioncam-later-"));
  try {
    const { timeline } = await runClip(
      browser,
      testConfig({
        baseUrl: appUrl,
        replay: { record: ["**/api/**"], dir },
        auth: {
          login: async (page) => {
            await page.evaluate(async () => {
              await fetch("/api/sign-in");
            });
          },
        },
      }),
      clip("later", { title: "Later" }, async (s) => {
        await s.open("/page.html");
        await s.hold(100);
        await s.open("/ready.html");
        expect(
          await s.offCamera((page) => page.getByTestId("answer").innerText()),
        ).toBe("answered");
        await s.hold(100);
      }),
      { replay: "record" },
    );
    // 200 ms at 60 frames a second, and frame 0.
    expect(timeline.frames).toHaveLength(13);
    const har = JSON.parse(readFileSync(join(dir, "later.har"), "utf8")) as {
      log: { entries: { request: { url: string } }[] };
    };
    // One answer for each page that was filmed, and nothing of the sign-ins.
    expect(
      har.log.entries.map((entry) => new URL(entry.request.url).pathname),
    ).toEqual(["/api/answer", "/api/answer"]);
  } finally {
    await browser.close();
  }
});

test("a replay recorded on one host answers the app on another", async () => {
  // A preview has a new host for every commit; the replay has to answer
  // each one. 127.0.0.1 and localhost are the same server on two origins.
  const browser = await launchBrowser();
  const dir = mkdtempSync(join(tmpdir(), "versioncam-hosts-"));
  const body = clip("hosts", { title: "Hosts" }, async (s) => {
    await s.open("/page.html");
    await s.hold(100);
    expect(
      await s.offCamera((page) => page.getByTestId("answer").innerText()),
    ).toBe("answered");
  });
  try {
    await runClip(
      browser,
      testConfig({ baseUrl: appUrl, replay: { record: ["**/api/**"], dir } }),
      body,
      { replay: "record" },
    );
    const har = JSON.parse(readFileSync(join(dir, "hosts.har"), "utf8"));
    expect(har.log._versioncam.origin).toBe(appUrl);

    const before = answered;
    const elsewhere = appUrl.replace("127.0.0.1", "localhost");
    await runClip(
      browser,
      testConfig({
        baseUrl: elsewhere,
        replay: { record: ["**/api/**"], dir },
      }),
      body,
      { replay: "replay" },
    );
    // Served from the file: the server was not asked again.
    expect(answered).toBe(before);
  } finally {
    await browser.close();
  }
});
