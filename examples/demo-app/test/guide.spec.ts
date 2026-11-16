import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/**
 * The guide of a real clip, opened in a real browser.
 *
 * `versioncam guide` writes the two pieces a reader gets, the player and the
 * steps as text, and the author's preview: a page with the film, the steps
 * and Try it, a click-through that stops the film at each control. Its
 * sentences are tested where they are made; this proves the preview works
 * as a whole on the clip it was built from: the three steps say what the
 * app's controls are called, and Try it stops at each, takes the click, and
 * reaches the end.
 *
 * Over HTTP rather than from the disk, because that is how a guide is
 * hosted, and a film is only seekable from a server that answers ranges.
 */
const APP = fileURLToPath(new URL("..", import.meta.url));
const ID = "01-create-a-shipment";
const GUIDE = join(APP, ".versioncam", "out", `${ID}-guide`);
const run = promisify(execFile);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".png": "image/png",
};

/** A static server that answers Range requests, so the film can be sought. */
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

test("a clip's guide names its controls, and Try it goes through to the end", async ({
  page,
}) => {
  let said = "";
  for (const command of ["record", "render", "guide"]) {
    ({ stdout: said } = await run("npx", ["versioncam", command, ID], {
      cwd: APP,
      encoding: "utf8",
    }));
  }
  // What `guide` made, and what each is for, a line each.
  expect(said).toMatch(/player\.html +plays the clip/);
  expect(said).toMatch(/guide\.md +the steps as text/);
  expect(said).toMatch(/preview\.html +everything on one page/);
  const server = await serve(GUIDE);
  try {
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/`);

    await expect(page.locator(".step .sentence")).toHaveText([
      'Type "Mira Halloran" into Recipient.',
      'Type "Reykjavík" into Destination.',
      "Click Create shipment.",
    ]);
    await expect(page.locator(".step .sentence strong")).toHaveText([
      "Recipient",
      "Destination",
      "Create shipment",
    ]);

    await page.getByRole("button", { name: "Try it", exact: true }).click();
    for (const n of [1, 2, 3]) {
      await expect(page.locator("#progress")).toHaveText(`Step ${n} of 3`);
      const mark = page.getByRole("button", { name: "Press this" });
      await expect(mark).toBeVisible();
      // Stopped, and before the press: the film waits for the viewer.
      expect(
        await page.locator("#film").evaluate((v: HTMLVideoElement) => v.paused),
      ).toBe(true);
      await mark.click();
    }
    await expect(
      page.getByRole("button", { name: "Try it again" }),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator("#say")).toHaveText("That was the last step.");
  } finally {
    server.close();
  }
});
