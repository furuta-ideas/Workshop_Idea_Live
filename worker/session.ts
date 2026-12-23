import { DurableObject } from "cloudflare:workers";
import {
  OPTIONS,
  QUESTION,
  REACTION_IDS,
  type AudienceMsg,
  type AudienceState,
  type PresenterMsg,
  type PresenterState,
  type ReactionKind,
} from "../shared/protocol";
import type { Env } from "./index";

type Attachment = { role: "presenter" | "audience"; pid: string };

const FLUSH_MS = 150; // 発表画面への配信をまとめる間隔
const MAX_REACT_PER_MSG = 20; // 1メッセージあたりのリアクション上限（連打対策）

/**
 * 1回の講演 = 1インスタンス。全員の WebSocket をここで受ける。
 * Hibernation API を使うので、メッセージが無い間はメモリから退避される。
 * 退避に備えて、投票は Durable Storage に保存し、集計は起動時に復元する。
 */
export class SessionRoom extends DurableObject<Env> {
  private created = false;
  private open = true;
  private votes = new Map<string, number>(); // pid -> option index
  private counts: number[] = OPTIONS.map(() => 0);
  private pendingReactions: Partial<Record<ReactionKind, number>> = {};

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.created = (await ctx.storage.get<boolean>("created")) ?? false;
      this.open = (await ctx.storage.get<boolean>("open")) ?? true;
      const stored = await ctx.storage.list<number>({ prefix: "v:" });
      for (const [key, idx] of stored) this.votes.set(key.slice(2), idx);
      this.recount();
    });
  }

  /** セッションを初期化する。既に使われているコードなら false。 */
  async create(): Promise<boolean> {
    if (this.created) return false;
    this.created = true;
    await this.ctx.storage.put("created", true);
    return true;
  }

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
    await this.scheduleFlush(); // 聴衆数の変化を発表画面へ
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string" || raw.length > 512) return;
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return;
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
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

  // ---- 聴衆 ----
  private async onAudience(ws: WebSocket, att: Attachment, msg: AudienceMsg): Promise<void> {
    if (msg.t === "vote") {
      if (!this.open || !Number.isInteger(msg.idx) || msg.idx < 0 || msg.idx >= OPTIONS.length) return;
      this.votes.set(att.pid, msg.idx);
      this.recount();
      await this.ctx.storage.put(`v:${att.pid}`, msg.idx);
      ws.send(JSON.stringify({ t: "ack", myVote: msg.idx }));
      await this.scheduleFlush();
    } else if (msg.t === "react") {
      if (!REACTION_IDS.includes(msg.kind)) return;
      const n = Math.min(Math.max(Math.floor(Number(msg.n) || 0), 0), MAX_REACT_PER_MSG);
      if (n === 0) return;
      this.pendingReactions[msg.kind] = (this.pendingReactions[msg.kind] ?? 0) + n;
      await this.scheduleFlush();
    }
  }

  // ---- 発表者 ----
  private async onPresenter(msg: PresenterMsg): Promise<void> {
    if (msg.t === "reset") {
      const keys = [...this.votes.keys()].map((pid) => `v:${pid}`);
      for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128));
      this.votes.clear();
      this.recount();
      this.broadcastSlide();
      await this.scheduleFlush();
    } else if (msg.t === "setOpen") {
      this.open = !!msg.open;
      await this.ctx.storage.put("open", this.open);
      this.broadcastSlide();
      await this.scheduleFlush();
    }
  }

  // ---- 配信 ----
  private async scheduleFlush(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + FLUSH_MS);
    }
  }

  async alarm(): Promise<void> {
    const presenters = this.ctx.getWebSockets("presenter");
    if (presenters.length === 0) {
      this.pendingReactions = {};
      return;
    }
    const state = JSON.stringify(this.presenterState());
    const hasReactions = Object.keys(this.pendingReactions).length > 0;
    const reactions = hasReactions ? JSON.stringify({ t: "reactions", counts: this.pendingReactions }) : null;
    this.pendingReactions = {};
    for (const ws of presenters) {
      try {
        ws.send(state);
        if (reactions) ws.send(reactions);
      } catch {
        /* 切断済み */
      }
    }
  }

  /** 締め切り/リセットなど、聴衆全員に関わる状態変化を伝える（頻度は低い）。 */
  private broadcastSlide(): void {
    for (const ws of this.ctx.getWebSockets("audience")) {
      const att = ws.deserializeAttachment() as Attachment | null;
      if (!att) continue;
      try {
        ws.send(JSON.stringify({ t: "slide", open: this.open, myVote: this.votes.get(att.pid) ?? null }));
      } catch {
        /* 切断済み */
      }
    }
  }

  private recount(): void {
    this.counts = OPTIONS.map(() => 0);
    for (const idx of this.votes.values()) this.counts[idx] = (this.counts[idx] ?? 0) + 1;
  }

  private presenterState(): PresenterState {
    return {
      t: "state",
      question: QUESTION,
      options: OPTIONS,
      counts: this.counts,
      total: this.votes.size,
      audience: this.ctx.getWebSockets("audience").length,
      open: this.open,
    };
  }

  private audienceState(pid: string): AudienceState {
    return { t: "state", question: QUESTION, options: OPTIONS, myVote: this.votes.get(pid) ?? null, open: this.open };
  }
}
