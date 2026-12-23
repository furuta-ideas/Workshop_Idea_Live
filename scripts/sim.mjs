// ライブ進行ロジックのシミュレーション（Cloudflare なしで Node 上で動かす）。
//   node scripts/sim.mjs
// SessionRoom を esbuild でまとめ、偽の Durable Object 環境（ストレージ・WebSocket・時計）で動かして検証する。
import { build } from "esbuild";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import os from "node:os";

const root = path.resolve(import.meta.dirname, "..");
const outFile = path.join(os.tmpdir(), "wil-session-sim.mjs");
await build({
  entryPoints: [path.join(root, "worker/session.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: outFile,
  logLevel: "error",
  plugins: [
    {
      name: "stub-cloudflare",
      setup(b) {
        b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: "stub", namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }",
        }));
      },
    },
  ],
});
const { SessionRoom } = await import(pathToFileURL(outFile).href);

// ---- 偽の実行環境 ----
let clock = 1_800_000_000_000;
Date.now = () => clock;
const advance = (ms) => (clock += ms);

class FakeStorage {
  constructor() { this.data = new Map(); this.alarm = null; }
  async get(k) { return this.data.get(k); }
  async put(k, v) { if (typeof k === "string") this.data.set(k, structuredClone(v)); else for (const [kk, vv] of Object.entries(k)) this.data.set(kk, structuredClone(vv)); }
  async delete(k) { for (const kk of Array.isArray(k) ? k : [k]) this.data.delete(kk); }
  async list({ prefix = "" } = {}) { return new Map([...this.data].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, structuredClone(v)])); }
  async getAlarm() { return this.alarm; }
  async setAlarm(t) { this.alarm = t; }
}
class FakeWS {
  constructor() { this.sent = []; this.att = null; this.tags = []; }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() {}
  serializeAttachment(o) { this.att = structuredClone(o); }
  deserializeAttachment() { return this.att; }
  last(type = "state") { return [...this.sent].reverse().find((m) => m.t === type); }
}
globalThis.WebSocketPair = class { constructor() { this[0] = {}; this[1] = new FakeWS(); } };
globalThis.Response = class { constructor(body, init = {}) { this.body = body; this.status = init.status ?? 200; this.webSocket = init.webSocket; } };

function makeRoom(storage) {
  const sockets = [];
  const ctx = {
    storage,
    blockConcurrencyWhile: (fn) => (ctx._ready = fn()),
    acceptWebSocket: (ws, tags) => { ws.tags = tags; sockets.push(ws); },
    getWebSockets: (tag) => sockets.filter((w) => w.tags.includes(tag)),
  };
  const room = new SessionRoom(ctx, {});
  return { room, ctx, sockets, ready: () => ctx._ready };
}
async function connect(room, role, pid) {
  const headers = new Headers(role === "presenter" ? { "x-wil-presenter": "1" } : {});
  const res = await room.fetch(new Request(`https://x/ws/123456?pid=${pid}`, { headers }));
  assert.equal(res.status, 101);
  return res.webSocket ?? null;
}
const send = (room, ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));
const flush = async (room) => { advance(200); await room.alarm(); };

// ---- シナリオ ----
const storage = new FakeStorage();
let env = makeRoom(storage);
await env.ready();
const { room } = env;
assert.equal(await room.create("kashiwanoha"), true);
assert.equal(await room.create("kashiwanoha"), false, "同じコードは再作成できない");

const find = (pid) => env.sockets.find((w) => w.att?.pid === pid);
await connect(room, "presenter", "presenter0");
for (const pid of ["alice-0001", "bob-000002", "carol-0003"]) await connect(room, "audience", pid);
const P = find("presenter0"), A = find("alice-0001"), B = find("bob-000002"), C = find("carol-0003");
for (const [ws, name] of [[A, "アリス"], [B, "ボブ"], [C, ""]]) await send(room, ws, { t: "hello", name });
assert.equal(C.last().name.startsWith("ゲスト"), true, "名前が空ならゲスト名");
await flush(room);
assert.equal(P.last().audience, 3);
assert.equal(P.last().index, 0);
console.log("ok: 接続・ニックネーム");

// 投票（複数回答）
const goto = async (i) => { await send(room, P, { t: "goto", index: i }); await flush(room); };
await goto(1);
assert.equal(A.last().index, 1);
await send(room, A, { t: "answer", slide: "interest-before", idxs: [0, 1, 1] }); // 重複は1つに
await send(room, B, { t: "answer", slide: "interest-before", idxs: [1] });
await send(room, C, { t: "answer", slide: "interest-before", idxs: [99, -1, 1.5] }); // 不正は無視
await flush(room);
assert.deepEqual(P.last().counts.slice(0, 3), [1, 2, 0]);
assert.equal(P.last().answered, 2);
assert.deepEqual(A.last().my.idxs, [0, 1]);
await send(room, A, { t: "answer", slide: "interest-before", idxs: [2, 3, 4] }); // 選び直し（置き換え）
await flush(room);
assert.deepEqual(P.last().counts.slice(0, 5), [0, 1, 1, 1, 1]);
await send(room, A, { t: "answer", slide: "interest-after", idxs: [0] }); // 別スライド宛ては無視
await send(room, B, { t: "answer", slide: "interest-before", idxs: [] }); // 全部外す
await flush(room);
assert.equal(P.last().answered, 1);
await send(room, P, { t: "close" });
await send(room, C, { t: "answer", slide: "interest-before", idxs: [0] }); // 締め切り後は無効
await flush(room);
assert.equal(P.last().phase, "closed");
assert.equal(P.last().counts[0], 0);
await send(room, P, { t: "open" });
await send(room, C, { t: "answer", slide: "interest-before", idxs: [0, 8] });
await flush(room);
assert.equal(P.last().counts[0], 1);
assert.equal(P.last().counts[8], 1);
console.log("ok: 複数回答の投票（置き換え・重複・不正値・締め切り・再開）");

