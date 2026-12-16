import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { WIDTH } from '../src/raster.ts';
import { readImage, saveImage } from './image.ts';

let folder: string;
let image: string;

// 96 x 48: the left quarter is black, the rest is transparent.
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'yhk-'));
  image = join(folder, 'image.png');
  const black = await sharp({ create: { width: 24, height: 48, channels: 4, background: 'black' } }).png().toBuffer();
  await sharp({ create: { width: 96, height: 48, channels: 4, background: '#0000' } })
    .composite([{ input: black, left: 0, top: 0 }])
    .png()
    .toFile(image);
});
afterAll(() => rm(folder, { recursive: true }));

test('fills the paper width and leaves transparent areas white', async () => {
  const dots = await readImage(image, 0, 'plain');
  expect(dots.length).toBe(WIDTH * 192);
  const row = dots.slice(WIDTH * 96, WIDTH * 97);
  expect([row[0], row[90], row[102], row[383]]).toEqual([1, 1, 0, 0]);
});

test('rotates clockwise', async () => {
  const dots = await readImage(image, 90, 'plain');
  expect(dots.length).toBe(WIDTH * 768);
  expect([dots[200], dots[WIDTH * 767 + 200]]).toEqual([1, 0]);
});

test('the preview shows exactly the printed dots', async () => {
  const dots = await readImage(image, 0, 'dither');
  const preview = join(folder, 'preview.png');
  await saveImage(preview, dots);
  expect(await readImage(preview, 0, 'plain')).toEqual(dots);
});
