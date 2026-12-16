# yhk-print-web

感熱プリンター`YHK-C304`で画像を印刷する、1ページだけのWebアプリです。画像はブラウザの中で処理し、サーバーには送りません。

## 使い方

```sh
npm install
npm run dev
```

表示されたURLを開き、画像を選んで印刷します。初回は、ブラウザの画面でプリンターを選びます。

| ブラウザ | Bluetooth | USB |
|---|---|---|
| Chrome（Mac） | ○ | 未確認 |
| Chrome（Android） | 未確認 | 未確認 |
| Bluefy（iPhone、iPad） | 未確認 | × |
| Safari、Firefox | × | × |

- ブラウザが対応している接続のボタンだけを表示します。
- `localhost`以外で使うには、HTTPSで公開する必要があります。
- プリンターから完了の返事がなければ、エラーを表示します。

## 公開用ファイル

```sh
npm test
npm run build
```

`dist/`に静的ファイルができます。GitHub Pagesなど、どのフォルダに置いても動きます。
