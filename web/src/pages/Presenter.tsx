import { useCallback, useEffect, useRef, useState } from "react";
import { DECKS, slideTitle, type Slide } from "../../../shared/decks";
import { REACTIONS, type PresenterState, type ReactionKind, type ServerToPresenter } from "../../../shared/protocol";
import { useSocket } from "../useSocket";
import { useQr } from "../hooks";
import { useBgm } from "../bgm";
import { ChoiceView, ImageView, LeaderboardView, QrView, QuizView, TextView } from "../present/views";

function readSetting(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}
function writeSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 保存できなくても動く */
  }
}

type Floater = { id: number; emoji: string; left: number; drift: number };
const MAX_FLOATERS = 60; // 同時に画面に出すリアクションの上限（低スペック端末・連打対策）

export function Presenter({ code }: { code: string }) {
  const [st, setSt] = useState<PresenterState | null>(null);
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const [showJoin, setShowJoin] = useState(false);
  const floaterId = useRef(0);
  const joinUrl = `${location.origin}/j/${code}`;
  const qr = useQr(joinUrl);

  const spawn = useCallback((counts: Partial<Record<ReactionKind, number>>) => {
    const added: Floater[] = [];
    for (const r of REACTIONS) {
      const n = Math.min(counts[r.id] ?? 0, 12);
      for (let i = 0; i < n; i++) added.push({ id: floaterId.current++, emoji: r.emoji, left: 6 + Math.random() * 88, drift: (Math.random() - 0.5) * 140 });
    }
    if (!added.length) return;
    setFloaters((prev) => [...prev, ...added].slice(-MAX_FLOATERS));
    const ids = new Set(added.map((a) => a.id));
    window.setTimeout(() => setFloaters((prev) => prev.filter((f) => !ids.has(f.id))), 3200);
  }, []);

  const { status, send } = useSocket<ServerToPresenter>(`/ws/${code}?role=presenter`, (msg) => {
    if (msg.t === "state") setSt(msg);
    else spawn(msg.counts);
  });

  const deck = st ? DECKS[st.deckId] : undefined;
  const slide: Slide | undefined = deck?.slides[st?.index ?? 0];
  const go = useCallback((index: number) => send({ t: "goto", index }), [send]);

  // クイズの回答中だけ BGM を流す（問題ごとに頭から）。設定は端末に覚えさせる。
  const bgmHost = useRef<HTMLDivElement>(null);
  const [bgmOn, setBgmOn] = useState(() => readSetting("wil:bgm", "1") === "1");
  const [bgmVolume, setBgmVolume] = useState(() => Number(readSetting("wil:bgmVol", "50")));
  const quizBgm = deck?.quizBgm;
  const onQuiz = slide?.type === "quiz";
  const bgmStatus = useBgm({
    videoId: quizBgm?.youtubeId,
    hostRef: bgmHost,
    preload: !!quizBgm && bgmOn,
    play: !!quizBgm && bgmOn && onQuiz && st?.phase === "open",
    token: `${st?.index}`,
    volume: bgmVolume,
  });

  // キーボード: → / Space / PageDown で次、← / PageUp で前、Q で参加QR、F で全画面
  useEffect(() => {
    if (!st) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        if (st.index < st.count - 1) go(st.index + 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        if (st.index > 0) go(st.index - 1);
      } else if (e.key === "q" || e.key === "Q") setShowJoin((v) => !v);
      else if (e.key === "f" || e.key === "F") {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen?.();
      } else if (e.key === "Escape") setShowJoin(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [st, go]);

  if (!st || !deck || !slide) {
    return (
      <div className="stage">
        <p className="slide-sub">{status === "open" ? "読み込んでいます…" : "接続しています…"}</p>
      </div>
    );
  }

  const interactive = slide.type === "choice" || slide.type === "text" || slide.type === "quiz";
  const withChip = slide.type !== "qr" && slide.type !== "image";

  let view;
  switch (slide.type) {
    case "qr": view = <QrView slide={slide} joinUrl={joinUrl} code={code} />; break;
    case "image": view = <ImageView slide={slide} />; break;
    case "choice": view = <ChoiceView slide={slide} st={st} />; break;
    case "text": view = <TextView slide={slide} st={st} />; break;
    case "quiz": view = <QuizView slide={slide} st={st} />; break;
    case "leaderboard": view = <LeaderboardView slide={slide} st={st} />; break;
  }

  return (
    <div className="stage" data-type={slide.type}>
      {view}

      {withChip && (
        <button className="join-chip" onClick={() => setShowJoin(true)} aria-label="参加用のQRコードを大きく表示する">
          <span className="chip-qr" dangerouslySetInnerHTML={{ __html: qr }} />
          <span className="chip-code"><small>参加コード</small><b className="num">{code}</b></span>
        </button>
      )}

      <div className="reaction-layer" aria-hidden="true">
        {floaters.map((f) => (
          <span key={f.id} className="floater" style={{ left: `${f.left}%`, ["--drift" as string]: `${f.drift}px` }}>{f.emoji}</span>
        ))}
      </div>

      <footer className="controls">
        <a className="btn" href="/">← 一覧へ</a>
        <button className="btn" onClick={() => go(st.index - 1)} disabled={st.index === 0} aria-label="前のスライド">◀</button>
        <select
          className="btn jump"
          value={st.index}
          onChange={(e) => go(Number(e.target.value))}
          aria-label="スライドを選ぶ"
        >
          {deck.slides.map((s, i) => (
            <option key={s.id} value={i}>{i + 1}. {slideTitle(s).slice(0, 28)}</option>
          ))}
        </select>
        <button className="btn" onClick={() => go(st.index + 1)} disabled={st.index >= st.count - 1} aria-label="次のスライド">▶</button>

        {slide.type === "quiz" && st.phase === "open" && <button className="btn strong" onClick={() => send({ t: "close" })}>締め切って正解を表示</button>}
        {(slide.type === "choice" || slide.type === "text") && st.phase === "open" && <button className="btn" onClick={() => send({ t: "close" })}>受付を締め切る</button>}
        {(slide.type === "choice" || slide.type === "text") && st.phase === "closed" && <button className="btn strong" onClick={() => send({ t: "open" })}>受付を再開</button>}
        {interactive && (
          <button
            className="btn"
            onClick={() => {
              if (window.confirm(slide.type === "quiz" ? "このクイズの回答と得点を消して、やり直します。よろしいですか？" : "このスライドの回答をすべて消します。よろしいですか？")) send({ t: "reset" });
            }}
          >
            {slide.type === "quiz" ? "やり直す" : "回答をリセット"}
          </button>
        )}
        {quizBgm && (
          <span className="bgm-ctl">
            <button
              className="btn"
              aria-pressed={bgmOn}
              onClick={() => {
                setBgmOn(!bgmOn);
                writeSetting("wil:bgm", bgmOn ? "0" : "1");
              }}
            >
              ♪ BGM {bgmOn ? "ON" : "OFF"}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={bgmVolume}
              aria-label="BGMの音量"
              onChange={(e) => {
                setBgmVolume(Number(e.target.value));
                writeSetting("wil:bgmVol", e.target.value);
              }}
            />
          </span>
        )}
        <button className="btn" onClick={() => setShowJoin(true)}>参加QR（Q）</button>
        <span className={`conn ${status}`}>{status === "open" ? "" : status === "connecting" ? "接続しています…" : "再接続中…"}</span>
      </footer>

      {quizBgm && (
        <div className={`bgm ${onQuiz && bgmOn ? "" : "bgm-off"}`}>
          <div className="bgm-player" ref={bgmHost} />
          <p className="bgm-note">
            ♪ {quizBgm.title}
            {bgmStatus === "error" && <b>　この動画は埋め込み再生できません</b>}
            {bgmStatus === "loading" && "　読み込み中…"}
          </p>
        </div>
      )}

      <div className="badge num" title="回答した人 / 参加している人">
        <span aria-hidden="true">👥</span> {interactive ? `${st.answered}/${st.audience}` : st.audience}
        {interactive && st.phase === "closed" && <em>締め切り</em>}
      </div>

      {showJoin && (
        <div className="join-overlay" role="dialog" aria-label="参加方法" onClick={() => setShowJoin(false)}>
          <div className="join-card" onClick={(e) => e.stopPropagation()}>
            <div className="qr-big" dangerouslySetInnerHTML={{ __html: qr }} />
            <p className="join-code">参加コード <b className="num">{code}</b></p>
            <p className="join-url">{joinUrl}</p>
            <button className="btn" onClick={() => setShowJoin(false)}>閉じる（Esc）</button>
          </div>
        </div>
      )}
    </div>
  );
}
