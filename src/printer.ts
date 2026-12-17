import { buildBlocks, DARKEST, type Dots, WIDTH } from './raster.ts';

// Answered in order with "HV=...,VOLT=4022mv,DPI=384,", so a reply means everything
// sent before it arrived. Lost data leaves the printer waiting, and silent.
const STATUS = new Uint8Array([0x1e, 0x47, 0x03]);

// The USB IDs are the chip maker's generic ones, shared with unrelated devices.
const USB_FILTER = { vendorId: 0x4c4a, productId: 0x4155, classCode: 7 };
// Over USB the printer ignores a raster of 480 lines, or one sent with pauses.
const USB_BLOCK_LINES = 120;

// Advertised only by the printer's BLE side. A Mac once paired with its Classic side
// would otherwise also offer that one, under the same name, and fail to connect.
const BLE_ADVERTISED = 0xaf30;
const BLE_SERVICE = '49535343-fe7d-4ae5-8fa9-9fafd205e455';
const BLE_WRITE = '49535343-8841-43f4-a8d4-ecbe34729bb3';
const BLE_NOTIFY = '49535343-1e4d-4bd9-ba61-23c647249616';
const BLE_CHUNK = 180;

export type Progress = (fraction: number) => void;

/** A failure whose message is written for the user. */
export class PrintError extends Error {}

/** Collects the printer's bytes until they form a status or error reply. */
class Replies {
  #text = '';
  #changed = () => {};

  push(data: DataView): void {
    this.#text += new TextDecoder().decode(data);
    this.#changed();
  }

  clear(): void {
    this.#text = '';
  }

  /** Resolves with whatever arrived once the reply is complete or time is up. */
  next(timeoutMs: number): Promise<string> {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.#changed = () => {};
        resolve(this.#text);
        this.#text = '';
      };
      const timer = setTimeout(finish, timeoutMs);
      this.#changed = () => {
        if (/VOLT=\d+mv|err:/.test(this.#text)) finish();
      };
      this.#changed();
    });
  }
}

/** The battery voltage in a status reply. Any other reply means the data did not arrive. */
function voltageIn(reply: string): number {
  const match = /VOLT=(\d+)mv/.exec(reply);
  if (match) return Number(match[1]) / 1000;
  throw new PrintError(
    'プリンターから完了の返事がありません。紙を確認し、反応しないときは電源を入れ直してください。',
  );
}

/**
 * The printer reports only a voltage. The limits assume one lithium-ion cell and are
 * provisional: this printer has not been observed below 4.0 V.
 */
export function describeBattery(voltage: number, via: 'usb' | 'ble'): string {
  const volts = `${voltage.toFixed(2)}V`;
  if (via === 'usb') return `電池の電圧は${volts}です（USB接続中は高めに出ることがあります）。`;
  if (voltage < 3.5) return `電池が残りわずかです。充電してください（${volts}）。`;
  if (voltage < 3.7) return `電池は少なめです（${volts}）。`;
  return `電池は十分です（${volts}）。`;
}

