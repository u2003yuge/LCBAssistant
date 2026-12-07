import test from "node:test";
import assert from "node:assert/strict";
import { applySpriteOutline } from "../tools/outline-distance.mjs";

test("transparent RGB and isolated alpha noise cannot generate a white rectangle", () => {
  const width = 24;
  const rgba = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 0;
  const dot = (12 * width + 12) * 4 + 3;
  rgba[dot] = 255;
  const original = rgba.slice();
  applySpriteOutline(rgba, width, width, 4);
  assert.deepEqual(rgba, original);
});

test("a fading sprite produces a monotone local rim and preserves clear corners", () => {
  const width = 32;
  let previous = 0;
  for (const alpha of [0, 8, 16, 32, 64, 128, 192, 224, 250, 251, 255]) {
    const rgba = new Uint8ClampedArray(width * width * 4);
    for (let y = 10; y < 22; y++) for (let x = 10; x < 22; x++) {
      rgba.set([180, 25, 10, alpha], (y * width + x) * 4);
    }
    applySpriteOutline(rgba, width, width, 3);
    const rim = rgba[(16 * width + 8) * 4 + 3];
    assert.ok(rim >= previous && rim <= alpha);
    assert.equal(rgba[3], 0);
    if (alpha === 255) {
      assert.ok(rim > 200);
      assert.deepEqual([...rgba.slice((16 * width + 16) * 4, (16 * width + 16) * 4 + 4)], [180, 25, 10, 255]);
    }
    previous = rim;
  }
});
