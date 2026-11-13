import { describe, expect, it } from "vitest";
import { cropAround } from "./pictures.js";

describe("cropAround", () => {
  const viewport = { width: 1280, height: 800 };

  it("centres a small control in a 480 by 270 crop", () => {
    expect(cropAround({ x: 61, y: 342.5, w: 143, h: 40.5 }, viewport)).toEqual({
      x: 0,
      y: 228,
      w: 480,
      h: 270,
    });
    const middle = cropAround({ x: 600, y: 380, w: 80, h: 40 }, viewport);
    expect(middle).toEqual({ x: 400, y: 265, w: 480, h: 270 });
  });

  it("grows around a large control, sixteen by nine", () => {
    const crop = cropAround({ x: 421, y: 224, w: 798, h: 57.5 }, viewport);
    expect(crop.w).toBe(862);
    expect(crop.h).toBe(485);
  });

  it("stays inside a phone's viewport", () => {
    const crop = cropAround(
      { x: 20, y: 700, w: 350, h: 44 },
      { width: 390, height: 844 },
    );
    expect(crop.x).toBe(0);
    expect(crop.w).toBe(390);
    expect(crop.y + crop.h).toBeLessThanOrEqual(844);
  });
});
