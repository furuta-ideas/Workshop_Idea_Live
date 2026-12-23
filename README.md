# Workshop_Idea_Live

講演・ワークショップで、発表者と聴衆がリアルタイムにやりとりするためのツール。聴衆はスマホだけで参加し、回答が画面にアニメーションで反映され、♥ などのリアクションを送れる。

- 仕様書: [docs/spec.html](docs/spec.html)（最新）
- 公開先（開発版）: https://workshop-idea-live.furuta-ideas.workers.dev
- 兄弟ツール: [Workshop_Idea_Deck](https://github.com/furuta-ideas/Workshop_Idea_Deck)（ログイン方式・画面構成を共通にしている）

## 構成

| 場所 | 内容 |
|---|---|
| `web/` | フロント（React + Vite）。管理画面は Deck と同じ見た目、発表・参加者画面は柏の葉の淡緑テーマ |
| `worker/` | Cloudflare Worker。`session.ts` が1回のライブ（WebSocket）、`admin.ts` がログインと一覧 |
| `shared/` | フロントと Worker で共有する型・定数 |
| `scripts/sim.mjs` | ライブ進行ロジックのシミュレーション |
| `scripts/smoke.mjs` | 実環境の負荷テスト（最大1,000接続） |
| `shared/decks.ts` | デッキ定義（柏の葉視察会の18枚）。クイズの正解は `worker/answers.ts` |

## 認証

発表者（管理者）は、`wrangler.jsonc` の `ADMIN_EMAILS` に載せたメールだけ。Deck と同じく、メールに届く6桁の認証コードでログインする（24時間有効）。聴衆はログイン不要で、QR または参加コードから入る。

認証コードのメール送信には Gmail の SMTP を使う。次のシークレットを Cloudflare に登録する（Git に入れない）。

```sh
npx wrangler secret put SMTP_USER       # 送信元 Gmail アドレス
npx wrangler secret put SMTP_PASSWORD   # Google のアプリパスワード（16文字）
```

## 開発

```sh
npm install
npm run typecheck
npm run deploy      # 型チェック → ビルド → Cloudflare へデプロイ
```

初回のみ `npx wrangler login` が必要。

### ローカル実行について

Windows の Smart App Control が有効な PC では、署名のない `workerd.exe` が起動できず `wrangler dev` が動かない。その場合は Cloudflare にデプロイして確認する。

### ロジックの検証（Cloudflare 不要）

```sh
npm run sim   # 複数回答・メモ・クイズ採点・時間切れ・結果発表・退避後の復元・リアクション
```

### 負荷テスト

発表者の接続には管理者ログインが必要なため、ブラウザでログイン後に Cookie `wil_session` の値を環境変数に渡す。

```sh
WIL_COOKIE="wil_session=…" node scripts/smoke.mjs https://workshop-idea-live.furuta-ideas.workers.dev 1000
```

## クイズの BGM

`shared/decks.ts` の `quizBgm` に YouTube の動画 ID を書くと、クイズの回答中だけ、その曲を流す（問題ごとに頭から、終われば繰り返し）。YouTube の公式の埋め込みプレーヤーを画面の隅に小さく表示して再生する。**音声ファイルのダウンロード・配布はしない**（YouTube の規約と著作権のため）。

## 注意

このリポジトリは公開。元の PDF、参加者データ、シークレットはコミットしない（`.gitignore` 参照）。
