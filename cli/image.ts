import sharp from 'sharp';
import { type Dots, toDots, type Tone, WIDTH } from '../src/raster.ts';

/** Scale an image file to the full paper width and convert it to printer dots. */
export async function readImage(path: string, rotation: number, tone: Tone): Promise<Dots> {
  const { data } = await sharp(path, { autoOrient: true })
    .rotate(rotation)
    .flatten({ background: 'white' }) // Transparent areas must not print.
    .resize({ width: WIDTH })
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return toDots(data, tone);
}

export async function saveImage(path: string, dots: Dots): Promise<void> {
  const pixels = dots.map((black) => (black ? 0 : 255));
  await sharp(pixels, { raw: { width: WIDTH, height: dots.length / WIDTH, channels: 1 } }).toFile(path);
}
