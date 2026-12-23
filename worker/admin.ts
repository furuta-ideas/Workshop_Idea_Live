import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";

const OTP_TTL_MS = 10 * 60 * 1000; // 認証コードの有効期間
const OTP_MAX_ATTEMPTS = 5; // 誤入力の上限
const OTP_SEND_LIMIT = 5; // 10分あたりの送信上限（メール爆撃の防止）
const LOGIN_TTL_MS = 24 * 60 * 60 * 1000; // ログインの有効期間（Deck と同じ24時間）

export type LiveStatus = "active" | "archived" | "deleted";
export type LiveRecord = { code: string; title: string; createdAt: number; status: LiveStatus };

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * 管理者まわりの状態を1か所で持つ（単一インスタンス）。
 *  - 認証コード（OTP）とログインセッション
 *  - 発表（ライブ）の一覧
 * 1人で使う前提なので、1つの Durable Object で十分。
 */
export class AdminRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS otp (email TEXT PRIMARY KEY, hash TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, sent TEXT NOT NULL DEFAULT '[]')",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS login (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires INTEGER NOT NULL)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS live (code TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active')",
    );
  }

  // ---- 認証コード ----
  /** 認証コードを発行して返す。送信上限を超えたら { rate: true }。 */
  async requestOtp(email: string): Promise<{ code: string } | { rate: true }> {
    const now = Date.now();
    const row = this.ctx.storage.sql.exec<{ sent: string }>("SELECT sent FROM otp WHERE email = ?", email).toArray()[0];
    const sent = (row ? (JSON.parse(row.sent) as number[]) : []).filter((t) => now - t < OTP_TTL_MS);
    if (sent.length >= OTP_SEND_LIMIT) return { rate: true };
    sent.push(now);
    const n = crypto.getRandomValues(new Uint32Array(1))[0]!;
    const code = String(n % 1_000_000).padStart(6, "0");
    this.ctx.storage.sql.exec(
      "INSERT INTO otp (email, hash, expires, attempts, sent) VALUES (?, ?, ?, 0, ?) ON CONFLICT(email) DO UPDATE SET hash = excluded.hash, expires = excluded.expires, attempts = 0, sent = excluded.sent",
      email,
      await sha256(`${email}:${code}`),
      now + OTP_TTL_MS,
      JSON.stringify(sent),
    );
    return { code };
  }

  /** 認証コードが正しければログイン用トークンを返す。 */
  async verifyOtp(email: string, code: string): Promise<string | null> {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<{ hash: string; expires: number; attempts: number }>("SELECT hash, expires, attempts FROM otp WHERE email = ?", email)
      .toArray()[0];
    if (!row || row.expires < now || row.attempts >= OTP_MAX_ATTEMPTS) return null;
    if ((await sha256(`${email}:${code}`)) !== row.hash) {
      sql.exec("UPDATE otp SET attempts = attempts + 1 WHERE email = ?", email);
      return null;
    }
    sql.exec("UPDATE otp SET hash = '', expires = 0 WHERE email = ?", email); // 使い捨て
    sql.exec("DELETE FROM login WHERE expires < ?", now);
    const token = randomToken();
    sql.exec("INSERT INTO login (token_hash, email, expires) VALUES (?, ?, ?)", await sha256(token), email, now + LOGIN_TTL_MS);
    return token;
  }

  async checkSession(token: string): Promise<string | null> {
    const row = this.ctx.storage.sql
      .exec<{ email: string; expires: number }>("SELECT email, expires FROM login WHERE token_hash = ?", await sha256(token))
      .toArray()[0];
    return row && row.expires > Date.now() ? row.email : null;
  }

  async logout(token: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM login WHERE token_hash = ?", await sha256(token));
  }

  // ---- ライブ一覧 ----
  addLive(code: string, title: string): void {
    this.ctx.storage.sql.exec("INSERT INTO live (code, title, created_at, status) VALUES (?, ?, ?, 'active')", code, title, Date.now());
  }

  listLive(): LiveRecord[] {
    return this.ctx.storage.sql
      .exec<{ code: string; title: string; created_at: number; status: LiveStatus }>(
        "SELECT code, title, created_at, status FROM live ORDER BY created_at DESC",
      )
      .toArray()
      .map((r) => ({ code: r.code, title: r.title, createdAt: r.created_at, status: r.status }));
  }

  setLiveStatus(code: string, status: LiveStatus): boolean {
    const cur = this.ctx.storage.sql.exec("UPDATE live SET status = ? WHERE code = ?", status, code);
    return cur.rowsWritten > 0;
  }
}
