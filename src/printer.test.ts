import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { connectBle, describeBattery, printUsb, readVoltageUsb } from './printer.ts';
import { buildBlocks, type Dots, toDots, WIDTH } from './raster.ts';

const REPLY = 'HV=V1.0A,SV=V1.01,VOLT=4022mv,DPI=384,';
const STATUS = [0x1e, 0x47, 0x03];
const bytes = (text: string) => new DataView(new TextEncoder().encode(text).buffer);
const isStatus = (data: Uint8Array) => data.length === 3 && STATUS.every((byte, i) => data[i] === byte);
const ignore = () => {};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Runs a print to its end without waiting for real timeouts. */
async function settle(job: Promise<number>): Promise<string> {
  const result = job.then((voltage) => `${voltage} V`, (error: Error) => error.message);
  await vi.advanceTimersByTimeAsync(120_000);
  return result;
}

/** A printer that answers status queries until it has seen `blocks` rasters. */
function fakeUsb(blocks: number, stale = '') {
  const sent: Uint8Array[] = [];
  const queue = stale ? [stale] : [];
  let wake = ignore;
  const endpoints = ['in', 'out'].map((direction) => ({ direction, type: 'bulk', endpointNumber: 2 }));
  const device = {
    configuration: { interfaces: [{ interfaceNumber: 0, alternate: { interfaceClass: 7, endpoints } }] },
    open: async () => {},
    close: vi.fn(async () => {}),
    claimInterface: async () => {},
    transferIn: async () => {
      while (!queue.length) await new Promise<void>((resolve) => (wake = resolve));
      return { status: 'ok', data: bytes(queue.shift()!) };
    },
    transferOut: async (_: number, data: Uint8Array) => {
      sent.push(data);
      if (isStatus(data) && sent.filter((item) => !isStatus(item)).length <= blocks) {
        queue.push(REPLY);
        wake();
      }
      return { status: 'ok' };
    },
  };
  return { device: device as unknown as USBDevice, sent, close: device.close };
}

test('without dithering dots follow the 50% threshold', () => {
  const row = Array.from({ length: WIDTH }, (_, x) => (x < 100 ? 127 : 128));
  const dots = toDots(row.flatMap((value) => [value, value, value, 255]), 'plain');
  expect(dots.indexOf(0)).toBe(100);
  expect(dots.lastIndexOf(1)).toBe(99);
});

test('dithering keeps the average brightness', () => {
  const dots = toDots(new Array(WIDTH * 100).fill([191, 191, 191, 255]).flat(), 'dither');
  expect(dots.reduce((sum, dot) => sum + dot, 0) / dots.length).toBeCloseTo(0.25, 1);
});

const whiteness = (dots: Dots) => 255 * (1 - dots.reduce((sum, dot) => sum + dot, 0) / dots.length);
const flat = (level: number, rows: number) => new Array(WIDTH * rows).fill([level, level, level, 255]).flat();

test.each([0.5, 1, 1.5, 5])('halftone at %s mm keeps the brightness at any angle', (spacing) => {
  for (const angle of [0, 15, 45, 90]) {
    for (const level of [0, 64, 128, 191, 255]) {
      const white = whiteness(toDots(flat(level, 800), spacing, { angle }));
      expect(Math.abs(white - level), `${angle}°, ${level}`).toBeLessThan(9); // 16 steps at 0.5 mm, 0°
    }
  }
});

test('halftone angle turns the grid', () => {
  const at = (angle: number) => toDots(flat(230, 32), 2, { angle });
  // Upright, dots 16 apart sit along the top row; turned 45°, 16 * √2 = 22.6 apart.
  expect([0, 8, 16].map((x) => at(0)[x])).toEqual([1, 0, 1]);
  expect([0, 16, 23].map((x) => at(45)[x])).toEqual([1, 0, 1]);
  expect([0, 8, 16].map((x) => at(90)[x])).toEqual([1, 0, 1]);
});

test('brightness scales every gray before the dots', () => {
  expect([1, 1.5, 0.5].map((brightness) => toDots(flat(100, 1), 'plain', { brightness })[0])).toEqual([1, 0, 1]);
  expect(Math.round(whiteness(toDots(flat(100, 100), 'dither', { brightness: 2 })) / 10)).toBe(20);
});

test('halftone makes separate dots on a diagonal grid', () => {
  const dots = toDots(flat(230, 22), 1);
  expect([dots[0], dots[5], dots[11]]).toEqual([1, 0, 1]);
});

test('blocks cover every row once, most significant bit first', () => {
  const dots: Dots = new Uint8Array(WIDTH * 250);
  dots[0] = dots[WIDTH * 249 + 383] = 1;
  const blocks = buildBlocks(dots, 120);
  expect([...blocks[0]!.slice(0, 15)]).toEqual([0x1b, 0x40, 0x1d, 0x49, 0xf0, 31, 0x1d, 0x76, 0x30, 0, 48, 0, 120, 0, 0x80]);
  expect(blocks.map((block) => block.length)).toEqual([6 + 8 + 5760, 8 + 5760, 8 + 480 + 4]);
  expect(buildBlocks(dots, 120, 0)[0]![5]).toBe(0);
  expect([...blocks[2]!.slice(-5)]).toEqual([1, 10, 10, 10, 10]);
});

