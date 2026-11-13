import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Browser } from "playwright";
import type { Rect } from "../core/timeline.js";

/**
 * The pictures in a guide: each step's control, cropped from the page with
 * room to see where it sits, and each beat as the film shows it.
 *
 * A step's picture comes from a state, the page as captured with nothing
 * drawn over it, rather than from the film: the film has the cursor on it,
 * maybe the camera's zoom, maybe a crossfade, and a guide's picture should be
 * the page as the reader will see it. The crop is drawn in a browser because
 * the recorder already has one, and a browser places an image at a fraction
 * of a pixel and draws the ring without a new dependency.
 */

/** The smallest crop, in CSS pixels: enough page around a control to find it. */
const MIN_W = 480;
const MIN_H = 270;
/** Room between a control and the crop's edge when the control is large. */
const PAD = 32;

/**
 * The part of the page a step's picture shows: the control in the middle,
 * at least 480 by 270, sixteen by nine where the viewport allows it, and
 * inside the viewport, moved rather than cut where the control is near an
 * edge. In whole CSS pixels, so the crop starts on a pixel of the state.
 */
export function cropAround(
  box: Rect,
  viewport: { width: number; height: number },
): Rect {
  let w = Math.max(MIN_W, box.w + 2 * PAD);
  let h = Math.max(MIN_H, box.h + 2 * PAD);
  if (w / h > 16 / 9) h = (w * 9) / 16;
  else w = (h * 16) / 9;
  w = Math.min(Math.round(w), viewport.width);
  h = Math.min(Math.round(h), viewport.height);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const x = Math.round(Math.min(Math.max(cx - w / 2, 0), viewport.width - w));
  const y = Math.round(Math.min(Math.max(cy - h / 2, 0), viewport.height - h));
  return { x, y, w, h };
}

/** A PNG's width in pixels, from its header, so no image library is needed. */
export function pngWidth(png: Buffer): number {
  return png.readUInt32BE(16);
}

export type CropJob = {
  /** The state image the step's first frame shows. */
  state: string;
  /** The control, in CSS pixels of the viewport. */
  box: Rect;
};

/**
 * Crop each job's state around its box and ring the box, at the state's own
 * pixel ratio so a crop is as sharp as the capture. Returns the PNGs in the
 * jobs' order, each with a hash of the control's own pixels before the ring
 * goes on: the "look" two guides compare.
 */
export async function cropSteps(
  browser: Browser,
  jobs: CropJob[],
  viewport: { width: number; height: number },
): Promise<{ png: Buffer; look: string }[]> {
  if (jobs.length === 0) return [];
  const first = readFileSync(jobs[0].state);
  // A draft is captured at CSS scale, a full recording at its device ratio;
  // the state's own width says which.
  const scale = pngWidth(first) / viewport.width;
  const context = await browser.newContext({
    viewport: { width: MIN_W, height: MIN_H },
    deviceScaleFactor: scale,
  });
  try {
    const page = await context.newPage();
    const out: { png: Buffer; look: string }[] = [];
    for (const job of jobs) {
      const crop = cropAround(job.box, viewport);
      await page.setViewportSize({ width: crop.w, height: crop.h });
      const data = readFileSync(job.state).toString("base64");
      // The ring sits a few pixels outside the control: a white band between
      // two dark hairlines, square like the guide around it, so it reads on
      // a light app and a dark one alike.
      const ring = {
        x: job.box.x - crop.x - 6,
        y: job.box.y - crop.y - 6,
        w: job.box.w + 12,
        h: job.box.h + 12,
      };
      await page.setContent(
        `<!doctype html><html><body style="margin:0;overflow:hidden">
<img src="data:image/png;base64,${data}" style="position:absolute;left:${-crop.x}px;top:${-crop.y}px;width:${viewport.width}px;height:${viewport.height}px">
<div id="ring" style="display:none;position:absolute;left:${ring.x}px;top:${ring.y}px;width:${ring.w}px;height:${ring.h}px;box-sizing:border-box;border:3px solid #fff;outline:1.5px solid rgba(0,0,0,0.8);box-shadow:inset 0 0 0 1.5px rgba(0,0,0,0.8)"></div>
</body></html>`,
      );
      await page
        .locator("img")
        .evaluate((img: HTMLImageElement) =>
          img.complete ? undefined : new Promise((done) => (img.onload = done)),
        );
      // The control alone first, inside the crop, then the picture with its ring.
      const x0 = Math.max(0, job.box.x - crop.x);
      const y0 = Math.max(0, job.box.y - crop.y);
      const x1 = Math.min(crop.w, job.box.x - crop.x + job.box.w);
      const y1 = Math.min(crop.h, job.box.y - crop.y + job.box.h);
      const alone = await page.screenshot({
        type: "png",
        clip: {
          x: x0,
          y: y0,
          width: Math.max(1, x1 - x0),
          height: Math.max(1, y1 - y0),
        },
      });
      await page.locator("#ring").evaluate((ring: HTMLElement) => {
        ring.style.display = "block";
      });
      out.push({
        png: await page.screenshot({ type: "png" }),
        look: createHash("sha256").update(alone).digest("hex").slice(0, 16),
      });
    }
    return out;
  } finally {
    await context.close();
  }
}
