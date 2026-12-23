import nodemailer from "nodemailer";
import { SessionRoom } from "./session";
import { AdminRoom, type LiveStatus } from "./admin";
import { SESSION_CODE_RE } from "../shared/protocol";
import { DECKS, DEFAULT_DECK_ID } from "../shared/decks";

export { SessionRoom, AdminRoom };

export interface Env {
  SESSION: DurableObjectNamespace<SessionRoom>;
  ADMIN: DurableObjectNamespace<AdminRoom>;
  /** 管理者（発表者）として許可するメールアドレス。カンマ区切り。 */
  ADMIN_EMAILS: string;
  SMTP_HOST: string;
  SMTP_PORT: string;
  SMTP_SECURE: string;
  SMTP_FROM: string;
  /** シークレット（wrangler secret put）。未設定ならログインメールを送れない。 */
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
}

const COOKIE = "wil_session";
const STATUSES: readonly LiveStatus[] = ["active", "archived", "deleted"];

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function readCookie(request: Request, name: string): string | null {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(request.headers.get("cookie") ?? "");
  return m?.[1] ?? null;
}

function sessionCookie(value: string, maxAgeSec: number): string {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSec}`;
}

function normalizeEmail(v: unknown): string {
  return typeof v === "string" ? v.trim().toLowerCase().slice(0, 254) : "";
}

function adminEmails(env: Env): Set<string> {
  return new Set(env.ADMIN_EMAILS.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function randomCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0]!;
  return String(100000 + (n % 900000));
}

/** ログイン済みの管理者メールを返す。未ログインなら null。 */
async function currentAdmin(request: Request, env: Env): Promise<string | null> {
  const token = readCookie(request, COOKIE);
  if (!token) return null;
  const email = await env.ADMIN.get(env.ADMIN.idFromName("admin")).checkSession(token);
  return email && adminEmails(env).has(email) ? email : null;
}

async function sendOtpMail(env: Env, to: string, code: string): Promise<void> {
  if (!env.SMTP_USER || !env.SMTP_PASSWORD) throw new Error("SMTP is not configured");
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT),
    secure: env.SMTP_SECURE === "true",
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  await transport.sendMail({
    from: env.SMTP_FROM,
    to,
    subject: "Workshop_Idea_Live 認証コード",
    text: `認証コード: ${code}\n10分以内に入力してください。心当たりがない場合は破棄してください。`,
  });
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const admin = env.ADMIN.get(env.ADMIN.idFromName("admin"));
  const path = url.pathname;

  // 他サイトからの書き込みを拒否する（Cookie は SameSite=Strict でも二重に防ぐ）
  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("origin");
    if (!origin || new URL(origin).host !== url.host) return json({ error: "forbidden" }, 403);
  }

  // ---- 認証 ----
  if (path === "/api/auth/request" && request.method === "POST") {
    const email = normalizeEmail((await readJson(request)).email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "メールアドレスを確認してください。" }, 400);
    // 許可されていないメールにも同じ応答を返す（登録の有無を悟らせない）
    if (adminEmails(env).has(email)) {
      const issued = await admin.requestOtp(email);
      if ("rate" in issued) return json({ error: "送信回数が上限に達しました。10分ほど待ってからお試しください。" }, 429);
      try {
        await sendOtpMail(env, email, issued.code);
      } catch (err) {
        console.error("otp mail failed", err instanceof Error ? err.message : err);
        const notReady = !env.SMTP_USER || !env.SMTP_PASSWORD;
        return json(
          { error: notReady ? "メール送信が未設定です。管理者設定を確認してください。" : "メールを送信できませんでした。しばらくしてからお試しください。" },
          503,
        );
      }
    }
    return json({ ok: true });
  }

  if (path === "/api/auth/verify" && request.method === "POST") {
    const body = await readJson(request);
    const email = normalizeEmail(body.email);
    const code = typeof body.code === "string" ? body.code.replace(/\s/g, "") : "";
    if (!adminEmails(env).has(email) || !/^\d{6}$/.test(code)) {
      return json({ error: "認証コードが正しくないか、期限が切れています。" }, 401);
    }
    const token = await admin.verifyOtp(email, code);
    if (!token) return json({ error: "認証コードが正しくないか、期限が切れています。" }, 401);
    return json({ ok: true, email }, 200, { "set-cookie": sessionCookie(token, 24 * 60 * 60) });
  }

  if (path === "/api/auth/logout" && request.method === "POST") {
    const token = readCookie(request, COOKIE);
    if (token) await admin.logout(token);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }

  // ---- ここから管理者のみ ----
  const email = await currentAdmin(request, env);
  if (path === "/api/auth/me") {
    return email ? json({ email, admins: [...adminEmails(env)] }) : json({ error: "unauthorized" }, 401);
  }
  if (!email) return json({ error: "unauthorized" }, 401);

  if (path === "/api/sessions" && request.method === "GET") {
    return json({ sessions: await admin.listLive() });
  }

  if (path === "/api/sessions" && request.method === "POST") {
    const body = await readJson(request);
    const deckId = typeof body.deckId === "string" && DECKS[body.deckId] ? body.deckId : DEFAULT_DECK_ID;
    const title = (typeof body.title === "string" ? body.title.trim() : "").slice(0, 60) || DECKS[deckId]!.title;
    for (let i = 0; i < 5; i++) {
      const code = randomCode();
      if (await env.SESSION.get(env.SESSION.idFromName(code)).create(deckId)) {
        await admin.addLive(code, title);
        return json({ code, title }, 201);
      }
    }
    return json({ error: "could not allocate a session code" }, 503);
  }

  const patch = path.match(/^\/api\/sessions\/(\d{6})$/);
  if (patch && request.method === "PATCH") {
    const status = (await readJson(request)).status as LiveStatus;
    if (!STATUSES.includes(status)) return json({ error: "bad status" }, 400);
    return (await admin.setLiveStatus(patch[1]!, status)) ? json({ ok: true }) : json({ error: "not found" }, 404);
  }

  return json({ error: "not found" }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) return handleApi(request, env, url);

    // WebSocket: /ws/:code?role=presenter|audience&pid=...
    const m = url.pathname.match(/^\/ws\/(\d{6})$/);
    if (m && SESSION_CODE_RE.test(m[1]!)) {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }
      // 発表者としての接続は、ログイン済みの管理者だけに許す。
      // 判定結果は Worker だけがヘッダで DO に伝える（クライアントからの同名ヘッダは必ず捨てる）。
      const headers = new Headers(request.headers);
      headers.delete("x-wil-presenter");
      if (url.searchParams.get("role") === "presenter") {
        if (!(await currentAdmin(request, env))) return new Response("forbidden", { status: 403 });
        headers.set("x-wil-presenter", "1");
      }
      const stub = env.SESSION.get(env.SESSION.idFromName(m[1]!));
      return stub.fetch(new Request(request, { headers }));
    }

    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
