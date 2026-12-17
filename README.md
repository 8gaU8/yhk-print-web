# yhk-print-web

感熱プリンター`YHK-C304`で画像を印刷する、1ページだけのWebアプリです。画像はブラウザの中で処理し、サーバーには送りません。同じ印刷コードを使うコマンドも入っています。

<https://8gau8.github.io/yhk-print-web/>

## 使い方

上のページを開き、画像を選んで印刷します。初回は、ブラウザの画面でプリンターを選びます。手元で動かす場合は次のとおりです。

```sh
pnpm install
pnpm dev
```

| ブラウザ | Bluetooth | USB |
|---|---|---|
| Chrome（Mac） | ○ | ○ |
| Chrome（Android） | 未確認 | 未確認 |
| Bluefy（iPhone、iPad） | 未確認 | × |
| Safari、Firefox | × | × |

- ブラウザが対応している接続のボタンだけを表示します。
- `localhost`以外で使うには、HTTPSで公開する必要があります。
- プリンターから完了の返事がなければ、エラーを表示します。

## コマンド

Node 24以降で、TypeScriptのファイルをそのまま実行します。Macでだけ確認しています。

```sh
pnpm install
node cli/main.ts photo.jpg                        # USBがつながっていればUSB、なければBluetooth
node cli/main.ts photo.jpg --via ble              # 接続を指定（usb、ble）
node cli/main.ts photo.jpg --rotate 90            # 時計回りに回転
node cli/main.ts qr.png --no-dither               # 文字やQRコード向け
node cli/main.ts photo.jpg --halftone 1           # 丸い網点で表現。数字は点の間隔（0.5〜5mm）
node cli/main.ts photo.jpg --density 15           # 薄く印刷。0（最も薄い）〜31（最も濃い、既定）
node cli/main.ts photo.jpg --preview preview.png  # 印刷せず、仕上がりを画像で保存
node cli/main.ts --connect                        # Bluetoothでつないだまま、入力した画像を次々に印刷
node cli/main.ts --status                         # 印刷せず、電池の電圧を表示
```

どのフォルダからでも使うには、PATHの通った場所にリンクを置きます。

```sh
ln -s "$PWD/cli/main.ts" ~/.local/bin/yhk-print-node
```

## Bluetoothの接続とランプ

プリンターのランプは、Bluetoothでつながっている間は点灯し、切れると点滅します。Webページの「Bluetoothに接続」か、コマンドの`--connect`を使うと、切断するまで点灯したままになります。つないでいる間は、スマホなどほかの機器から接続できないことがあります。

使わずに印刷した場合は、印刷が終わるたびに切断します。

## 電池の表示

印刷が終わると、電池の電圧と目安を表示します。プリンターは残量（%）を返さないので、電圧から判定しています。3.7V未満を「少なめ」、3.5V未満を「残りわずか」とする境目は、一般的なリチウムイオン電池をもとにした仮の値です。USB接続中は電圧が高めに出る可能性があるため、判定しません。

## 構成

- `src/raster.ts`、`src/printer.ts`: 白黒変換と印刷の手順。Webとコマンドで共通
- `src/`のほかのファイル: Webページ
- `cli/`: コマンド

## 公開用ファイル

```sh
pnpm test
pnpm build
```

`dist/`に静的ファイルができます。どのフォルダに置いても動きます。`main`にpushすると、テストとビルドのあとGitHub Pagesに公開されます。

## ライセンス

[MIT](LICENSE)
