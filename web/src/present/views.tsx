import { useRef } from "react";
import type { Slide } from "../../../shared/decks";
import type { PresenterState } from "../../../shared/protocol";
import { useCountdown, useQr, useSize } from "../hooks";

type Of<T extends Slide["type"]> = Extract<Slide, { type: T }>;
type Props<T extends Slide["type"]> = { slide: Of<T>; st: PresenterState };

/** 参加QR（PDF p.1） */
export function QrView({ slide, joinUrl, code }: { slide: Of<"qr">; joinUrl: string; code: string }) {
  const svg = useQr(joinUrl);
  return (
    <section className="v-qr">
      <h1 className="slide-title">{slide.title}</h1>
      <div className="qr-big" dangerouslySetInnerHTML={{ __html: svg }} role="img" aria-label="参加用QRコード" />
      <p className="join-code">
        または <b>{new URL(joinUrl).host}</b> を開いて、参加コード <b className="num">{code}</b> を入力
      </p>
    </section>
  );
}

/** 写真だけのスライド（アンケートQR・クイズのタイトル・終了） */
export function ImageView({ slide }: { slide: Of<"image"> }) {
  return (
    <section className="v-image" style={{ background: slide.bg }}>
      <img src={slide.src} alt={slide.label} />
    </section>
  );
}

/** 投票（PDF p.2 / p.5）。写真の下に棒が伸び、上に件数が出る。 */
export function ChoiceView({ slide, st }: Props<"choice">) {
  const area = useRef<HTMLDivElement>(null);
  const { w, h } = useSize(area);
  const n = slide.options.length;
  const counts = st.counts ?? slide.options.map(() => 0);
  const max = Math.max(1, ...counts);
  const gap = 16;
  const colW = w > 0 ? (w - gap * (n - 1)) / n : 0;
  const hasImages = slide.options.some((o) => o.image);
  const barMax = Math.max(24, h - (hasImages ? colW : 0) - 64);
  const style = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))`, gap } as const;
  return (
    <section className="v-choice">
      <h1 className="slide-title">{slide.question}</h1>
      {slide.multi && <p className="slide-sub">複数選べます</p>}
      <div className="cols-area" ref={area} style={style}>
        {slide.options.map((o, i) => {
          const c = counts[i] ?? 0;
          return (
            <div className="stack" key={o.label}>
              <div className="count num" key={c}>{c}</div>
              {o.image && <img className="opt-img" src={o.image} alt="" />}
              <div className={`bar c${i % 3}`} style={{ height: 6 + (barMax - 6) * (c / max) }} />
            </div>
          );
        })}
      </div>
      <div className="cols-labels" style={style}>
        {slide.options.map((o) => (
          <div key={o.label}>{o.label}</div>
        ))}
      </div>
    </section>
  );
}

const NOTE_COLORS = 5;

/** メモ（PDF p.3 / p.4）。届いた順に付箋が増える。 */
export function TextView({ slide, st }: Props<"text">) {
  const notes = st.notes ?? [];
  return (
    <section className="v-text">
      <h1 className="slide-title">{slide.question}</h1>
      <p className="slide-sub num">{st.noteTotal ?? 0}件のメモ</p>
      {notes.length === 0 ? (
        <p className="empty-note">参加者のスマホから送られたメモが、ここに表示されます。</p>
      ) : (
        <div className="notes">
          {notes.map((n) => (
            <article key={n.id} className={`note n${n.color % NOTE_COLORS}`}>
              <p>{n.text}</p>
              <small>{n.name}</small>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

/** クイズ（PDF p.8〜16）。締め切ると正解に ✓、他に × が付く。 */
export function QuizView({ slide, st }: Props<"quiz">) {
  const revealed = st.phase === "revealed";
  const remaining = useCountdown(st.remainingMs);
  const counts = st.counts ?? slide.options.map(() => 0);
  const max = Math.max(1, ...counts);
  const secs = remaining == null ? 0 : Math.ceil(remaining / 1000);
  return (
    <section className={`v-quiz ${slide.image ? "with-image" : ""}`}>
      <header className="quiz-head">
        <h1 className="slide-title">{slide.question}</h1>
        {!revealed && (
          <div className="timer" style={{ ["--p" as string]: remaining == null ? 0 : remaining / (slide.seconds * 1000) }} role="timer" aria-label={`残り${secs}秒`}>
            <span className="num">{secs}</span>
          </div>
        )}
      </header>
      <div className="quiz-body">
        {slide.image && <img className="quiz-image" src={slide.image} alt="" />}
        <div className="q-opts" style={{ gridTemplateColumns: `repeat(${slide.options.length}, minmax(0, 1fr))` }}>
          {slide.options.map((label, i) => {
            const isCorrect = revealed && st.correct === i;
            const isWrong = revealed && st.correct !== i;
            const c = counts[i] ?? 0;
            return (
              <div key={label} className={`q-opt ${isCorrect ? "correct" : ""} ${isWrong ? "wrong" : ""}`}>
                <div className="q-count">
                  <span className="num" key={c}>{c}</span>
                  {revealed && <i className="q-mark" aria-label={isCorrect ? "正解" : "不正解"}>{isCorrect ? "✓" : "×"}</i>}
                </div>
                <div className="q-bar-area">
                  <i className={`q-bar c${i % 3}`} style={{ height: `${(c / max) * 100}%` }} />
                </div>
                <div className="q-label">{label}</div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

const MEDALS = ["🥇", "🥈", "🥉"];

/** 結果発表（PDF p.17）。下の順位から順に現れて、最後に1位が出る。 */
export function LeaderboardView({ slide, st }: Props<"leaderboard">) {
  const rows = st.board ?? [];
  const top = Math.max(1, rows[0]?.score ?? 1);
  return (
    <section className="v-board">
      <h1 className="slide-title">{slide.title}</h1>
      {rows.length === 0 ? (
        <div className="no-results">
          <strong>まだ結果がありません</strong>
          <p>クイズで得点した参加者の上位が、ここに表示されます。</p>
        </div>
      ) : (
        <ol className="board">
          {rows.map((r, i) => (
            <li key={`${r.name}-${i}`} className={`rank r${i + 1}`} style={{ animationDelay: `${(rows.length - 1 - i) * 0.45}s` }}>
              <span className="medal">{MEDALS[i] ?? i + 1}</span>
              <span className="who">{r.name}</span>
              <span className="meter"><i style={{ width: `${(r.score / top) * 100}%` }} /></span>
              <b className="pts num">{r.score}</b>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
