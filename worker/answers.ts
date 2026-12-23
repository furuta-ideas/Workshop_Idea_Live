// クイズの正解（選択肢の番号。0 始まり）。参加者のブラウザには配らず、Worker だけが持つ。
// 出典: 20260103_rev1.pdf の ✓ 表示
export const QUIZ_ANSWERS: Record<string, Record<string, number>> = {
  kashiwanoha: {
    "quiz-1": 1, // 千葉県
    "quiz-2": 1, // ゴルフ場
    "quiz-3": 2, // AEMS
    "quiz-4": 1, // ３日
    "quiz-5": 2, // １０００ｍ
    "quiz-6": 1, // 調整池
    "quiz-7": 0, // 公・民・学
    "quiz-8": 0, // 協力して社会課題を解決する街
    "quiz-9": 2, // 「世界の未来像」をつくる街。
  },
};
