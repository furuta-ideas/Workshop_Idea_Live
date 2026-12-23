import { DurableObject } from "cloudflare:workers";
import { DECKS, DEFAULT_DECK_ID, type Deck, type Slide } from "../shared/decks";
import {
  MAX_NAME_LENGTH,
  MAX_NOTES_PER_PERSON,
  MAX_NOTE_LENGTH,
  REACTION_IDS,
  type AudienceMsg,
  type AudienceState,
  type NoteView,
  type Phase,
  type PresenterMsg,
  type PresenterState,
  type ReactionKind,
} from "../shared/protocol";
import { QUIZ_ANSWERS } from "./answers";
import type { Env } from "./index";

type Attachment = { role: "presenter" | "audience"; pid: string };
type Cur = { index: number; phase: Phase; openedAt: number; deadline: number | null };
type Note = { id: string; pid: string; name: string; text: string; color: number };
type QuizAnswer = { idx: number; ms: number };

const FLUSH_MS = 150; // 発表画面への配信をまとめる間隔
const MAX_REACT_PER_MSG = 20; // 1メッセージあたりのリアクション上限（連打対策）
const QUIZ_BASE_POINTS = 1000; // 正解の基本点。早いほど最大半分まで減点
const GRACE_MS = 700; // 通信遅延を見込んだ締め切りの猶予
const MAX_NOTES_SHOWN = 60;
const MAX_NOTES_TOTAL = 3000;

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * 1回の講演 = 1インスタンス。全員の WebSocket をここで受ける。
 * Hibernation API を使うので、メッセージが無い間はメモリから退避される。
 * 退避に備えて、すべての回答を Durable Storage に保存し、起動時に復元する。
 */
export class SessionRoom extends DurableObject<Env> {
  private created = false;
  private deckId = DEFAULT_DECK_ID;
  private cur: Cur = { index: 0, phase: "open", openedAt: Date.now(), deadline: null };
  private names = new Map<string, string>();
  private scores = new Map<string, number>();
  private rankCache: Map<string, number> | null = null;
  private pendingReactions: Partial<Record<ReactionKind, number>> = {};

