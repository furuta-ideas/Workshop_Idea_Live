// フロントと Worker で共有する型・定数（PoC: 質問は1問固定。後でスライド定義に置き換える）

export const QUESTION = "視察後、どこが興味深かったですか？";
export const OPTIONS = [
  "柏の葉のコンセプト",
  "環境共生の取組み",
  "健康長寿の取組み",
  "新産業創造の取組み",
  "エネルギー",
  "空間デザイン",
  "モビリティ",
  "公民学連携",
  "教育・研究機関",
] as const;

export const REACTIONS = [
  { id: "heart", emoji: "❤️", label: "ハート" },
  { id: "clap", emoji: "👏", label: "拍手" },
  { id: "like", emoji: "👍", label: "いいね" },
  { id: "question", emoji: "❓", label: "質問" },
  { id: "laugh", emoji: "😂", label: "笑い" },
] as const;
export type ReactionKind = (typeof REACTIONS)[number]["id"];
export const REACTION_IDS: readonly string[] = REACTIONS.map((r) => r.id);

// ---- クライアント → サーバ ----
export type AudienceMsg =
  | { t: "vote"; idx: number }
  | { t: "react"; kind: ReactionKind; n: number };

export type PresenterMsg =
  | { t: "reset" }
  | { t: "setOpen"; open: boolean };

// ---- サーバ → クライアント ----
export type PresenterState = {
  t: "state";
  question: string;
  options: readonly string[];
  counts: number[];
  total: number; // 回答済み人数
  audience: number; // 接続中の聴衆数
  open: boolean;
};

export type AudienceState = {
  t: "state";
  question: string;
  options: readonly string[];
  myVote: number | null;
  open: boolean;
};

export type ServerToPresenter =
  | PresenterState
  | { t: "reactions"; counts: Partial<Record<ReactionKind, number>> };

export type ServerToAudience =
  | AudienceState
  | { t: "ack"; myVote: number }
  | { t: "slide"; open: boolean; myVote: number | null };

export const SESSION_CODE_RE = /^\d{6}$/;
