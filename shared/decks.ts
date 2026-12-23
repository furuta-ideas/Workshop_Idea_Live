// デッキ（スライドの並び）の定義。フロントと Worker で共有する。
// クイズの正解はここに置かない（参加者のブラウザに配られるため）。正解は worker/answers.ts にある。

export type ChoiceOption = { label: string; image?: string };

export type Slide =
  | { id: string; type: "qr"; title: string }
  | { id: string; type: "image"; label: string; src: string; bg: string }
  | { id: string; type: "choice"; question: string; options: ChoiceOption[]; multi: boolean }
  | { id: string; type: "text"; question: string }
  | { id: string; type: "quiz"; question: string; options: string[]; seconds: number; image?: string }
  | { id: string; type: "leaderboard"; title: string; top: number };

/** quizBgm: クイズの回答中に流す曲。YouTube の公式埋め込みプレーヤーで再生する（音声ファイルは配布しない）。 */
export type Deck = { id: string; title: string; quizBgm?: { youtubeId: string; title: string }; slides: Slide[] };

const INTEREST_OPTIONS: ChoiceOption[] = [
  { label: "柏の葉のコンセプト", image: "/img/opt-1.jpg" },
  { label: "環境共生の取組み", image: "/img/opt-2.jpg" },
  { label: "健康長寿の取組み", image: "/img/opt-3.jpg" },
  { label: "新産業創造の取組み", image: "/img/opt-4.jpg" },
  { label: "エネルギー", image: "/img/opt-5.jpg" },
  { label: "空間デザイン", image: "/img/opt-6.jpg" },
  { label: "モビリティ", image: "/img/opt-7.jpg" },
  { label: "公民学連携", image: "/img/opt-8.jpg" },
  { label: "教育・研究機関", image: "/img/opt-9.jpg" },
];

const QUIZ_SECONDS = 20;

/** 柏の葉スマートシティ視察会（20260103_rev1.pdf の再現） */
export const KASHIWANOHA: Deck = {
  id: "kashiwanoha",
  title: "柏の葉スマートシティ視察会",
  quizBgm: { youtubeId: "JLB8D-jFnF0", title: "A One-Way Ticket Too Much（Joe E. Lee）" },
  slides: [
    { id: "join", type: "qr", title: "QRコード を読み込んで下さい。" },
    { id: "interest-before", type: "choice", question: "皆さんは、どこにご関心がありますか？", options: INTEREST_OPTIONS, multi: true },
    { id: "memo-practice", type: "text", question: "視察中の気づきをメモしていって下さい。まずは練習してみましょう。" },
    { id: "memo-main", type: "text", question: "視察中の気づきメモ（本番用です。）" },
    { id: "interest-after", type: "choice", question: "視察後、どこが興味深かったですか？", options: INTEREST_OPTIONS, multi: true },
    { id: "survey", type: "image", label: "アンケートのQR", src: "/img/survey.jpg", bg: "#039f92" },
    { id: "quiz-title", type: "image", label: "柏の葉スマートシティ クイズ", src: "/img/quiz-title.jpg", bg: "#f6ffee" },
    { id: "quiz-1", type: "quiz", question: "柏の葉は、何県にある？", options: ["東京都", "千葉県", "埼玉県", "茨城県"], seconds: QUIZ_SECONDS, image: "/img/map.jpg" },
    { id: "quiz-2", type: "quiz", question: "ココは元々何があった場所？", options: ["動物園", "ゴルフ場", "遊園地"], seconds: QUIZ_SECONDS },
    { id: "quiz-3", type: "quiz", question: "柏の葉で、街全体のエネルギー制御をなんという？", options: ["HEMS", "BEMS", "AEMS"], seconds: QUIZ_SECONDS },
    { id: "quiz-4", type: "quiz", question: "非常停電時、柏の葉スマートシティでは何日分の電力が確保されている？", options: ["１日", "３日", "７日"], seconds: QUIZ_SECONDS },
    { id: "quiz-5", type: "quiz", question: "道路に埋め込まれた「走行中給電」１０秒でバスは何メートル走る？", options: ["１０ｍ", "１００ｍ", "１０００ｍ"], seconds: QUIZ_SECONDS },
    { id: "quiz-6", type: "quiz", question: "アクアテラスは元々どんな場所だった？", options: ["ごみ捨て場", "調整池", "川"], seconds: QUIZ_SECONDS },
    { id: "quiz-7", type: "quiz", question: "この街では、どんな人たちが協力している？", options: ["公・民・学", "産・官・学", "官・民・学"], seconds: QUIZ_SECONDS },
    { id: "quiz-8", type: "quiz", question: "スマートシティって何？", options: ["協力して社会課題を解決する街", "かっこいい街", "最先端技術が溢れている街"], seconds: QUIZ_SECONDS },
    { id: "quiz-9", type: "quiz", question: "柏の葉スマートシティのコンセプトは何？", options: ["快適・便利な街を。", "省エネな街をつくる。", "「世界の未来像」をつくる街。"], seconds: QUIZ_SECONDS },
    { id: "result", type: "leaderboard", title: "結果発表！", top: 10 },
    { id: "ending", type: "image", label: "終了", src: "/img/ending.jpg", bg: "#e8eeee" },
  ],
};

export const DECKS: Record<string, Deck> = { [KASHIWANOHA.id]: KASHIWANOHA };
export const DEFAULT_DECK_ID = KASHIWANOHA.id;

/** スライド一覧に出す短い名前 */
export function slideTitle(s: Slide): string {
  switch (s.type) {
    case "qr": return "参加QR";
    case "image": return s.label;
    case "choice": case "text": case "quiz": return s.question;
    case "leaderboard": return s.title;
  }
}