// メモ
await goto(2);
await send(room, A, { t: "note", slide: "memo-practice", text: "  環境が整っている  " });
await send(room, B, { t: "note", slide: "memo-practice", text: "ペンギンの像がかわいい" });
await send(room, B, { t: "note", slide: "memo-practice", text: "   " }); // 空は無視
await flush(room);
assert.equal(P.last().notes.length, 2);
assert.equal(P.last().notes[1].text, "環境が整っている");
assert.equal(P.last().notes[0].name, "ボブ", "新しい順");
assert.equal(A.last().my.notes, 1);
for (let i = 0; i < 30; i++) await send(room, C, { t: "note", slide: "memo-practice", text: `n${i}` });
await flush(room);
assert.equal(P.last().notes.filter((n) => n.name.startsWith("ゲスト")).length, 20, "1人20件まで");
console.log("ok: メモ（トリム・空欄・件数上限）");

// クイズ
await goto(7); // quiz-1: 正解は 千葉県(1)
assert.ok(P.last().remainingMs > 19_000 && P.last().remainingMs <= 20_000, "制限時間 20 秒が数え始められている");
await send(room, A, { t: "answer", slide: "quiz-1", idxs: [1] });
advance(10_000);
await send(room, B, { t: "answer", slide: "quiz-1", idxs: [1] });
await send(room, C, { t: "answer", slide: "quiz-1", idxs: [0] });
await send(room, C, { t: "answer", slide: "quiz-1", idxs: [1] }); // 2回目は無効
await flush(room);
assert.deepEqual(P.last().counts, [1, 2, 0, 0], "回答中も、選ばれた数をリアルタイムに出す");
assert.equal(P.last().correct, undefined, "正解は公開まで出さない");
assert.equal(P.last().answered, 3);
await send(room, P, { t: "close" });
await flush(room);
assert.equal(P.last().phase, "revealed");
assert.equal(P.last().correct, 1);
assert.deepEqual(P.last().counts, [1, 2, 0, 0]);
assert.equal(A.last().my.correct, true);
assert.equal(C.last().my.correct, false);
assert.ok(A.last().my.points > B.last().my.points, "早い人の方が高得点");
assert.ok(B.last().my.points >= 500 && A.last().my.points <= 1000);
assert.equal(A.last().my.rank, 1);
assert.equal(B.last().my.rank, 2);
assert.equal(C.last().my.rank, null);
const aPts = A.last().my.points;
console.log(`ok: クイズ採点（A=${aPts}点, B=${B.last().my.points}点）`);

// 時間切れ→自動で正解公開、二重採点なし
await goto(8);
await send(room, A, { t: "answer", slide: "quiz-2", idxs: [1] });
advance(21_000);
await room.alarm();
assert.equal(P.last().phase, "revealed");
await send(room, B, { t: "answer", slide: "quiz-2", idxs: [1] }); // 公開後は無効
assert.equal(room.scores.get("bob-000002") ?? 0, B.last().my.score);
await goto(7); await goto(8);
assert.equal(A.last().my.score, aPts + A.last().my.points, "スライドを行き来しても二重採点しない");
console.log("ok: 時間切れの自動締め切り・二重採点なし");

// 3問目: Cだけ全問不正解のままで、リセットで点を戻す
await goto(9);
await send(room, B, { t: "answer", slide: "quiz-3", idxs: [2] });
await send(room, P, { t: "close" });
await flush(room);
const bBefore = B.last().my.score;
await send(room, P, { t: "reset" });
await flush(room);
assert.equal(P.last().phase, "open");
assert.ok(bBefore > B.last().my.points);
await goto(8); await goto(9);
assert.equal(B.last().my.score < bBefore, true, "リセットで得点が戻る");
console.log("ok: クイズのリセット");

// 結果発表
await goto(16);
const board = P.last().board;
assert.ok(board.length >= 2 && board[0].score >= board[1].score);
assert.equal(board[0].name, "アリス");
assert.equal(A.last().my.rank, 1);
console.log("ok: 結果発表", board.map((r) => `${r.name}:${r.score}`).join(", "));

// 退避からの復帰（新しいインスタンスが同じストレージから状態を復元する）
const env2 = makeRoom(storage);
await env2.ready();
await connect(env2.room, "audience", "alice-0001");
const A2 = env2.sockets.find((w) => w.att?.pid === "alice-0001");
assert.equal(A2.last().my.score, A.last().my.score);
assert.equal(A2.last().index, 16);
assert.equal(A2.last().name, "アリス");
console.log("ok: 退避後の復元");

// リアクションのまとめ配信と上限
await send(room, A, { t: "react", kind: "heart", n: 5 });
await send(room, B, { t: "react", kind: "heart", n: 1000 }); // 上限20に丸める
await send(room, B, { t: "react", kind: "nope", n: 1 }); // 不明な種類は無視
await flush(room);
assert.equal(P.last("reactions").counts.heart, 25);
console.log("ok: リアクション");

console.log("PASS");
fs.rmSync(outFile, { force: true });
