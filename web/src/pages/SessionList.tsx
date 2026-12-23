import { useCallback, useEffect, useRef, useState } from "react";
import { api, type LiveRecord, type LiveStatus, type Me } from "../api";
import { Settings } from "./Settings";

function fmt(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/** セッション一覧。Deck の「ワークショップ一覧」と同じ構成（再開する／アーカイブ／削除済み）。 */
export function SessionList({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [items, setItems] = useState<LiveRecord[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const res = await api<{ sessions: LiveRecord[] }>("/api/sessions");
    if (res.status === 401) return onLogout();
    if (res.ok) setItems(res.data.sessions);
    else setError("一覧を読み込めませんでした。");
  }, [onLogout]);

  useEffect(() => {
    void load();
  }, [load]);

  async function setStatus(code: string, status: LiveStatus) {
    await api(`/api/sessions/${code}`, { method: "PATCH", body: { status } });
    await load();
  }

  const active = items?.filter((i) => i.status === "active") ?? [];
  const archived = items?.filter((i) => i.status === "archived") ?? [];
  const deleted = items?.filter((i) => i.status === "deleted") ?? [];

  return (
    <main className="opening">
      <section className="workshop-list">
        <header className="list-head">
          <div>
            <h1>ライブを始める</h1>
            <p className="muted">{me.email}</p>
          </div>
          <div className="head-actions">
            <button onClick={() => setShowSettings(true)}>設定</button>
            <button className="primary" onClick={() => setCreating(true)}>＋ 作成</button>
          </div>
        </header>

        <h2>ライブを再開する</h2>
        {error && <p className="error">{error}</p>}
        {items === null ? (
          <p className="muted">読み込んでいます…</p>
        ) : active.length ? (
          <div className="workshop-grid">
            {active.map((s) => (
              <Card key={s.code} s={s} actions={[["アーカイブ", () => setStatus(s.code, "archived")], ["削除", () => setStatus(s.code, "deleted")]]} />
            ))}
          </div>
        ) : (
          <div className="empty">
            <strong>{items.length ? "使用中のライブはありません" : "まだライブがありません"}</strong>
            {items.length ? "下のアーカイブ・削除済みから戻すか、「＋ 作成」で始められます。" : "「＋ 作成」を押すと、参加QRコードと投票画面がすぐに用意されます。"}
          </div>
        )}

        <Shelf title="アーカイブ" items={archived} onRestore={(code) => setStatus(code, "active")} />
        <Shelf title="削除済み" items={deleted} onRestore={(code) => setStatus(code, "active")} />
        <p className="build-info">Workshop_Idea_Live v0.1（開発版）</p>
      </section>

      {creating && <CreateDialog onClose={() => setCreating(false)} />}
      {showSettings && <Settings me={me} onClose={() => setShowSettings(false)} onLogout={onLogout} />}
    </main>
  );
}

function Card({ s, actions }: { s: LiveRecord; actions: [string, () => void][] }) {
  return (
    <div className="workshop-card">
      <a className="workshop-link" href={`/present/${s.code}`}>
        <span className="workshop-thumb" aria-hidden="true">
          <i style={{ height: "60%" }} /><i style={{ height: "100%" }} /><i style={{ height: "35%" }} /><i style={{ height: "75%" }} />
        </span>
        <strong>{s.title}</strong>
        <small>コード {s.code} ・ {fmt(s.createdAt)}</small>
      </a>
      <div className="card-actions">
        {actions.map(([label, fn]) => (
          <button key={label} className="link" onClick={fn}>{label}</button>
        ))}
      </div>
    </div>
  );
}

function Shelf({ title, items, onRestore }: { title: string; items: LiveRecord[]; onRestore: (code: string) => void }) {
  if (!items.length) return null;
  return (
    <details className="shelf">
      <summary>{title}（{items.length}）</summary>
      <div className="workshop-grid">
        {items.map((s) => (
          <Card key={s.code} s={s} actions={[["元に戻す", () => onRestore(s.code)]]} />
        ))}
      </div>
    </details>
  );
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await api<{ code: string }>("/api/sessions", { body: { title } });
    if (res.ok) {
      location.href = `/present/${res.data.code}`;
      return;
    }
    setError("作成できませんでした。もう一度お試しください。");
    setBusy(false);
  }

  return (
    <dialog ref={ref} className="modal" onClose={onClose}>
      <form onSubmit={create}>
        <h2>ライブを作成</h2>
        <label htmlFor="live-title">ライブ名</label>
        <input id="live-title" maxLength={60} placeholder="例: 柏の葉視察会" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
        <div className="error" role="alert">{error}</div>
        <div className="modal-actions">
          <button type="button" onClick={onClose}>キャンセル</button>
          <button className="primary" disabled={busy}>{busy ? "作成中…" : "作成して開始"}</button>
        </div>
      </form>
    </dialog>
  );
}