const isCancelled = (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError';

/** The plugged-in printer, if this program may already use it. */
export async function findUsb(usb: USB): Promise<USBDevice | undefined> {
  return (await usb.getDevices()).find(
    (device) => device.vendorId === USB_FILTER.vendorId && device.productId === USB_FILTER.productId,
  );
}

/** The plugged-in printer, asking for permission the first time. Null if cancelled. */
export async function chooseUsb(): Promise<USBDevice | null> {
  const known = await findUsb(navigator.usb);
  if (known) return known;
  try {
    return await navigator.usb.requestDevice({ filters: [USB_FILTER] });
  } catch (error) {
    if (isCancelled(error)) return null;
    throw error;
  }
}

export async function chooseBle(bluetooth: Bluetooth): Promise<BluetoothDevice | null> {
  if ((await bluetooth.getAvailability?.()) === false) {
    throw new PrintError('Bluetoothが使えません。オンになっているか、このアプリに許可されているか確認してください。');
  }
  try {
    return await bluetooth.requestDevice({
      filters: [{ namePrefix: 'YHK-', services: [BLE_ADVERTISED] }],
      optionalServices: [BLE_SERVICE],
    });
  } catch (error) {
    if (isCancelled(error)) return null;
    throw error;
  }
}

/** Sends data and resolves with the battery voltage once the printer has handled it. */
type Send = (data: Uint8Array<ArrayBuffer>, timeoutMs: number) => Promise<number>;

async function withUsb(device: USBDevice, job: (send: Send, voltage: number) => Promise<number>): Promise<number> {
  await device.open();
  try {
    if (!device.configuration) await device.selectConfiguration(1);
    const printer = device.configuration?.interfaces.find((item) => item.alternate.interfaceClass === 7);
    const endpoint = (direction: USBDirection) =>
      printer?.alternate.endpoints.find((item) => item.direction === direction && item.type === 'bulk');
    const input = endpoint('in');
    const output = endpoint('out');
    if (!printer || !input || !output) throw new PrintError('このUSB機器はYHK-C304ではないようです。');
    await device.claimInterface(printer.interfaceNumber);

    const replies = new Replies();
    const read = async (): Promise<void> => {
      const { data } = await device.transferIn(input.endpointNumber, 512);
      if (data) replies.push(data);
      return read();
    };
    read().catch(() => {}); // Ends when the device closes; a missing reply is reported below.
    const write = async (data: Uint8Array<ArrayBuffer>) => {
      const { status } = await device.transferOut(output.endpointNumber, data);
      if (status !== 'ok') throw new PrintError('USBでデータを送れませんでした。');
    };

    // A late reply to a failed job must not confirm this one.
    while (await replies.next(150));
    await write(STATUS);
    const hello = await replies.next(5_000);
    if (!hello.includes('VOLT=')) {
      throw new PrintError('USB機器がYHK-C304として応答しません。プリンターの電源を入れ直してください。');
    }
    return await job(async (data, timeoutMs) => {
      await write(data);
      await write(STATUS);
      return voltageIn(await replies.next(timeoutMs));
    }, voltageIn(hello));
  } finally {
    await device.close().catch(() => {}); // Already closed if unplugged.
  }
}

/** An open Bluetooth connection. The printer's lamp stays lit until it ends. */
export interface BleConnection {
  /** Prints and resolves with the battery voltage measured at the end. */
  print(dots: Dots, onProgress: Progress, density?: number): Promise<number>;
  readVoltage(): Promise<number>;
  disconnect(): void;
}

/** Connects and stays connected until `disconnect` is called or a job fails. */
export async function connectBle(device: BluetoothDevice): Promise<BleConnection> {
  const { gatt } = device;
  if (!gatt) throw new PrintError('このBluetooth機器には接続できません。');
  // Also after a failed job: its late reply must not confirm the next one.
  const orDisconnect = async <T,>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      gatt.disconnect();
      throw error;
    }
  };

  return orDisconnect(async () => {
    const server = await gatt.connect();
    const service = await server.getPrimaryService(BLE_SERVICE);
    const output = await service.getCharacteristic(BLE_WRITE);
    const input = await service.getCharacteristic(BLE_NOTIFY);
    const replies = new Replies();
    input.addEventListener('characteristicvaluechanged', () => input.value && replies.push(input.value));
    await input.startNotifications();

    const send = (data: Uint8Array, onProgress: Progress) =>
      orDisconnect(async () => {
        replies.clear();
        const message = new Uint8Array([...data, ...STATUS]);
        for (let start = 0; start < message.length; start += BLE_CHUNK) {
          // Unacknowledged writes overrun the printer and cut long images short.
          await output.writeValueWithResponse(message.slice(start, start + BLE_CHUNK));
          onProgress(Math.min(1, (start + BLE_CHUNK) / message.length));
        }
        return voltageIn(await replies.next(10_000 + message.length));
      });
    return {
      print: (dots, onProgress, density) => send(buildBlocks(dots, dots.length / WIDTH, density)[0]!, onProgress),
      readVoltage: () => send(new Uint8Array(), () => {}),
      disconnect: () => gatt.disconnect(),
    };
  });
}

/** Prints and resolves with the battery voltage measured at the end. */
export const printUsb = (device: USBDevice, dots: Dots, onProgress: Progress, density = DARKEST): Promise<number> =>
  withUsb(device, async (send, voltage) => {
    const blocks = buildBlocks(dots, USB_BLOCK_LINES, density);
    for (const [index, block] of blocks.entries()) {
      voltage = await send(block, 15_000);
      onProgress((index + 1) / blocks.length);
    }
    return voltage;
  });

export const readVoltageUsb = (device: USBDevice): Promise<number> => withUsb(device, async (_, voltage) => voltage);