  // 現在のスライドの回答（スライドを移るたびに読み込み直す）
  private choices = new Map<string, number[]>();
  private counts: number[] = [];
  private quiz = new Map<string, QuizAnswer>();
  private points = new Map<string, number>();
  private notes: Note[] = []; // 古い順
  private noteCounts = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const s = ctx.storage;
      this.created = (await s.get<boolean>("created")) ?? false;
      this.deckId = (await s.get<string>("deckId")) ?? DEFAULT_DECK_ID;
      this.cur = (await s.get<Cur>("cur")) ?? this.cur;
      for (const [k, v] of await s.list<string>({ prefix: "n:" })) this.names.set(k.slice(2), v);
      for (const [k, v] of await s.list<number>({ prefix: "s:" })) this.scores.set(k.slice(2), v);
      await this.loadSlide();
    });
  }

  // ---- 初期化 ----
  /** セッションを初期化する。既に使われているコードなら false。 */
  async create(deckId: string): Promise<boolean> {
    if (this.created) return false;
    this.created = true;
    this.deckId = DECKS[deckId] ? deckId : DEFAULT_DECK_ID;
    await this.ctx.storage.put({ created: true, deckId: this.deckId });
    await this.enter(0);
    return true;
  }

  private get deck(): Deck {
    return DECKS[this.deckId] ?? DECKS[DEFAULT_DECK_ID]!;
  }
  private get slide(): Slide {
    return this.deck.slides[Math.min(this.cur.index, this.deck.slides.length - 1)]!;
  }

  // ---- 接続 ----
  async fetch(request: Request): Promise<Response> {
    if (!this.created) return new Response("no such session", { status: 404 });
    const url = new URL(request.url);
    // 発表者かどうかは、管理者ログインを確認した Worker だけが付けるヘッダで決まる。
    const role = request.headers.get("x-wil-presenter") === "1" ? "presenter" : "audience";
    const rawPid = url.searchParams.get("pid") ?? "";
    const pid = /^[A-Za-z0-9_-]{8,64}$/.test(rawPid) ? rawPid : crypto.randomUUID();

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, pid } satisfies Attachment);
    server.send(JSON.stringify(role === "presenter" ? this.presenterState() : this.audienceState(pid)));
    await this.scheduleFlush(); // 参加者数の変化を発表画面へ
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string" || raw.length > 1024) return;
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return;
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (att.role === "audience") await this.onAudience(ws, att, msg as AudienceMsg);
    else await this.onPresenter(msg as PresenterMsg);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code, "bye");
    } catch {
      /* already closed */
    }
    await this.scheduleFlush();
  }

  async webSocketError(): Promise<void> {
    await this.scheduleFlush();
  }

  // ---- 参加者の操作 ----
  private async onAudience(ws: WebSocket, att: Attachment, msg: AudienceMsg): Promise<void> {
    const slide = this.slide;
    switch (msg.t) {
      case "hello": {
        const name = typeof msg.name === "string" ? msg.name.trim().slice(0, MAX_NAME_LENGTH) : "";
        const finalName = name || `ゲスト${String(hash(att.pid) % 1000).padStart(3, "0")}`;
        this.names.set(att.pid, finalName);
        await this.ctx.storage.put(`n:${att.pid}`, finalName);
        this.rankCache = null;
        this.sendAudience(ws, att.pid);
        return;
      }
      case "answer": {
        if (msg.slide !== slide.id || this.cur.phase !== "open" || !Array.isArray(msg.idxs)) return;
        if (slide.type === "choice") return void (await this.answerChoice(ws, att.pid, slide, msg.idxs));
        if (slide.type === "quiz") return void (await this.answerQuiz(ws, att.pid, slide, msg.idxs));
        return;
      }
      case "note": {
        if (slide.type !== "text" || msg.slide !== slide.id || this.cur.phase !== "open") return;
        const text = typeof msg.text === "string" ? msg.text.trim().slice(0, MAX_NOTE_LENGTH) : "";
        const mine = this.noteCounts.get(att.pid) ?? 0;
        if (!text || mine >= MAX_NOTES_PER_PERSON || this.notes.length >= MAX_NOTES_TOTAL) return;
        const id = `${String(Date.now()).padStart(13, "0")}-${crypto.randomUUID().slice(0, 6)}`;
        const note: Note = { id, pid: att.pid, name: this.names.get(att.pid) ?? "ゲスト", text, color: hash(att.pid) % 5 };
        this.notes.push(note);
        this.noteCounts.set(att.pid, mine + 1);
        await this.ctx.storage.put(`t:${slide.id}:${id}`, note);
        this.sendAudience(ws, att.pid);
        await this.scheduleFlush();
        return;
      }
      case "react": {
        if (!REACTION_IDS.includes(msg.kind)) return;
        const n = Math.min(Math.max(Math.floor(Number(msg.n) || 0), 0), MAX_REACT_PER_MSG);
        if (n === 0) return;
        this.pendingReactions[msg.kind] = (this.pendingReactions[msg.kind] ?? 0) + n;
        await this.scheduleFlush();
      }
    }
  }

  /** 投票: 選択をまるごと置き換える（複数選択は idxs に複数入る）。 */
  private async answerChoice(ws: WebSocket, pid: string, slide: Extract<Slide, { type: "choice" }>, raw: unknown[]): Promise<void> {
    const idxs = [...new Set(raw.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < slide.options.length))];
    if (!slide.multi && idxs.length > 1) return;
    for (const old of this.choices.get(pid) ?? []) this.counts[old] = Math.max(0, (this.counts[old] ?? 0) - 1);
    for (const n of idxs) this.counts[n] = (this.counts[n] ?? 0) + 1;
    const key = `a:${slide.id}:${pid}`;
    if (idxs.length) {
      this.choices.set(pid, idxs);
      await this.ctx.storage.put(key, idxs);
    } else {
      this.choices.delete(pid);
      await this.ctx.storage.delete(key);
    }
    this.sendAudience(ws, pid);
    await this.scheduleFlush();
  }

  /** クイズ: 1人1回だけ。回答までの時間を記録する。 */
  private async answerQuiz(ws: WebSocket, pid: string, slide: Extract<Slide, { type: "quiz" }>, raw: unknown[]): Promise<void> {
    const idx = raw[0];
    if (raw.length !== 1 || !Number.isInteger(idx) || (idx as number) < 0 || (idx as number) >= slide.options.length) return;
    if (this.quiz.has(pid)) return;
    const now = Date.now();
    if (this.cur.deadline && now > this.cur.deadline + GRACE_MS) return;
    const answer: QuizAnswer = { idx: idx as number, ms: Math.max(0, now - this.cur.openedAt) };
    this.quiz.set(pid, answer);
    this.counts[answer.idx] = (this.counts[answer.idx] ?? 0) + 1;
    await this.ctx.storage.put(`q:${slide.id}:${pid}`, answer);
    this.sendAudience(ws, pid);
    await this.scheduleFlush();
  }

  // ---- 発表者の操作 ----
  private async onPresenter(msg: PresenterMsg): Promise<void> {
    switch (msg.t) {
      case "goto": {
        const index = Math.floor(Number(msg.index));
        if (index >= 0 && index < this.deck.slides.length && index !== this.cur.index) await this.enter(index);
        return;
      }
      case "close":
        if (this.cur.phase === "open") await this.closeCurrent();
        return;
      case "open": {
        const slide = this.slide;
        if (this.cur.phase === "closed" && slide.type !== "quiz") {
          this.cur.phase = "open";
          await this.savePhase();
          this.broadcastAudience();
          await this.scheduleFlush();
        }
        return;
      }
      case "reset":
        await this.resetCurrent();
    }
  }

  /** スライドを移る。クイズは、公開済みならそのまま公開状態、未公開なら制限時間を新しく数える。 */
  private async enter(index: number): Promise<void> {
    this.cur.index = index;
    const slide = this.slide;
    const saved = await this.ctx.storage.get<Phase>(`ph:${slide.id}`);
    let phase: Phase = saved === "closed" ? "closed" : "open";
    if (slide.type === "quiz") phase = (await this.ctx.storage.get(`rv:${slide.id}`)) ? "revealed" : "open";
    this.cur.phase = phase;
    this.cur.openedAt = Date.now();
    this.cur.deadline = slide.type === "quiz" && phase === "open" ? this.cur.openedAt + slide.seconds * 1000 : null;
    await this.loadSlide();
    await this.ctx.storage.put("cur", this.cur);
    this.broadcastAudience();
    await this.scheduleFlush();
  }

  /** 投票・メモは締め切り。クイズは締め切って採点し、正解を公開する。 */
  private async closeCurrent(): Promise<void> {
    const slide = this.slide;
    this.cur.deadline = null;
    if (slide.type === "quiz") {
      this.cur.phase = "revealed";
      await this.award(slide);
    } else {
      this.cur.phase = "closed";
    }
    await this.savePhase();
    this.broadcastAudience();
    await this.scheduleFlush();
  }

  private async savePhase(): Promise<void> {
    await this.ctx.storage.put({ cur: this.cur, [`ph:${this.slide.id}`]: this.cur.phase });
  }

  private async resetCurrent(): Promise<void> {
    const slide = this.slide;
    const s = this.ctx.storage;
    const doomed: string[] = [];
    if (slide.type === "choice") for (const k of await s.list({ prefix: `a:${slide.id}:` }).then((m) => [...m.keys()])) doomed.push(k);
    if (slide.type === "text") for (const k of await s.list({ prefix: `t:${slide.id}:` }).then((m) => [...m.keys()])) doomed.push(k);
    if (slide.type === "quiz") {
      for (const [pid, pts] of this.points) {
        const next = Math.max(0, (this.scores.get(pid) ?? 0) - pts);
        if (next > 0) {
          this.scores.set(pid, next);
          await s.put(`s:${pid}`, next);
        } else {
          this.scores.delete(pid); // 0点の人は順位表に載せない
          await s.delete(`s:${pid}`);
        }
      }
      for (const prefix of [`q:${slide.id}:`, `p:${slide.id}:`]) for (const k of await s.list({ prefix }).then((m) => [...m.keys()])) doomed.push(k);
      doomed.push(`rv:${slide.id}`);
      this.rankCache = null;
    }
    doomed.push(`ph:${slide.id}`);
    for (const part of chunks(doomed, 128)) await s.delete(part);
    this.cur.phase = "open";
    this.cur.openedAt = Date.now();
    this.cur.deadline = slide.type === "quiz" ? this.cur.openedAt + slide.seconds * 1000 : null;
    await s.put("cur", this.cur);
    await this.loadSlide();
    this.broadcastAudience();
    await this.scheduleFlush();
  }

  /** クイズの採点。正解した人に、回答の速さに応じて 500〜1000 点を与える（1回だけ）。 */
  private async award(slide: Extract<Slide, { type: "quiz" }>): Promise<void> {
    const s = this.ctx.storage;
    if (await s.get(`rv:${slide.id}`)) return;
    const correct = QUIZ_ANSWERS[this.deckId]?.[slide.id];
    const limit = slide.seconds * 1000;
    const writes: Record<string, unknown> = { [`rv:${slide.id}`]: true };
    this.points.clear();
    for (const [pid, a] of this.quiz) {
      if (a.idx !== correct) continue;
      const pts = Math.round(QUIZ_BASE_POINTS * (1 - 0.5 * Math.min(1, a.ms / limit)));
      const total = (this.scores.get(pid) ?? 0) + pts;
      this.points.set(pid, pts);
      this.scores.set(pid, total);
      writes[`p:${slide.id}:${pid}`] = pts;
      writes[`s:${pid}`] = total;
    }
    this.rankCache = null;
    for (const part of chunks(Object.entries(writes), 128)) await s.put(Object.fromEntries(part));
  }

  /** 現在のスライドの回答を読み込む。 */
  private async loadSlide(): Promise<void> {
    const s = this.ctx.storage;
    const slide = this.slide;
    this.choices = new Map();
    this.quiz = new Map();
    this.points = new Map();
    this.notes = [];
    this.noteCounts = new Map();
    this.counts = slide.type === "choice" ? slide.options.map(() => 0) : slide.type === "quiz" ? slide.options.map(() => 0) : [];
    if (slide.type === "choice") {
      for (const [k, idxs] of await s.list<number[]>({ prefix: `a:${slide.id}:` })) {
        this.choices.set(k.slice(`a:${slide.id}:`.length), idxs);
        for (const n of idxs) this.counts[n] = (this.counts[n] ?? 0) + 1;
      }
    } else if (slide.type === "quiz") {
      for (const [k, a] of await s.list<QuizAnswer>({ prefix: `q:${slide.id}:` })) {
        this.quiz.set(k.slice(`q:${slide.id}:`.length), a);
        this.counts[a.idx] = (this.counts[a.idx] ?? 0) + 1;
      }
      for (const [k, p] of await s.list<number>({ prefix: `p:${slide.id}:` })) this.points.set(k.slice(`p:${slide.id}:`.length), p);
    } else if (slide.type === "text") {
      for (const [, note] of await s.list<Note>({ prefix: `t:${slide.id}:` })) {
        this.notes.push(note);
        this.noteCounts.set(note.pid, (this.noteCounts.get(note.pid) ?? 0) + 1);
      }
    }
  }

  // ---- 配信 ----
  /** 発表画面への配信を、まとめて 150ms 後に行う。クイズの制限時間のアラームとも共用する。 */
  private async scheduleFlush(): Promise<void> {
    const at = Date.now() + FLUSH_MS;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const slide = this.slide;
    if (slide.type === "quiz" && this.cur.phase === "open" && this.cur.deadline && now >= this.cur.deadline) {
      await this.closeCurrent(); // 時間切れ: 自動で締め切って正解を公開
    }

    const presenters = this.ctx.getWebSockets("presenter");
    if (presenters.length > 0) {
      const state = JSON.stringify(this.presenterState());
      const reactions = Object.keys(this.pendingReactions).length ? JSON.stringify({ t: "reactions", counts: this.pendingReactions }) : null;
      for (const ws of presenters) {
        try {
          ws.send(state);
          if (reactions) ws.send(reactions);
        } catch {
          /* 切断済み */
        }
      }
    }
    this.pendingReactions = {};

    // 制限時間が残っているクイズは、その時刻にもう一度起きる
    if (this.cur.phase === "open" && this.cur.deadline && this.cur.deadline > now) {
      await this.ctx.storage.setAlarm(this.cur.deadline);
    }
  }

  private broadcastAudience(): void {
    for (const ws of this.ctx.getWebSockets("audience")) {
      const att = ws.deserializeAttachment() as Attachment | null;
      if (att) this.sendAudience(ws, att.pid);
    }
  }

  private sendAudience(ws: WebSocket, pid: string): void {
    try {
      ws.send(JSON.stringify(this.audienceState(pid)));
    } catch {
      /* 切断済み */
    }
  }

  private ranks(): Map<string, number> {
    if (this.rankCache) return this.rankCache;
    const sorted = [...this.scores.entries()].sort((a, b) => b[1] - a[1]);
    const ranks = new Map<string, number>();
    sorted.forEach(([pid, score], i) => ranks.set(pid, i > 0 && score === sorted[i - 1]![1] ? ranks.get(sorted[i - 1]![0])! : i + 1));
    return (this.rankCache = ranks);
  }

  private remainingMs(): number | null {
    return this.cur.phase === "open" && this.cur.deadline ? Math.max(0, this.cur.deadline - Date.now()) : null;
  }

  private presenterState(): PresenterState {
    const slide = this.slide;
    const state: PresenterState = {
      t: "state",
      deckId: this.deckId,
      index: this.cur.index,
      count: this.deck.slides.length,
      phase: this.cur.phase,
      audience: this.ctx.getWebSockets("audience").length,
      answered: 0,
      remainingMs: this.remainingMs(),
    };
    if (slide.type === "choice") {
      state.answered = this.choices.size;
      state.counts = this.counts;
    } else if (slide.type === "quiz") {
      state.answered = this.quiz.size;
      state.counts = this.counts; // 回答中も、選ばれた数をリアルタイムに見せる
      if (this.cur.phase === "revealed") state.correct = QUIZ_ANSWERS[this.deckId]?.[slide.id] ?? null; // 正解は公開まで伏せる
    } else if (slide.type === "text") {
      state.answered = this.noteCounts.size;
      state.noteTotal = this.notes.length;
      state.notes = this.notes.slice(-MAX_NOTES_SHOWN).reverse().map((n): NoteView => ({ id: n.id, name: n.name, text: n.text, color: n.color }));
    } else if (slide.type === "leaderboard") {
      state.ranked = this.scores.size;
      state.board = [...this.scores.entries()]
        .filter(([, score]) => score > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, slide.top)
        .map(([pid, score]) => ({ name: this.names.get(pid) ?? "ゲスト", score }));
    }
    return state;
  }

  private audienceState(pid: string): AudienceState {
    const slide = this.slide;
    const revealed = this.cur.phase === "revealed";
    const my: AudienceState["my"] = { idxs: [], notes: this.noteCounts.get(pid) ?? 0, correct: null, points: 0, score: 0, rank: null, ranked: 0 };
    if (slide.type === "choice") my.idxs = this.choices.get(pid) ?? [];
    if (slide.type === "quiz") {
      const a = this.quiz.get(pid);
      if (a) my.idxs = [a.idx];
      if (revealed) {
        my.correct = !!a && a.idx === QUIZ_ANSWERS[this.deckId]?.[slide.id];
        my.points = this.points.get(pid) ?? 0;
      }
    }
    if ((slide.type === "quiz" && revealed) || slide.type === "leaderboard") {
      my.score = this.scores.get(pid) ?? 0;
      my.rank = this.scores.has(pid) ? (this.ranks().get(pid) ?? null) : null;
      my.ranked = this.scores.size;
    }
    return {
      t: "state",
      deckId: this.deckId,
      index: this.cur.index,
      phase: this.cur.phase,
      remainingMs: this.remainingMs(),
      name: this.names.get(pid) ?? "",
      my,
    };
  }
}
