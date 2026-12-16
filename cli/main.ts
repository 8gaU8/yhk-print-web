#!/usr/bin/env node
import { parseArgs } from 'node:util';
import {
  chooseBle,
  describeBattery,
  findUsb,
  printBle,
  PrintError,
  printUsb,
  readVoltageBle,
  readVoltageUsb,
} from '../src/printer.ts';
import { DOTS_PER_MM, WIDTH } from '../src/raster.ts';
import { readImage, saveImage } from './image.ts';

const USAGE = `使い方: yhk-print-node 画像 [オプション]
        yhk-print-node --status [--via auto|usb|ble]

  --via auto|usb|ble      接続方法。autoはUSBがつながっていればUSB、なければBluetooth（既定）
  --rotate 0|90|180|270   時計回りの回転
  --no-dither             濃淡を点で表現しない。文字やQRコード向け
  --preview ファイル      印刷せず、仕上がりを画像で保存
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
      preview: { type: 'string' },
      status: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) return null;
  if (positionals.length !== (values.status ? 0 : 1)) {
    if (values.status) throw new PrintError('--statusに画像は指定できません。');
    throw new PrintError('画像を1つ指定してください。使い方は --help で確認できます。');
  }
  if (!['auto', 'usb', 'ble'].includes(values.via)) throw new PrintError('--viaにはauto、usb、bleのどれかを指定してください。');
  if (!['0', '90', '180', '270'].includes(values.rotate)) {
    throw new PrintError('--rotateには0、90、180、270のどれかを指定してください。');
  }
  return { ...values, path: positionals[0] };
}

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

async function main(): Promise<void> {
  const options = readArguments();
  if (!options) return console.log(USAGE);
  if (!options.path) {
    const device = await openUsb(options.via);
    const voltage = device ? await readVoltageUsb(device) : await readVoltageBle(await openBle());
    return console.log(describeBattery(voltage, device ? 'usb' : 'ble'));
  }

  const dots = await readImage(options.path, Number(options.rotate), !options['no-dither']);
  const height = dots.length / WIDTH;
  const size = `${WIDTH / DOTS_PER_MM} × ${Math.round(height / DOTS_PER_MM)} mm`;
  if (options.preview) {
    await saveImage(options.preview, dots);
    return console.log(`${options.preview}に保存しました（${size}）。`);
  }
  if (height > MAX_HEIGHT) throw new PrintError(`画像が縦に長すぎます（${size}）。`);

  const onProgress = (fraction: number) => {
    if (process.stdout.isTTY) process.stdout.write(`\r${Math.round(fraction * 100)}%${fraction === 1 ? '\n' : ''}`);
  };
  const usbDevice = await openUsb(options.via);
  console.log(`${usbDevice ? 'USB' : 'Bluetooth'}で印刷します（${size}）。`);
  const voltage = usbDevice
    ? await printUsb(usbDevice, dots, onProgress)
    : await printBle(await openBle(), dots, onProgress);
  console.log(`印刷しました。${describeBattery(voltage, usbDevice ? 'usb' : 'ble')}`);
}

try {
  await main();
  process.exit(0); // The USB and Bluetooth libraries can keep Node running.
} catch (error) {
  console.error(`yhk-print-node: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
