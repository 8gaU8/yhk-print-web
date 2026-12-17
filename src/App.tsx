import { type ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import { paintDots, renderImage, type Rotation } from './image.ts';
import {
  type BleConnection,
  chooseBle,
  chooseUsb,
  connectBle,
  describeBattery,
  printUsb,
  type Progress,
} from './printer.ts';
import { DARKEST, type Dots, DOTS_PER_MM, type Tone, WIDTH } from './raster.ts';

const TONES: [label: string, tone: Tone][] = [
  ['細かい点（写真向け）', 'dither'],
  ['網点・小', 0.75],
  ['網点・中', 1],
  ['網点・大', 1.5],
  ['なし（文字、QRコード向け）', 'plain'],
];

type Status = { kind: 'busy' | 'done' | 'error'; text: string; progress?: number };

const hasBle = 'bluetooth' in navigator;
const hasUsb = 'usb' in navigator;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function App() {
  const [image, setImage] = useState<ImageBitmap>();
  const [rotation, setRotation] = useState<Rotation>(0);
  const [tone, setTone] = useState<Tone>('dither');
  const [density, setDensity] = useState(DARKEST);
  const [brightness, setBrightness] = useState(100); // percent
  const [angle, setAngle] = useState(45);
  const [status, setStatus] = useState<Status>();
  const [connection, setConnection] = useState<BleConnection>(); // Kept open by the connect button.
  const bleDevice = useRef<BluetoothDevice>(null); // Remembered so reprints skip the chooser.
  const preview = useRef<HTMLCanvasElement>(null);
  const busy = status?.kind === 'busy';

  const rendered = useMemo((): { dots?: Dots; error?: string } => {
    if (!image) return {};
    try {
      return { dots: renderImage(image, rotation, tone, { brightness: brightness / 100, angle }) };
    } catch (error) {
      return { error: messageOf(error) };
    }
  }, [image, rotation, tone, brightness, angle]);
  const { dots } = rendered;

  useEffect(() => {
    if (dots && preview.current) paintDots(preview.current, dots);
  }, [dots]);

  const open = async (file: File | undefined) => {
    if (!file) return;
    try {
      setImage(await createImageBitmap(file));
      setRotation(0);
      setStatus(undefined);
    } catch {
      setStatus({ kind: 'error', text: 'この画像は開けません。PNGかJPEGで試してください。' });
    }
  };

  useEffect(() => {
    if (busy) return;
    const onPaste = (event: ClipboardEvent) => void open(event.clipboardData?.files[0]);
    const onDrop = (event: DragEvent) => {
      event.preventDefault();
      void open(event.dataTransfer?.files[0]);
    };
    const onDragOver = (event: DragEvent) => event.preventDefault();
    addEventListener('paste', onPaste);
    addEventListener('drop', onDrop);
    addEventListener('dragover', onDragOver);
    return () => {
      removeEventListener('paste', onPaste);
      removeEventListener('drop', onDrop);
      removeEventListener('dragover', onDragOver);
    };
  }, [busy]);

  /** Null if the chooser was cancelled. */
  const openBle = async (): Promise<BleConnection | null> => {
    const device = bleDevice.current ?? (await chooseBle(navigator.bluetooth));
    if (!device) return null;
    bleDevice.current = null; // Forget it on failure, so the next try asks again.
    const opened = await connectBle(device);
    bleDevice.current = device;
    return opened;
  };

  const connect = async () => {
    setStatus({ kind: 'busy', text: '接続しています…' });
    try {
      const opened = await openBle();
      if (!opened) return setStatus(undefined);
      // Also fires when the printer is switched off or out of range.
      bleDevice.current?.addEventListener('gattserverdisconnected', () => setConnection(undefined), { once: true });
      const voltage = await opened.readVoltage();
      setConnection(opened);
      setStatus({ kind: 'done', text: `接続しました。${describeBattery(voltage, 'ble')}` });
    } catch (error) {
      setStatus({ kind: 'error', text: messageOf(error) });
    }
  };

  const disconnect = () => {
    connection?.disconnect();
    setConnection(undefined);
    setStatus({ kind: 'done', text: '切断しました。' });
  };

  const print = async (via: 'usb' | 'ble') => {
    if (!dots) return;
    const onProgress: Progress = (progress) => setStatus({ kind: 'busy', text: '印刷しています…', progress });
    setStatus({ kind: 'busy', text: '接続しています…' });
    try {
      let voltage: number;
      if (via === 'usb') {
        const device = await chooseUsb();
        if (!device) return setStatus(undefined);
        voltage = await printUsb(device, dots, onProgress, density);
      } else {
        const opened = connection ?? (await openBle());
        if (!opened) return setStatus(undefined);
        voltage = await opened.print(dots, onProgress, density);
        if (!connection) opened.disconnect();
      }
      setStatus({ kind: 'done', text: `印刷しました。${describeBattery(voltage, via)}` });
    } catch (error) {
      setStatus({ kind: 'error', text: messageOf(error) });
    }
  };

  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    void open(event.target.files?.[0]);
    event.target.value = ''; // Lets the same file be picked again.
  };

  return (
    <main>
      <header>
        <h1>YHK Print</h1>
        <p>YHK-C304で画像を印刷</p>
        {hasBle && (
          <button type="button" disabled={busy} onClick={connection ? disconnect : connect}>
            {connection ? 'Bluetoothを切断' : 'Bluetoothに接続'}
          </button>
        )}
      </header>

      <label className={image ? 'picker compact' : 'picker'}>
        <input type="file" accept="image/*" onChange={pick} disabled={busy} />
        <strong>{image ? '別の画像を選ぶ' : '画像を選ぶ'}</strong>
        {!image && <span>ドラッグや貼り付けでも開けます</span>}
      </label>

      {dots && (
        <>
          <figure>
            <div className="paper">
              <canvas ref={preview} role="img" aria-label="印刷の仕上がり" />
            </div>
            <figcaption>
              {WIDTH / DOTS_PER_MM} × {Math.round(dots.length / WIDTH / DOTS_PER_MM)} mm
            </figcaption>
          </figure>

          <div className="options">
            <button type="button" disabled={busy} onClick={() => setRotation(((rotation + 90) % 360) as Rotation)}>
              90°回転
            </button>
            <label>
              濃淡
              <select
                value={TONES.findIndex(([, value]) => value === tone)}
                disabled={busy}
                onChange={(event) => setTone(TONES[Number(event.target.value)]![1])}
              >
                {TONES.map(([label], index) => (
                  <option key={label} value={index}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {typeof tone === 'number' && (
              <label>
                網点の角度
                <input
                  type="range"
                  min={0}
                  max={90}
                  step={5}
                  value={angle}
                  disabled={busy}
                  onChange={(event) => setAngle(Number(event.target.value))}
                />
                <output>{angle}°</output>
              </label>
            )}
            <label>
              明るさ
              <input
                type="range"
                min={50}
                max={200}
                step={5}
                value={brightness}
                disabled={busy}
                onChange={(event) => setBrightness(Number(event.target.value))}
              />
              <output>{brightness}%</output>
            </label>
            <label>
              濃さ
              <input
                type="range"
                min={0}
                max={DARKEST}
                value={density}
                disabled={busy}
                onChange={(event) => setDensity(Number(event.target.value))}
              />
              <output>{density}</output>
            </label>
          </div>

          <div className="print">
            {hasUsb && (
              <button type="button" disabled={busy} onClick={() => print('usb')}>
                USBで印刷
              </button>
            )}
            {hasBle && (
              <button type="button" disabled={busy} onClick={() => print('ble')}>
                Bluetoothで印刷
              </button>
            )}
          </div>
        </>
      )}

      {busy && <progress value={status.progress} aria-label="印刷の進み具合" />}
      <p className={`status ${status?.kind ?? ''}`} role="status">
        {rendered.error ?? status?.text}
      </p>

      {!hasUsb && !hasBle && (
        <p className="notice">
          このブラウザからは印刷できません。パソコンとAndroidではChromeかEdge、iPhoneとiPadではBluefyというアプリで、このページを開いてください。
        </p>
      )}
    </main>
  );
}
