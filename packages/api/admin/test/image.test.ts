import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import * as I from "../public/js/lib/image.js";

describe("planVariants", () => {
  it("makes 1600/800/400 for a large source and never upscales", () => {
    expect(I.planVariants(4000, 3000)).toEqual([{ width: 1600, height: 1200 }, { width: 800, height: 600 }, { width: 400, height: 300 }]);
    expect(I.planVariants(1600, 900)).toEqual([{ width: 1600, height: 900 }, { width: 800, height: 450 }, { width: 400, height: 225 }]);
  });
  it("keeps the source size as the top variant when it sits between targets", () => {
    expect(I.planVariants(1200, 800)).toEqual([{ width: 1200, height: 800 }, { width: 800, height: 533 }, { width: 400, height: 267 }]);
    expect(I.planVariants(600, 600)).toEqual([{ width: 600, height: 600 }, { width: 400, height: 400 }]);
  });
  it("uses a single variant for a small source", () => {
    expect(I.planVariants(300, 200)).toEqual([{ width: 300, height: 200 }]);
  });
  it("returns nothing for bad sizes and respects custom widths", () => {
    expect(I.planVariants(0, 100)).toEqual([]);
    expect(I.planVariants(NaN, 100)).toEqual([]);
    expect(I.planVariants(1000, 500, [640, 320])).toEqual([{ width: 640, height: 320 }, { width: 320, height: 160 }]);
  });
  it("never produces a zero height", () => {
    for (const v of I.planVariants(5000, 1)) expect(v.height).toBeGreaterThanOrEqual(1);
  });
});

describe("names and sizes", () => {
  it("builds safe variant names", () => {
    expect(I.slugBase("My Photo (1).JPG")).toBe("my-photo-1");
    expect(I.slugBase("Ünïcode Fïle.png")).toBe("unicode-file");
    expect(I.slugBase("")).toBe("image");
    expect(I.slugBase("../../etc/passwd")).toBe("passwd");
    expect(I.variantName("My Photo.jpg", 800)).toBe("my-photo-800.webp");
  });
  it("formats bytes", () => {
    expect(I.formatBytes(0)).toBe("0 B");
    expect(I.formatBytes(1536)).toBe("1.5 KB");
    expect(I.formatBytes(148 * 1024)).toBe("148 KB");
    expect(I.formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(I.formatBytes(-1)).toBe("–");
  });
  it("checks files before work starts", () => {
    expect(I.checkFile({ type: "image/png", size: 1000 })).toBeNull();
    expect(I.checkFile({ type: "image/gif", size: 1000 })).toMatch(/JPEG, PNG, WebP or AVIF/);
    expect(I.checkFile({ type: "image/png", size: I.IMAGE_MAX_SOURCE_BYTES + 1 })).toMatch(/limit/);
    expect(I.checkFile({ type: "video/mp4", size: 1000 }, "video")).toBeNull();
    expect(I.checkFile({ type: "video/webm", size: 1000 }, "video")).toMatch(/MP4/);
    expect(I.checkFile({ type: "video/mp4", size: I.VIDEO_MAX_BYTES + 1 }, "video")).toMatch(/limit/);
    expect(I.checkFile(null)).toBe("No file chosen.");
  });
  it("computes progress", () => {
    expect(I.progressOf(1, 4)).toBe(0.25);
    expect(I.progressOf(5, 4)).toBe(1);
    expect(I.progressOf(0, 0)).toBe(0);
  });
});

describe("groupVariants", () => {
  const u = "media/2026/12/0b8f5a9e-1111-4222-8333-444455556666";
  const a = (r2Key: string, width: number | null, usedBy = 0, kind = "image") => ({ r2Key, width, usedBy, kind });
  it("groups width variants and picks the widest as primary", () => {
    const g = I.groupVariants([a(`${u}-400.webp`, 400), a(`${u}-1600.webp`, 1600, 2), a(`${u}-800.webp`, 800), a("media/2026/12/other.png", 100)]);
    expect(g).toHaveLength(2);
    expect(g[0].primary.width).toBe(1600);
    expect(g[0].all).toHaveLength(3);
    expect(g[0].usedBy).toBe(2);
    expect(g[1].all).toHaveLength(1);
  });
  it("leaves videos and unrelated keys alone", () => {
    expect(I.groupVariants([a(`${u}-800.webp`, 800, 0, "video"), a(`${u}.mp4`, null, 0, "video")])).toHaveLength(2);
  });
});
