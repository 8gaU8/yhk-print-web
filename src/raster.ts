export const WIDTH = 384; // dots, 48 mm
export const DOTS_PER_MM = 8;

/** One byte per dot, 1 = black, always WIDTH dots per row. */
export type Dots = Uint8Array<ArrayBuffer>;

const START = [0x1b, 0x40, 0x1d, 0x49, 0xf0]; // reset, then set the density to the byte that follows
/** The darkest print density, and the default: higher values print the same. 0 is the lightest. */
export const DARKEST = 31;
const FEED = [0x0a, 0x0a, 0x0a, 0x0a];

/** How gray is shown: fine scattered dots, not at all, or round dots this many mm apart. */
export type Tone = 'dither' | 'plain' | number;

/** Thresholds for round dots on a 45 degree grid, as a square tile that holds two dots. */
function halftoneTile(spacing: number): { size: number; tile: Uint8Array } {
  const size = Math.round(spacing * DOTS_PER_MM * Math.SQRT2);
  const turn = (2 * Math.PI) / size;
  // Highest where a dot starts to grow. Rounded, so that equal heights compare equal.
  const heights = Array.from({ length: size * size }, (_, i) => {
    const [x, y] = [i % size, Math.floor(i / size)];
    return Math.round((Math.cos((x + y) * turn) + Math.cos((x - y) * turn)) * 1e9);
  });
  // Ranking the heights makes every gray level blacken its exact share of the tile.
  const tile = new Uint8Array(size * size);
  const scatter = (index: number) => (index * 37) % tile.length; // Ties in order would form stripes.
  const order = [...heights.keys()].sort((a, b) => heights[a]! - heights[b]! || scatter(a) - scatter(b));
  order.forEach((index, rank) => (tile[index] = 1 + Math.floor((rank * 255) / tile.length)));
  return { size, tile };
}

/** Reduce opaque RGBA pixels to black and white. */
export function toDots(rgba: ArrayLike<number>, tone: Tone): Dots {
  const dots = new Uint8Array(rgba.length / 4);
  const gray = new Float32Array(dots.length);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
  }
  if (typeof tone === 'number') {
    const { size, tile } = halftoneTile(tone);
    return dots.map((_, i) => {
      const [x, y] = [i % WIDTH, Math.floor(i / WIDTH)];
      return gray[i]! < tile[(y % size) * size + (x % size)]! ? 1 : 0;
    });
  }
  for (let i = 0; i < gray.length; i++) {
    const black = gray[i]! < 128;
    if (black) dots[i] = 1;
    if (tone === 'plain') continue;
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
export function buildBlocks(dots: Dots, lines: number, density = DARKEST): Uint8Array<ArrayBuffer>[] {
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
        ...(top === 0 ? [...START, density] : []),
        ...[0x1d, 0x76, 0x30, 0, WIDTH / 8, 0, rows & 0xff, rows >> 8],
        ...bits,
        ...(top + rows === height ? FEED : []),
      ]),
    );
  }
  return blocks;
}
