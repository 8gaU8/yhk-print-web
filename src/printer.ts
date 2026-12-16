import { buildBlocks, type Dots, WIDTH } from './raster.ts';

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
        if (/VOLT=|err:/.test(this.#text)) finish();
      };
      this.#changed();
    });
  }
}

function checkReply(reply: string): void {
  if (reply.includes('VOLT=')) return;
  throw new PrintError(
    'プリンターから完了の返事がありません。紙を確認し、反応しないときは電源を入れ直してください。',
  );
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

export async function printUsb(device: USBDevice, dots: Dots, onProgress: Progress): Promise<void> {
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
    if (!(await replies.next(5_000)).includes('VOLT=')) {
      throw new PrintError('USB機器がYHK-C304として応答しません。プリンターの電源を入れ直してください。');
    }
    const blocks = buildBlocks(dots, USB_BLOCK_LINES);
    for (const [index, block] of blocks.entries()) {
      await write(block);
      await write(STATUS);
      checkReply(await replies.next(15_000));
      onProgress((index + 1) / blocks.length);
    }
  } finally {
    await device.close().catch(() => {}); // Already closed if unplugged.
  }
}

export async function printBle(device: BluetoothDevice, dots: Dots, onProgress: Progress): Promise<void> {
  if (!device.gatt) throw new PrintError('このBluetooth機器には接続できません。');
  try {
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(BLE_SERVICE);
    const output = await service.getCharacteristic(BLE_WRITE);
    const input = await service.getCharacteristic(BLE_NOTIFY);
    const replies = new Replies();
    input.addEventListener('characteristicvaluechanged', () => input.value && replies.push(input.value));
    await input.startNotifications();

    const [job] = buildBlocks(dots, dots.length / WIDTH);
    const data = new Uint8Array([...job!, ...STATUS]);
    for (let start = 0; start < data.length; start += BLE_CHUNK) {
      // Unacknowledged writes overrun the printer and cut long images short.
      await output.writeValueWithResponse(data.slice(start, start + BLE_CHUNK));
      onProgress(Math.min(1, (start + BLE_CHUNK) / data.length));
    }
    checkReply(await replies.next(10_000 + data.length));
  } finally {
    device.gatt.disconnect();
  }
}
