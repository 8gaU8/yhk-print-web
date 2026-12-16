export const WIDTH = 384; // dots, 48 mm
export const DOTS_PER_MM = 8;

/** One byte per dot, 1 = black, always WIDTH dots per row. */
export type Dots = Uint8Array<ArrayBuffer>;

const START = [0x1b, 0x40, 0x1d, 0x49, 0xf0, 0x0f]; // reset, then density 15
const FEED = [0x0a, 0x0a, 0x0a, 0x0a];

/** Reduce opaque RGBA pixels to black and white, optionally with Floyd-Steinberg. */
export function toDots(rgba: ArrayLike<number>, dither: boolean): Dots {
  const dots = new Uint8Array(rgba.length / 4);
  const gray = new Float32Array(dots.length);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
  }
  for (let i = 0; i < gray.length; i++) {
    const black = gray[i]! < 128;
    if (black) dots[i] = 1;
    if (!dither) continue;
    const error = (gray[i]! - (black ? 0 : 255)) / 16;
    const x = i % WIDTH;
    // Typed arrays ignore writes past the last row.
    if (x < WIDTH - 1) gray[i + 1]! += error * 7;
    if (x > 0) gray[i + WIDTH - 1]! += error * 3;
    gray[i + WIDTH]! += error * 5;
    if (x < WIDTH - 1) gray[i + WIDTH + 1]! += error;
  }
  return dots;
}

/** Split the dots into raster commands of at most `lines` rows. */
export function buildBlocks(dots: Dots, lines: number): Uint8Array<ArrayBuffer>[] {
  const height = dots.length / WIDTH;
  const blocks = [];
  for (let top = 0; top < height; top += lines) {
    const rows = Math.min(lines, height - top);
    const bits = new Uint8Array((rows * WIDTH) / 8);
    for (let i = 0; i < rows * WIDTH; i++) {
      if (dots[top * WIDTH + i]) bits[i >> 3]! |= 0x80 >> (i & 7);
    }
    blocks.push(
      Uint8Array.from([
        ...(top === 0 ? START : []),
        ...[0x1d, 0x76, 0x30, 0, WIDTH / 8, 0, rows & 0xff, rows >> 8],
        ...bits,
        ...(top + rows === height ? FEED : []),
      ]),
    );
  }
  return blocks;
}
