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

/** Adjustments made before reducing gray to dots. */
export interface Look {
  /** Multiplies every gray: above 1 prints lighter. */
  brightness?: number;
  /** Degrees the halftone grid is turned; it repeats every 90. */
  angle?: number;
}

/**
 * Thresholds for round dots `spacing` mm apart on a grid turned `angle` degrees, one per dot
 * of a WIDTH wide image. Each dot is ranked by its height on the grid against a square of
 * paper, so that every gray level blackens its exact share of the paper at any angle.
 */
function halftoneThresholds(rows: number, spacing: number, angle: number): Uint8Array {
  const period = spacing * DOTS_PER_MM;
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  const key = (i: number) => {
    const [x, y] = [i % WIDTH, Math.floor(i / WIDTH)];
    const [u, v] = [(x * cos + y * sin) / period, (y * cos - x * sin) / period];
    const [cellU, cellV] = [u - Math.floor(u), v - Math.floor(v)];
    // Highest where a dot starts to grow. Rounded, so that equal heights compare equal.
    const height = Math.round((Math.cos(2 * Math.PI * cellU) + Math.cos(2 * Math.PI * cellV)) * 1e6);
    // Ties in order would form stripes, so the place in the cell scatters them.
    const place = (Math.round(cellV * 64) % 64) * 64 + (Math.round(cellU * 64) % 64);
    return height * 4096 + ((place * 37) % 4096);
  };
  const sample = Float64Array.from({ length: WIDTH * Math.min(rows, WIDTH) }, (_, i) => key(i)).sort();
  /** How many keys of the sample are below `target`, or with `orEqual` not above it. */
  const count = (target: number, orEqual: boolean) => {
    let [low, high] = [0, sample.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sample[middle]! < target || (orEqual && sample[middle] === target)) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return Uint8Array.from({ length: WIDTH * rows }, (_, i) => {
    const target = key(i);
    // The middle of this key's share, so that each step errs by at most half of it.
    const share = (count(target, false) + count(target, true)) / 2 / sample.length;
    return Math.min(255, 1 + Math.floor(share * 254)); // Rows past the sample can outrank it.
  });
}

/** Reduce opaque RGBA pixels to black and white. */
export function toDots(rgba: ArrayLike<number>, tone: Tone, { brightness = 1, angle = 45 }: Look = {}): Dots {
  const dots = new Uint8Array(rgba.length / 4);
  const gray = new Float32Array(dots.length);
  for (let i = 0; i < gray.length; i++) {
    const value = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
    gray[i] = Math.min(255, value * brightness);
  }
  if (typeof tone === 'number') {
    const thresholds = halftoneThresholds(dots.length / WIDTH, tone, angle);
    return dots.map((_, i) => (gray[i]! < thresholds[i]! ? 1 : 0));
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
