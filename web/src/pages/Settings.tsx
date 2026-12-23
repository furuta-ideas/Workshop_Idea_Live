import { useEffect, useRef } from "react";
import { api, type Me } from "../api";
import { REACTIONS } from "../../../shared/protocol";

/** 管理者設定。Deck の「管理者設定」と同じく、見出し付きのセクションを縦に並べる。 */
export function Settings({ me, onClose, onLogout }: { me: Me; onClose: () => void; onLogout: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);

  async function logout() {
    await api("/api/auth/logout", { method: "POST", body: {} });
    onLogout();
  }

  return (
    <dialog ref={ref} className="modal settings" onClose={onClose}>
      <header className="modal-head">
        <h2>管理者設定</h2>
        <button className="icon close" aria-label="閉じる" onClick={onClose}>×</button>
      </header>

      <section>
        <h3>アカウント</h3>
        <p>{me.email}</p>
        <p className="muted">メールの認証コードでログインしています。ログインは24時間有効です。</p>
        <button onClick={logout}>ログアウト</button>
      </section>

      <section>
        <h3>管理者（ログインを許可するメール）</h3>
        <ul className="plain">
          {me.admins.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
        <p className="muted">変更はコード（wrangler.jsonc の ADMIN_EMAILS）で行います。</p>
      </section>

      <section>
        <h3>参加者のリアクション</h3>
        <p className="reaction-preview" aria-label="使用するリアクション">
          {REACTIONS.map((r) => (
            <span key={r.id} title={r.label}>{r.emoji}</span>
          ))}
        </p>
      </section>

      <section>
        <h3>デザインテーマ</h3>
        <p>
          <span className="swatch" style={{ background: "#f7ffec" }} />
          <span className="swatch" style={{ background: "#7a5c63" }} />
          <span className="swatch" style={{ background: "#1d6ab0" }} />
          <span className="swatch" style={{ background: "#008585" }} />
          　柏の葉（淡緑）— 既定
        </p>
        <p className="muted">発表画面と参加者画面のテーマです。編集機能は今後追加します。</p>
      </section>

      <section>
        <h3>データの保存</h3>
        <p>回答データは無期限で保存します。</p>
      </section>
    </dialog>
  );
}
