// フロントと Worker で共有する通信の型・定数

export const REACTIONS = [
  { id: "heart", emoji: "❤️", label: "ハート" },
  { id: "clap", emoji: "👏", label: "拍手" },
  { id: "like", emoji: "👍", label: "いいね" },
  { id: "question", emoji: "❓", label: "質問" },
  { id: "laugh", emoji: "😂", label: "笑い" },
] as const;
export type ReactionKind = (typeof REACTIONS)[number]["id"];
export const REACTION_IDS: readonly string[] = REACTIONS.map((r) => r.id);

/** open: 回答受付中 / closed: 締め切り / revealed: クイズの正解を公開済み */
export type Phase = "open" | "closed" | "revealed";

export const MAX_NOTE_LENGTH = 200;
export const MAX_NOTES_PER_PERSON = 20;
export const MAX_NAME_LENGTH = 20;

// ---- クライアント → サーバ ----
export type AudienceMsg =
  | { t: "hello"; name: string }
  | { t: "answer"; slide: string; idxs: number[] } // 投票（全選択を丸ごと送る）／クイズ（1つ）
  | { t: "note"; slide: string; text: string }
  | { t: "react"; kind: ReactionKind; n: number };

export type PresenterMsg =
  | { t: "goto"; index: number }
  | { t: "close" } // 投票・メモは締め切り。クイズは締め切って正解を公開
  | { t: "open" } // 投票・メモの再開
  | { t: "reset" }; // 現在のスライドの回答を消す

// ---- サーバ → 発表者 ----
export type BoardRow = { name: string; score: number };
export type NoteView = { id: string; name: string; text: string; color: number };

export type PresenterState = {
  t: "state";
  deckId: string;
  index: number;
  count: number; // スライド総数
  phase: Phase;
  audience: number; // 接続中の参加者数
  answered: number; // このスライドに回答した人数
  counts?: number[]; // 投票・クイズ: 選択肢ごとの選択数（クイズも回答中からリアルタイム）
  notes?: NoteView[]; // メモ（新しい順）
  noteTotal?: number;
  correct?: number | null; // クイズ: 公開後の正解
  remainingMs?: number | null; // クイズ: 残り時間
  board?: BoardRow[]; // 結果発表
  ranked?: number; // 得点のある参加者数
};

export type ServerToPresenter = PresenterState | { t: "reactions"; counts: Partial<Record<ReactionKind, number>> };

// ---- サーバ → 参加者 ----
export type AudienceState = {
  t: "state";
  deckId: string;
  index: number;
  phase: Phase;
  remainingMs: number | null;
  name: string;
  my: {
    idxs: number[]; // 自分の選択
    notes: number; // 自分が送ったメモの数
    correct: boolean | null; // クイズ公開後: 正解したか（未回答は false）
    points: number; // このクイズで得た点
    score: number; // 累計
    rank: number | null;
    ranked: number;
  };
};

export type ServerToAudience = AudienceState;

export const SESSION_CODE_RE = /^\d{6}$/;