test('USB sends each block only after the last was confirmed', async () => {
  const { device, sent, close } = fakeUsb(3, REPLY);
  const progress: number[] = [];
  expect(await settle(printUsb(device, new Uint8Array(WIDTH * 250), (value) => progress.push(value)))).toBe('4.022 V');
  expect(sent.map(isStatus)).toEqual([true, false, true, false, true, false, true]);
  expect(progress).toEqual([1 / 3, 2 / 3, 1]);
  expect(close).toHaveBeenCalledOnce();
});

test('USB stops at the first unconfirmed block', async () => {
  const { device, sent, close } = fakeUsb(1);
  expect(await settle(printUsb(device, new Uint8Array(WIDTH * 250), ignore))).toContain('完了の返事がありません');
  expect(sent.filter((data) => !isStatus(data))).toHaveLength(2);
  expect(close).toHaveBeenCalledOnce();
});

test('USB sends no image to a device that does not identify itself', async () => {
  const { device, sent } = fakeUsb(-1);
  expect(await settle(printUsb(device, new Uint8Array(WIDTH), ignore))).toContain('YHK-C304として応答しません');
  expect(sent.every(isStatus)).toBe(true);
});

function fakeBle(reply: string) {
  const sent: number[] = [];
  const input = Object.assign(new EventTarget(), { value: undefined as DataView | undefined, startNotifications: async () => {} });
  const receive = (text: string) => {
    input.value = bytes(text);
    input.dispatchEvent(new Event('characteristicvaluechanged'));
  };
  const output = {
    writeValueWithResponse: async (data: Uint8Array) => {
      expect(data.length).toBeLessThanOrEqual(180);
      sent.push(...data);
      if (reply && STATUS.every((byte, i) => sent.at(i - 3) === byte)) receive(reply);
    },
  };
  const service = { getCharacteristic: async (id: string) => (id.includes('-8841-') ? output : input) };
  const gatt = { connect: async () => ({ getPrimaryService: async () => service }), disconnect: vi.fn() };
  return { device: { gatt } as unknown as BluetoothDevice, sent, gatt, receive };
}

test.each([[REPLY, '4.022 V'], ['err:\u0080', '完了の返事'], ['', '完了の返事']])(
  'Bluetooth sends one raster in small writes and checks the reply %j',
  async (reply, expected) => {
    const { device, sent, gatt } = fakeBle(reply);
    const dots = new Uint8Array(WIDTH * 250);
    const connection = await connectBle(device);
    expect(await settle(connection.print(dots, ignore, 8))).toContain(expected);
    expect(sent).toEqual([...buildBlocks(dots, 250, 8)[0]!, ...STATUS]);
    // Only a failure ends the connection.
    expect(gatt.disconnect).toHaveBeenCalledTimes(reply === REPLY ? 0 : 1);
  },
);

test('a kept Bluetooth connection prints repeatedly and ignores what arrived in between', async () => {
  const { device, sent, gatt, receive } = fakeBle(REPLY);
  const connection = await connectBle(device);
  const dots = new Uint8Array(WIDTH * 8);
  expect(await settle(connection.print(dots, ignore))).toBe('4.022 V');
  receive('err:');
  expect(await settle(connection.print(dots, ignore))).toBe('4.022 V');
  const job = [...buildBlocks(dots, 8)[0]!, ...STATUS];
  expect(sent).toEqual([...job, ...job]);
  expect(gatt.disconnect).not.toHaveBeenCalled();
  connection.disconnect();
  expect(gatt.disconnect).toHaveBeenCalledOnce();
});

test('reading the voltage sends nothing but the status query', async () => {
  const usb = fakeUsb(0);
  expect(await settle(readVoltageUsb(usb.device))).toBe('4.022 V');
  expect(usb.sent.map((data) => [...data])).toEqual([STATUS]);
  const ble = fakeBle(REPLY);
  expect(await settle((await connectBle(ble.device)).readVoltage())).toBe('4.022 V');
  expect(ble.sent).toEqual(STATUS);
});

test('the battery is judged only when USB is not feeding it', () => {
  expect([4.1, 3.7, 3.69, 3.5, 3.49].map((voltage) => describeBattery(voltage, 'ble'))).toEqual([
    '電池は十分です（4.10V）。',
    '電池は十分です（3.70V）。',
    '電池は少なめです（3.69V）。',
    '電池は少なめです（3.50V）。',
    '電池が残りわずかです。充電してください（3.49V）。',
  ]);
  expect(describeBattery(3.4, 'usb')).toContain('3.40V');
  expect(describeBattery(4.2, 'usb')).not.toContain('十分');
});
