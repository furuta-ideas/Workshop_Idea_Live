import { useEffect, useRef, useState } from "react";
import { REACTIONS, type AudienceState, type ReactionKind, type ServerToAudience } from "../../../shared/protocol";
import { useSocket } from "../useSocket";

/** 端末ごとの参加者ID。再接続・再読み込みしても同じ参加者として復帰できる。 */
function getPid(): string {
  try {
    let pid = localStorage.getItem("wil:pid");
    if (!pid) {
      pid = crypto.randomUUID();
      localStorage.setItem("wil:pid", pid);
    }
    return pid;
  } catch {
    return crypto.randomUUID();
  }
}

export function Audience({ code }: { code: string }) {
  const [pid] = useState(getPid);
  const [state, setState] = useState<AudienceState | null>(null);
  const [popped, setPopped] = useState<string | null>(null);
  const pending = useRef<Partial<Record<ReactionKind, number>>>({});

  const { status, send } = useSocket<ServerToAudience>(`/ws/${code}?role=audience&pid=${pid}`, (msg) => {
    if (msg.t === "state") setState(msg);
    else if (msg.t === "ack") setState((s) => (s ? { ...s, myVote: msg.myVote } : s));
    else if (msg.t === "slide") setState((s) => (s ? { ...s, open: msg.open, myVote: msg.myVote } : s));
  });

  // リアクションは0.5秒ごとにまとめて送る（サーバ負荷と無料枠の節約）
  useEffect(() => {
    const timer = window.setInterval(() => {
      for (const [kind, n] of Object.entries(pending.current)) {
        if (n) send({ t: "react", kind, n });
      }
      pending.current = {};
    }, 500);
    return () => window.clearInterval(timer);
  }, [send]);

  function react(kind: ReactionKind) {
    pending.current[kind] = (pending.current[kind] ?? 0) + 1;
    setPopped(kind);
    navigator.vibrate?.(8);
    window.setTimeout(() => setPopped((p) => (p === kind ? null : p)), 180);
  }

  if (status === "closed" && !state) {
    return (
      <main className="home">
        <h1>つながっています…</h1>
        <p className="lead">参加コード {code} のセッションに接続できません。コードを確認してください。</p>
        <a className="btn" href="/">戻る</a>
      </main>
    );
  }

  return (
    <div className="aud">
      <header>
        <p className="eyebrow">参加コード {code}</p>
        <h1>{state?.question ?? "接続中…"}</h1>
        {state && !state.open && <p className="closed-note">投票は締め切られました</p>}
      </header>

      <ul className="choices">
        {state?.options.map((label, i) => (
          <li key={label}>
            <button
              className={`choice ${state.myVote === i ? "selected" : ""}`}
              disabled={!state.open}
              aria-pressed={state.myVote === i}
              onClick={() => {
                navigator.vibrate?.(12);
                send({ t: "vote", idx: i });
              }}
            >
              <span className="mark" aria-hidden="true">{state.myVote === i ? "✓" : ""}</span>
              {label}
            </button>
          </li>
        ))}
      </ul>

      <p className="status" aria-live="polite">
        {state?.myVote != null
          ? state.open
            ? "回答しました。締め切りまで変更できます。"
            : "回答しました。"
          : state?.open
            ? "ひとつ選んでください。"
            : ""}
      </p>

      <nav className="reactions" aria-label="リアクション">
        {REACTIONS.map((r) => (
          <button
            key={r.id}
            className={`react ${popped === r.id ? "pop" : ""}`}
            aria-label={r.label}
            onClick={() => react(r.id)}
          >
            {r.emoji}
          </button>
        ))}
      </nav>
    </div>
  );
}
