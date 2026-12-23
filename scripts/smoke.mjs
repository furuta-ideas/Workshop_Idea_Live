// スモーク/負荷テスト: node scripts/smoke.mjs [BASE_URL] [聴衆数]
// 例: node scripts/smoke.mjs http://localhost:8787 1000
// セッションを作成 → 発表者1 + 聴衆N が接続 → 全員が投票 → リアクション連打 → 集計と遅延を検証する。

const BASE = process.argv[2] ?? "http://localhost:8787";
const N = Number(process.argv[3] ?? 50);
const WS_BASE = BASE.replace(/^http/, "ws");
const OPTIONS = 9;
// 発表者の操作は管理者ログインが必要。ブラウザの Cookie（wil_session=...）を WIL_COOKIE に渡す。
const COOKIE = process.env.WIL_COOKIE ?? "";
if (!COOKIE) {
  console.error("WIL_COOKIE が未設定です。ログイン後の Cookie（wil_session=…）を環境変数に渡してください。");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => arr.slice().sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * p))];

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
if (!res.ok) throw new Error(`create session failed: ${res.status}`);
const { code } = await res.json();
console.log(`session ${code} / audience ${N}`);

// 発表者
let latest = null;
let reactionTotal = 0;
let onState = () => {};
const presenter = await open(`${WS_BASE}/ws/${code}?role=presenter`, { cookie: COOKIE });
presenter.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.t === "state") {
    latest = m;
    onState(m);
  } else if (m.t === "reactions") {
    reactionTotal += Object.values(m.counts).reduce((a, b) => a + b, 0);
  }
};

// 不正なキーでは発表者になれない
await open(`${WS_BASE}/ws/${code}?role=presenter`).then(
  () => { console.error("FAIL: presenter without login was accepted"); process.exit(1); },
  () => console.log("ok: presenter without login rejected"),
);

// 聴衆を接続
const t0 = performance.now();
const aud = [];
const BATCH = 100;
for (let i = 0; i < N; i += BATCH) {
  const part = await Promise.all(
    Array.from({ length: Math.min(BATCH, N - i) }, (_, k) => {
      const pid = `smoke-${code}-${String(i + k).padStart(5, "0")}`;
      return open(`${WS_BASE}/ws/${code}?role=audience&pid=${pid}`).then((ws) => ({ ws, pid }));
    }),
  );
  aud.push(...part);
}
console.log(`connected ${aud.length} in ${(performance.now() - t0).toFixed(0)} ms`);
await sleep(500);
console.log(`presenter sees audience=${latest.audience}`);
if (latest.audience !== N) { console.error("FAIL: audience count mismatch"); process.exit(1); }

// 全員が投票（偏らせる: 選択肢 i%OPTIONS）→ 最後の反映までの遅延を測る
const expected = Array.from({ length: OPTIONS }, (_, i) => Math.floor(N / OPTIONS) + (i < N % OPTIONS ? 1 : 0));
const settled = new Promise((resolve) => {
  onState = (s) => {
    if (s.total === N && s.counts.every((c, i) => c === expected[i])) resolve(performance.now());
  };
});
const tVote = performance.now();
aud.forEach(({ ws }, i) => ws.send(JSON.stringify({ t: "vote", idx: i % OPTIONS })));
const done = await Promise.race([settled, sleep(15000).then(() => null)]);
if (!done) { console.error("FAIL: counts did not settle", latest.counts, "expected", expected); process.exit(1); }
console.log(`votes settled in ${(done - tVote).toFixed(0)} ms (all ${N} votes -> presenter)`);

// 票の変更（最初の10人が選択肢0へ）
aud.slice(0, 10).forEach(({ ws }) => ws.send(JSON.stringify({ t: "vote", idx: 0 })));
await sleep(600);
console.log(`after change total=${latest.total} (must stay ${N})`);
if (latest.total !== N) { console.error("FAIL: total changed after re-vote"); process.exit(1); }

// リアクション連打: 全員が20個×5回
const tR = performance.now();
for (let r = 0; r < 5; r++) aud.forEach(({ ws }) => ws.send(JSON.stringify({ t: "react", kind: "heart", n: 20 })));
await sleep(1500);
console.log(`reactions received by presenter: ${reactionTotal} (sent ${N * 100}) in ${(performance.now() - tR).toFixed(0)} ms window`);

// リセットと再接続（pid 復帰）
presenter.send(JSON.stringify({ t: "reset" }));
await sleep(600);
if (latest.total !== 0) { console.error("FAIL: reset did not clear"); process.exit(1); }
console.log("ok: reset cleared votes");

aud[0].ws.close();
await sleep(300);
const again = await open(`${WS_BASE}/ws/${code}?role=audience&pid=${aud[0].pid}`);
let myVote = "none";
again.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.t === "state") myVote = m.myVote; };
await sleep(300);
console.log(`reconnect state ok (myVote after reset = ${myVote})`);

[presenter, again, ...aud.map((a) => a.ws)].forEach((w) => w.close());
console.log("PASS");
process.exit(0);
