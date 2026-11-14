import assert from "node:assert/strict";
import { test } from "node:test";
import { findResolution, resolutionOptions, resolveDimensions } from "./image-resolution.ts";

test("分辨率预设在全部宽高比下保持档位和有效像素", () => {
    for (const { value } of resolutionOptions) {
        for (const ratio of ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"]) {
            const size = resolveDimensions(value, ratio);
            const [width, height] = size.split("x").map(Number);
            assert.equal(findResolution({ width, height }), value, `${value} ${ratio}: ${size}`);
            assert.equal(width % 16, 0);
            assert.equal(height % 16, 0);
            assert.ok(Math.max(width, height) <= 3840);
            assert.ok(width * height >= 655360 && width * height <= 8294400);
            const [w, h] = ratio.split(":").map(Number);
            assert.ok(Math.abs(width / height / (w / h) - 1) < 0.015, `${value} ${ratio}: ${size}`);
        }
    }
});
