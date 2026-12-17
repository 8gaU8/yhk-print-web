#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import {
  chooseBle,
  connectBle,
  describeBattery,
  findUsb,
  PrintError,
  printUsb,
  readVoltageUsb,
} from '../src/printer.ts';
import { DARKEST, DOTS_PER_MM, type Tone, WIDTH } from '../src/raster.ts';
import { readImage, saveImage } from './image.ts';

const USAGE = `使い方: yhk-print-node 画像 [オプション]
        yhk-print-node --connect [--rotate 角度] [--no-dither | --halftone 間隔] [--density 濃さ]
        yhk-print-node --status [--via auto|usb|ble]

  --via auto|usb|ble      接続方法。autoはUSBがつながっていればUSB、なければBluetooth（既定）
  --rotate 0|90|180|270   時計回りの回転
  --no-dither             濃淡を点で表現しない。文字やQRコード向け
  --halftone 間隔         丸い網点で表現。間隔は0.5〜5mmで、1前後が目安
  --density 0〜31         印刷の濃さ。0が最も薄く、31が最も濃い（既定）
  --preview ファイル      印刷せず、仕上がりを画像で保存
  --connect               Bluetoothでつないだまま、入力した画像を次々に印刷
  --status                印刷せず、電池の電圧を表示
  --help                  この説明を表示`;

const MAX_HEIGHT = 0xffff; // The raster command counts rows in 16 bits.

function readArguments() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      via: { type: 'string', default: 'auto' },
      rotate: { type: 'string', default: '0' },
      'no-dither': { type: 'boolean', default: false },
      halftone: { type: 'string' },
      density: { type: 'string', default: String(DARKEST) },
      preview: { type: 'string' },
      connect: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) return null;
  if (values.connect && (values.status || values.preview || values.via === 'usb')) {
    throw new PrintError('--connectは、--status、--preview、--via usbと一緒に使えません。');
  }
  if (positionals.length !== (values.status || values.connect ? 0 : 1)) {
    if (values.status) throw new PrintError('--statusに画像は指定できません。');
    if (values.connect) throw new PrintError('--connectでは、つないだあとに画像を入力してください。');
    throw new PrintError('画像を1つ指定してください。使い方は --help で確認できます。');
  }
  if (!['auto', 'usb', 'ble'].includes(values.via)) throw new PrintError('--viaにはauto、usb、bleのどれかを指定してください。');
  if (!['0', '90', '180', '270'].includes(values.rotate)) {
    throw new PrintError('--rotateには0、90、180、270のどれかを指定してください。');
  }
  const spacing = Number(values.halftone);
  if (values.halftone !== undefined && !(spacing >= 0.5 && spacing <= 5)) {
    throw new PrintError('--halftoneには0.5から5（mm）を指定してください。');
  }
  if (values.halftone !== undefined && values['no-dither']) {
    throw new PrintError('--halftoneと--no-ditherは一緒に使えません。');
  }
  const density = Number(values.density);
  if (!/^\d+$/.test(values.density) || density > DARKEST) {
    throw new PrintError(`--densityには0から${DARKEST}の整数を指定してください。`);
  }
  const tone: Tone = values.halftone !== undefined ? spacing : values['no-dither'] ? 'plain' : 'dither';
  return { ...values, tone, density, path: positionals[0] };
}

type Options = NonNullable<ReturnType<typeof readArguments>>;

// Loaded only when needed: macOS may ask for Bluetooth permission as it starts.
async function openBle(): Promise<BluetoothDevice> {
  const { Bluetooth } = await import('webbluetooth');
  const bluetooth = new Bluetooth({ scanTime: 10, deviceFound: () => true });
  const device = await chooseBle(bluetooth as unknown as globalThis.Bluetooth).catch((error: unknown) => {
    if (String(error).includes('no devices found')) return null;
    throw error;
  });
  if (!device) throw new PrintError('BluetoothでYHK-C304が見つかりません。電源が入っているか確認してください。');
  return device;
}

/** The USB printer, or undefined to use Bluetooth. */
async function openUsb(via: string): Promise<USBDevice | undefined> {
  if (via === 'ble') return undefined;
  const { WebUSB } = await import('usb');
  const device = await findUsb(new WebUSB({ allowAllDevices: true }));
  if (!device && via === 'usb') throw new PrintError('USBでYHK-C304が見つかりません。');
  return device;
}

async function load(path: string, options: Options) {
  const dots = await readImage(path, Number(options.rotate), options.tone);
  const height = dots.length / WIDTH;
  const size = `${WIDTH / DOTS_PER_MM} × ${Math.round(height / DOTS_PER_MM)} mm`;
  if (!options.preview && height > MAX_HEIGHT) throw new PrintError(`画像が縦に長すぎます（${size}）。`);
  return { dots, size };
}

function onProgress(fraction: number): void {
  if (process.stdout.isTTY) process.stdout.write(`\r${Math.round(fraction * 100)}%${fraction === 1 ? '\n' : ''}`);
}

/** A path as typed, or as a terminal writes a dropped file: quoted or with escapes. */
function cleanPath(line: string): string {
  const path = line.trim();
  const quoted = /^(['"])(.*)\1$/.exec(path);
  return quoted ? quoted[2]! : path.replace(/\\(.)/g, '$1');
}

/** Stays connected, which keeps the printer's lamp lit, and prints each image entered. */
async function printEntered(options: Options): Promise<void> {
  const device = await openBle();
  const connection = await connectBle(device);
  console.log(`接続しました。${describeBattery(await connection.readVoltage(), 'ble')}`);
  console.log('画像のパスを入力するか、ファイルをドラッグしてください。何も入力せずEnterを押すと終了します。');

  const input = createInterface({ input: process.stdin, output: process.stdout, prompt: '画像> ' });
  let open = true;
  let lost = false;
  input.on('close', () => (open = false));
  device.addEventListener('gattserverdisconnected', () => {
    lost = true;
    input.close();
  });
  input.prompt();
  for await (const line of input) {
    const path = cleanPath(line);
    if (!path || lost) break;
    const image = await load(path, options).catch((error: Error) => console.error(error.message));
    if (image) {
      const voltage = await connection.print(image.dots, onProgress, options.density);
      console.log(`印刷しました（${image.size}）。${describeBattery(voltage, 'ble')}`);
    }
    if (open) input.prompt();
  }
  if (lost) throw new PrintError('Bluetoothの接続が切れました。');
  connection.disconnect();
  console.log('切断しました。');
}

async function main(): Promise<void> {
  const options = readArguments();
  if (!options) return console.log(USAGE);
  if (options.connect) return printEntered(options);

  const image = options.path ? await load(options.path, options) : undefined;
  if (image && options.preview) {
    await saveImage(options.preview, image.dots);
    return console.log(`${options.preview}に保存しました（${image.size}）。`);
  }

  const usbDevice = await openUsb(options.via);
  if (image) console.log(`${usbDevice ? 'USB' : 'Bluetooth'}で印刷します（${image.size}）。`);
  let voltage: number;
  if (usbDevice) {
    voltage = image ? await printUsb(usbDevice, image.dots, onProgress, options.density) : await readVoltageUsb(usbDevice);
  } else {
    const connection = await connectBle(await openBle());
    voltage = image ? await connection.print(image.dots, onProgress, options.density) : await connection.readVoltage();
    connection.disconnect();
  }
  console.log(`${image ? '印刷しました。' : ''}${describeBattery(voltage, usbDevice ? 'usb' : 'ble')}`);
}

try {
  await main();
  process.exit(0); // The USB and Bluetooth libraries can keep Node running.
} catch (error) {
  console.error(`yhk-print-node: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
