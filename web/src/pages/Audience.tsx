import { useEffect, useRef, useState } from "react";
import { DECKS, slideTitle, type Slide } from "../../../shared/decks";
import {
  MAX_NAME_LENGTH,
  MAX_NOTES_PER_PERSON,
  MAX_NOTE_LENGTH,
  REACTIONS,
  type AudienceState,
  type ReactionKind,
  type ServerToAudience,
} from "../../../shared/protocol";
import { useCountdown } from "../hooks";
import { useSocket } from "../useSocket";

const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* 保存できない端末でも動く */
    }
  },
};

/** 端末ごとの参加者ID。再接続・再読み込みしても同じ参加者として復帰できる。 */
function getPid(): string {
  let pid = store.get("wil:pid");
  if (!pid) {
    pid = crypto.randomUUID();
    store.set("wil:pid", pid);
  }
  return pid;
}

type Send = (msg: unknown) => boolean;

export function Audience({ code }: { code: string }) {
  const [pid] = useState(getPid);
  const [st, setSt] = useState<AudienceState | null>(null);
  const [joined, setJoined] = useState(() => store.get("wil:joined") === "1");
  const [name, setName] = useState(() => store.get("wil:name") ?? "");
  const [popped, setPopped] = useState<string | null>(null);
  const pending = useRef<Partial<Record<ReactionKind, number>>>({});
  const helloSent = useRef(false);

  const { status, send } = useSocket<ServerToAudience>(`/ws/${code}?role=audience&pid=${pid}`, (msg) => setSt(msg));

  // 接続のたびに、ニックネームをサーバへ伝える（サーバが覚えていない場合のみ）
  useEffect(() => {
    if (status !== "open") helloSent.current = false;
    else if (joined && st && !st.name && !helloSent.current) {
      helloSent.current = send({ t: "hello", name });
    }
  }, [status, joined, st, name, send]);

  // リアクションは0.5秒ごとにまとめて送る（サーバ負荷と無料枠の節約）
  useEffect(() => {
    const timer = window.setInterval(() => {
      for (const [kind, n] of Object.entries(pending.current)) if (n) send({ t: "react", kind, n });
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

  if (status === "closed" && !st) {
    return (
      <main className="notice">
        <h1>つながっていません</h1>
        <p>参加コード {code} のライブに接続できません。コードが正しいか、会場の画面で確認してください。</p>
        <a className="btn" href="/">戻る</a>
      </main>
    );
  }

  if (!joined) {
    return (
      <main className="notice">
        <p className="eyebrow">参加コード {code}</p>
        <h1>ようこそ</h1>
        <p>結果発表などに表示される名前を決めてください。空欄でも参加できます。</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            store.set("wil:name", name);
            store.set("wil:joined", "1");
            setJoined(true);
          }}
        >
          <label htmlFor="nick">ニックネーム</label>
          <input id="nick" maxLength={MAX_NAME_LENGTH} autoComplete="nickname" placeholder="例: かしわ" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" type="submit">{name.trim() ? "参加する" : "名前なしで参加する"}</button>
        </form>
      </main>
    );
  }

  const deck = st ? DECKS[st.deckId] : undefined;
  const slide = deck?.slides[st?.index ?? 0];

  return (
    <div className="aud">
      <header className="aud-head">
        <p className="eyebrow">{deck?.title ?? "接続中…"}　参加コード {code}</p>
        {st?.name && <p className="who-am-i">👤 {st.name}</p>}
      </header>

      {st && slide && <SlideInput key={slide.id} slide={slide} st={st} send={send} />}

      <nav className="reactions" aria-label="リアクション">
        {REACTIONS.map((r) => (
          <button key={r.id} className={`react ${popped === r.id ? "pop" : ""}`} aria-label={r.label} onClick={() => react(r.id)}>
            {r.emoji}
          </button>
        ))}
      </nav>
    </div>
  );
}

export function SlideInput({ slide, st, send }: { slide: Slide; st: AudienceState; send: Send }) {
  switch (slide.type) {
    case "choice": return <ChoiceInput slide={slide} st={st} send={send} />;
    case "text": return <TextInput slide={slide} st={st} send={send} />;
    case "quiz": return <QuizInput slide={slide} st={st} send={send} />;
    case "leaderboard": return <RankCard st={st} />;
    default: return <Watch slide={slide} />;
  }
}

/** 発表者の画面を見てもらうスライド */
function Watch({ slide }: { slide: Slide }) {
  return (
    <section className="aud-card center">
      <div className="pulse" aria-hidden="true" />
      <h1>前の画面をご覧ください</h1>
      <p className="muted">{slide.type === "qr" ? "参加できました。始まるまでお待ちください。" : slideTitle(slide)}</p>
    </section>
  );
}

/** 投票。複数回答のときは、選ぶたびに全選択をまとめて送る。 */
function ChoiceInput({ slide, st, send }: { slide: Extract<Slide, { type: "choice" }>; st: AudienceState; send: Send }) {
  const server = st.my.idxs.join(",");
  const [sel, setSel] = useState<number[]>(st.my.idxs);
  useEffect(() => setSel(server ? server.split(",").map(Number) : []), [server]);
  const open = st.phase === "open";

  function toggle(i: number) {
    if (!open) return;
    const next = slide.multi ? (sel.includes(i) ? sel.filter((n) => n !== i) : [...sel, i]) : sel.includes(i) ? [] : [i];
    setSel(next);
    navigator.vibrate?.(10);
    send({ t: "answer", slide: slide.id, idxs: next });
  }

  return (
    <section className="aud-card">
      <h1>{slide.question}</h1>
      <p className="muted">
        {!open ? "受付は終了しました。" : slide.multi ? `当てはまるものをすべて選べます。${sel.length ? `（${sel.length}件を選択中）` : ""}` : "ひとつ選んでください。"}
      </p>
      <ul className="choices">
        {slide.options.map((o, i) => (
          <li key={o.label}>
            <button className={`choice ${sel.includes(i) ? "selected" : ""} ${slide.multi ? "multi" : ""}`} disabled={!open} aria-pressed={sel.includes(i)} onClick={() => toggle(i)}>
              <span className="mark" aria-hidden="true">{sel.includes(i) ? "✓" : ""}</span>
              {o.image && <img src={o.image} alt="" loading="lazy" />}
              <span className="label">{o.label}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="status" aria-live="polite">{sel.length ? "回答を受け付けました。変更は締め切りまでできます。" : ""}</p>
    </section>
  );
}

/** メモ。何度でも送れる（1人20件まで）。 */
function TextInput({ slide, st, send }: { slide: Extract<Slide, { type: "text" }>; st: AudienceState; send: Send }) {
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  const open = st.phase === "open";
  const full = st.my.notes >= MAX_NOTES_PER_PERSON;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t || !open || full) return;
    if (send({ t: "note", slide: slide.id, text: t })) {
      setText("");
      setMsg("送りました。続けて書けます。");
      navigator.vibrate?.(12);
    } else setMsg("送れませんでした。通信状態を確認してください。");
  }

  return (
    <section className="aud-card">
      <h1>{slide.question}</h1>
      <form onSubmit={submit}>
        <label htmlFor="note" className="sr-only">メモ</label>
        <textarea
          id="note"
          rows={5}
          maxLength={MAX_NOTE_LENGTH}
          placeholder={open ? "気づいたことを書いてください" : "受付は終了しました"}
          disabled={!open || full}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="note-foot">
          <span className="muted num">{text.length}/{MAX_NOTE_LENGTH}　送信済み {st.my.notes}件</span>
          <button className="btn primary" disabled={!open || full || !text.trim()}>送信</button>
        </div>
      </form>
      <p className="status" aria-live="polite">{full ? `送れる数（${MAX_NOTES_PER_PERSON}件）に達しました。` : msg}</p>
    </section>
  );
}

const LETTERS = ["A", "B", "C", "D", "E", "F"];

/** クイズ。1回だけ答えられる。公開後に正誤・得点・順位が出る。 */
function QuizInput({ slide, st, send }: { slide: Extract<Slide, { type: "quiz" }>; st: AudienceState; send: Send }) {
  const remaining = useCountdown(st.remainingMs);
  const answered = st.my.idxs.length > 0;
  const mine = st.my.idxs[0];
  const open = st.phase === "open" && (remaining == null || remaining > 0);
  const revealed = st.phase === "revealed";
  const [local, setLocal] = useState<number | null>(null);
  const picked = mine ?? local;

  if (revealed) {
    const ok = st.my.correct === true;
    return (
      <section className="aud-card center">
        <div className={`result ${ok ? "ok" : "ng"}`}>{ok ? "⭕" : answered ? "❌" : "⏰"}</div>
        <h1>{ok ? "正解！" : answered ? "残念…" : "時間切れ"}</h1>
        {ok && <p className="points num">+{st.my.points}点</p>}
        <p className="muted num">合計 {st.my.score}点{st.my.rank ? `　現在 ${st.my.rank}位（${st.my.ranked}人中）` : ""}</p>
        <p className="muted">{slide.question}</p>
      </section>
    );
  }

  return (
    <section className="aud-card">
      <h1>{slide.question}</h1>
      <div className="q-time" aria-hidden="true">
        <i style={{ width: `${remaining == null ? 0 : (remaining / (slide.seconds * 1000)) * 100}%` }} />
      </div>
      <ul className="choices quiz">
        {slide.options.map((label, i) => (
          <li key={label}>
            <button
              className={`choice ${picked === i ? "selected" : ""}`}
              disabled={!open || answered}
              onClick={() => {
                setLocal(i);
                navigator.vibrate?.(15);
                send({ t: "answer", slide: slide.id, idxs: [i] });
              }}
            >
              <span className="mark letter" aria-hidden="true">{LETTERS[i]}</span>
              <span className="label">{label}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="status" aria-live="polite">
        {answered ? "回答しました。結果をお待ちください。" : open ? `残り ${Math.ceil((remaining ?? 0) / 1000)} 秒` : "時間切れです。"}
      </p>
    </section>
  );
}

function RankCard({ st }: { st: AudienceState }) {
  return (
    <section className="aud-card center">
      <h1>結果発表</h1>
      {st.my.rank ? (
        <>
          <p className="big-rank num">{st.my.rank}<small>位</small></p>
          <p className="muted num">{st.my.score}点（{st.my.ranked}人中）</p>
        </>
      ) : (
        <p className="muted">クイズで得点すると、順位が表示されます。前の画面をご覧ください。</p>
      )}
    </section>
  );
}
