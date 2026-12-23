import { useState } from "react";
import { api } from "../api";

/** メール → 6桁の認証コード、の2段階。Deck のログインカードと同じ構成。 */
export function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    if (!sent) {
      const res = await api("/api/auth/request", { body: { email } });
      if (res.ok) setSent(true);
      else setError(res.data.error ?? "送信できませんでした。");
    } else {
      const res = await api("/api/auth/verify", { body: { email, code } });
      if (res.ok) {
        onDone();
        return;
      }
      setError(res.data.error ?? "ログインできませんでした。");
    }
    setBusy(false);
  }

  return (
    <main className="opening">
      <section className="login-form opening-card">
        <span className="eyebrow">LET’S GET STARTED</span>
        <h2>Workshop_Idea_Live へようこそ</h2>
        <p className="muted">
          {sent
            ? "メールに届いた6桁の認証コードを入力してください。10分間有効です。"
            : "登録済みのメールアドレスを入力すると、短い認証コードが届きます。"}
        </p>
        <form onSubmit={submit}>
          <label htmlFor="email">メールアドレス</label>
          <input
            id="email"
            type="email"
            autoComplete="username"
            placeholder="name@example.com"
            required
            maxLength={254}
            value={email}
            readOnly={sent}
            onChange={(e) => setEmail(e.target.value)}
          />
          {sent && (
            <>
              <label htmlFor="otp">メールに届いた6桁の認証コード</label>
              <input
                id="otp"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              />
            </>
          )}
          <div className="error" role="alert">{error}</div>
          <button className="primary" type="submit" disabled={busy || (sent && code.length !== 6)}>
            {busy ? "確認しています…" : sent ? "ログイン" : "認証コードを送る"}
          </button>
          {sent && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setSent(false);
                setCode("");
                setError("");
              }}
            >
              メールアドレスを変更する
            </button>
          )}
        </form>
        <p className="login-foot">発表者（管理者）として登録されたメールアドレスのみ、ログインできます。参加者は、会場のQRコードから参加してください。</p>
      </section>
    </main>
  );
}
