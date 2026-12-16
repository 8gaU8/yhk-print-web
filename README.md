# yhk-print-web

感熱プリンター`YHK-C304`で画像を印刷する、1ページだけのWebアプリです。画像はブラウザの中で処理し、サーバーには送りません。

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

## 公開用ファイル

```sh
pnpm test
pnpm build
```

`dist/`に静的ファイルができます。どのフォルダに置いても動きます。`main`にpushすると、テストとビルドのあとGitHub Pagesに公開されます。
