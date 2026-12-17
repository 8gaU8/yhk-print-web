import { type Dots, type Look, toDots, type Tone, WIDTH } from './raster.ts';

const MAX_HEIGHT = 16_000; // dots, 2 m; browsers refuse much taller canvases

export type Rotation = 0 | 90 | 180 | 270;

/** Scale the image to the full paper width and convert it to printer dots. */
export function renderImage(image: ImageBitmap, rotation: Rotation, tone: Tone, look: Look = {}): Dots {
  const sideways = rotation % 180 !== 0;
  const [width, height] = sideways ? [image.height, image.width] : [image.width, image.height];
  const scale = WIDTH / width;
  const rows = Math.max(1, Math.round(height * scale));
  if (rows > MAX_HEIGHT) throw new Error('画像が縦に長すぎます。');

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = rows;
  const context = canvas.getContext('2d')!;
  context.fillStyle = 'white'; // Transparent areas must not print.
  context.fillRect(0, 0, WIDTH, rows);
  context.imageSmoothingQuality = 'high';
  context.translate(WIDTH / 2, rows / 2);
  context.rotate((rotation * Math.PI) / 180);
  context.scale(scale, scale);
  context.drawImage(image, -image.width / 2, -image.height / 2);
  return toDots(context.getImageData(0, 0, WIDTH, rows).data, tone, look);
}

export function paintDots(canvas: HTMLCanvasElement, dots: Dots): void {
  canvas.width = WIDTH;
  canvas.height = dots.length / WIDTH;
  const pixels = new ImageData(canvas.width, canvas.height);
  dots.forEach((black, i) => pixels.data.fill(black ? 0 : 255, i * 4, i * 4 + 3).fill(255, i * 4 + 3, i * 4 + 4));
  canvas.getContext('2d')!.putImageData(pixels, 0, 0);
}
