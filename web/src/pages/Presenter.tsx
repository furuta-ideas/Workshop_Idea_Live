import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { REACTIONS, type PresenterState, type ReactionKind, type ServerToPresenter } from "../../../shared/protocol";
import { useSocket } from "../useSocket";

type Floater = { id: number; emoji: string; left: number; drift: number };
const MAX_FLOATERS = 60; // 同時に画面に出すリアクションの上限（低スペック端末・連打対策）

export function Presenter({ code }: { code: string }) {
  const [state, setState] = useState<PresenterState | null>(null);
  const [qr, setQr] = useState("");
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const floaterId = useRef(0);
  const joinUrl = `${location.origin}/j/${code}`;

  useEffect(() => {
    QRCode.toString(joinUrl, { type: "svg", margin: 0, color: { dark: "#2b2a28", light: "#ffffff" } }).then(setQr);
  }, [joinUrl]);

  const { status, send } = useSocket<ServerToPresenter>(
    `/ws/${code}?role=presenter`, // 管理者ログインの Cookie で認可される
    (msg) => {
      if (msg.t === "state") setState(msg);
      else if (msg.t === "reactions") spawn(msg.counts);
    },
  );

  function spawn(counts: Partial<Record<ReactionKind, number>>) {
    const added: Floater[] = [];
    for (const r of REACTIONS) {
      const n = Math.min(counts[r.id] ?? 0, 12);
      for (let i = 0; i < n; i++) {
        added.push({ id: floaterId.current++, emoji: r.emoji, left: 8 + Math.random() * 84, drift: (Math.random() - 0.5) * 120 });
      }
    }
    if (added.length === 0) return;
    setFloaters((prev) => [...prev, ...added].slice(-MAX_FLOATERS));
    const ids = new Set(added.map((a) => a.id));
    window.setTimeout(() => setFloaters((prev) => prev.filter((f) => !ids.has(f.id))), 3200);
  }

  const max = Math.max(1, ...(state?.counts ?? [0]));

  return (
    <div className="stage">
      <header className="stage-head">
        <h1>{state?.question ?? "接続中…"}</h1>
        <aside className="join" aria-label="参加方法">
          <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />
          <div className="join-text">
            <span>スマホで読み取る</span>
            <strong className="num">{code}</strong>
          </div>
        </aside>
      </header>

      <section className="bars" aria-label="投票結果">
        {state?.options.map((label, i) => {
          const n = state.counts[i] ?? 0;
          return (
            <div className="bar-col" key={label}>
              <div className="bar-count num" key={n}>{n}</div>
              <div className="bar-track">
                <div className={`bar-fill c${i % 3}`} style={{ height: `${(n / max) * 100}%` }} />
              </div>
              <div className="bar-label">{label}</div>
            </div>
          );
        })}
      </section>

      <div className="reaction-layer" aria-hidden="true">
        {floaters.map((f) => (
          <span key={f.id} className="floater" style={{ left: `${f.left}%`, ["--drift" as string]: `${f.drift}px` }}>
            {f.emoji}
          </span>
        ))}
      </div>

      <footer className="controls">
        <a className="btn" href="/">← 一覧へ</a>
        <button className="btn" onClick={() => send({ t: "setOpen", open: !state?.open })}>
          {state?.open ? "投票を締め切る" : "投票を再開する"}
        </button>
        <button
          className="btn"
          onClick={() => {
            if (window.confirm("回答をすべて消します。よろしいですか？")) send({ t: "reset" });
          }}
        >
          回答をリセット
        </button>
        <span className={`conn ${status}`}>{status === "open" ? "接続中" : status === "connecting" ? "接続しています…" : "再接続中…"}</span>
      </footer>

      <div className="badge num" title="回答数 / 参加者数">
        <span aria-hidden="true">👥</span> {state?.total ?? 0}/{state?.audience ?? 0}
        {state && !state.open && <em>締め切り</em>}
      </div>
    </div>
  );
}
