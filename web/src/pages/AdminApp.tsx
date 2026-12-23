import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type Me } from "../api";
import { Login } from "./Login";
import { SessionList } from "./SessionList";

const SPLASH_MS = 4000;

/**
 * 管理側のアプリ全体。Deck と同じ流れ: オープニング → ログイン → 一覧。
 * 発表画面（/present/:code）もここを通すので、ログインしていないと開けない。
 */
export function AdminApp({ presentCode, renderPresenter }: { presentCode: string | null; renderPresenter: (code: string) => ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined); // undefined = 確認中
  const [splash, setSplash] = useState(!presentCode); // 発表画面へ直接入るときはオープニングを省く

  const refresh = useCallback(async () => {
    const res = await api<Me>("/api/auth/me");
    setMe(res.ok ? res.data : null);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!splash) return;
    const timer = window.setTimeout(() => setSplash(false), SPLASH_MS);
    return () => window.clearTimeout(timer);
  }, [splash]);

  if (splash || me === undefined) {
    return (
      <button id="splash" className="splash" onClick={() => setSplash(false)} aria-label="Workshop_Idea_Live を起動しています。クリックで進みます">
        <img src="/WorkShop_Top.png" alt="アイデアをカタチに。" />
      </button>
    );
  }

  if (!me) return <Login onDone={refresh} />;

  if (presentCode) return <>{renderPresenter(presentCode)}</>;

  return <SessionList me={me} onLogout={refresh} />;
}
