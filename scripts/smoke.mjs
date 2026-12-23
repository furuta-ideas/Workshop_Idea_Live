// 実環境の負荷テスト: WIL_COOKIE="wil_session=…" node scripts/smoke.mjs [BASE_URL] [聴衆数]
// 例: node scripts/smoke.mjs https://workshop-idea-live.furuta-ideas.workers.dev 1000
// セッションを作成 → 発表者1 + 聴衆N が接続 → 複数回答の投票 → リアクション連打 → クイズ → 結果発表を検証する。
// 発表者の操作は管理者ログインが必要なため、ブラウザでログイン後の Cookie（wil_session）を WIL_COOKIE に渡す。

const BASE = process.argv[2] ?? "https://workshop-idea-live.furuta-ideas.workers.dev";
const N = Number(process.argv[3] ?? 50);
const WS_BASE = BASE.replace(/^http/, "ws");
const COOKIE = process.env.WIL_COOKIE ?? "";
if (!COOKIE) {
  console.error("WIL_COOKIE が未設定です。ログイン後の Cookie（wil_session=…）を環境変数に渡してください。");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (m) => { console.error("FAIL:", m); process.exit(1); };

function open(url, headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error("ws error " + url));
  });
}

const res = await fetch(`${BASE}/api/sessions`, {
  method: "POST",
  headers: { cookie: COOKIE, origin: BASE, "content-type": "application/json" },
  body: JSON.stringify({ title: "smoke test" }),
});
if (!res.ok) fail(`create session: ${res.status}`);
const { code } = await res.json();
console.log(`session ${code} / audience ${N}`);

// 発表者（ログインしていない接続は拒否される）
await open(`${WS_BASE}/ws/${code}?role=presenter`).then(() => fail("presenter without login was accepted"), () => console.log("ok: presenter without login rejected"));
let st = null;
let onState = () => {};
let reactionTotal = 0;
const presenter = await open(`${WS_BASE}/ws/${code}?role=presenter`, { cookie: COOKIE });
presenter.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.t === "state") { st = m; onState(m); }
  else if (m.t === "reactions") reactionTotal += Object.values(m.counts).reduce((a, b) => a + b, 0);
};
const waitFor = (pred, ms = 15000) => new Promise((resolve) => {
  if (st && pred(st)) return resolve(performance.now());
  const t = setTimeout(() => resolve(null), ms);
  onState = (s) => { if (pred(s)) { clearTimeout(t); resolve(performance.now()); } };
});
const go = async (i) => { presenter.send(JSON.stringify({ t: "goto", index: i })); if (!(await waitFor((s) => s.index === i))) fail(`goto ${i}`); };

// 聴衆を接続
const t0 = performance.now();
const aud = [];
for (let i = 0; i < N; i += 100) {
  const part = await Promise.all(Array.from({ length: Math.min(100, N - i) }, (_, k) => {
    const pid = `smoke-${code}-${String(i + k).padStart(5, "0")}`;
    return open(`${WS_BASE}/ws/${code}?role=audience&pid=${pid}`).then((ws) => ({ ws, pid, state: null, rank: null }));
  }));
  aud.push(...part);
}
aud.forEach((a, i) => {
  a.ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.t === "state") a.state = m; };
  a.ws.send(JSON.stringify({ t: "hello", name: `客${i}` }));
});
console.log(`connected ${aud.length} in ${(performance.now() - t0).toFixed(0)} ms`);
if (!(await waitFor((s) => s.audience === N))) fail(`audience count ${st?.audience} != ${N}`);

// 複数回答: 全員が 2つ選ぶ（i%9 と (i+3)%9）
await go(1);
const expected = Array(9).fill(0);
aud.forEach((_, i) => { expected[i % 9]++; expected[(i + 3) % 9]++; });
const tVote = performance.now();
aud.forEach((a, i) => a.ws.send(JSON.stringify({ t: "answer", slide: "interest-before", idxs: [i % 9, (i + 3) % 9] })));
const done = await waitFor((s) => s.answered === N && s.counts?.every((c, i) => c === expected[i]));
if (!done) fail(`votes did not settle: ${st.answered} ${st.counts} expected ${expected}`);
console.log(`ok: ${N}人が2つずつ選択 → 発表者に反映まで ${(done - tVote).toFixed(0)} ms`);

// リアクション連打
for (let r = 0; r < 5; r++) aud.forEach((a) => a.ws.send(JSON.stringify({ t: "react", kind: "heart", n: 20 })));
await sleep(2000);
console.log(`ok: reactions received ${reactionTotal} / sent ${N * 100}`);

// メモ
await go(3);
aud.slice(0, Math.min(N, 200)).forEach((a, i) => a.ws.send(JSON.stringify({ t: "note", slide: "memo-main", text: `メモ${i}` })));
if (!(await waitFor((s) => s.noteTotal === Math.min(N, 200)))) fail(`notes ${st.noteTotal}`);
console.log(`ok: ${st.noteTotal}件のメモ`);

// クイズ（quiz-1 の正解は 1）: 偶数番の人が正解
await go(7);
aud.forEach((a, i) => a.ws.send(JSON.stringify({ t: "answer", slide: "quiz-1", idxs: [i % 2 === 0 ? 1 : 0] })));
if (!(await waitFor((s) => s.answered === N))) fail(`quiz answers ${st.answered}`);
presenter.send(JSON.stringify({ t: "close" }));
if (!(await waitFor((s) => s.phase === "revealed"))) fail("reveal");
const wantRight = Math.ceil(N / 2);
if (st.correct !== 1 || st.counts[1] !== wantRight) fail(`quiz counts ${st.counts}`);
await sleep(500);
const right = aud.filter((a) => a.state?.my.correct === true).length;
if (right !== wantRight) fail(`correct flags ${right} != ${wantRight}`);
console.log(`ok: クイズ 正解${right}人 / ${N}人`);

// 結果発表
await go(16);
if (!st.board?.length || st.board[0].score < st.board.at(-1).score) fail("board");
console.log(`ok: 結果発表 上位=${st.board.slice(0, 3).map((r) => `${r.name}:${r.score}`).join(", ")}`);

[presenter, ...aud.map((a) => a.ws)].forEach((w) => w.close());
console.log("PASS");
process.exit(0);
