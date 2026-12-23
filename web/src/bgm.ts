import { useEffect, useRef, useState, type RefObject } from "react";

// YouTube IFrame Player API の最小限の型
type YTPlayer = {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setVolume(v: number): void;
  destroy(): void;
};
type YTNamespace = {
  Player: new (el: HTMLElement, opts: Record<string, unknown>) => YTPlayer;
  PlayerState: { ENDED: number; PLAYING: number };
};
declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YTNamespace> | null = null;
function loadYouTubeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  apiPromise ??= new Promise<YTNamespace>((resolve) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve(window.YT!);
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    document.head.append(script);
  });
  return apiPromise;
}

export type BgmStatus = "idle" | "loading" | "ready" | "error";

/**
 * クイズの回答中に BGM を流す。
 *  - 公式の埋め込みプレーヤーを使う（動画は画面の隅に小さく表示される）
 *  - `token` が変わるたびに、曲の頭から流し直す（問題ごとに最初から）
 *  - 曲が終わったら繰り返す
 */
export function useBgm(opts: {
  videoId: string | undefined;
  hostRef: RefObject<HTMLDivElement | null>;
  preload: boolean; // プレーヤーを先に読み込んでおく（クイズの前から。始まりの遅れを防ぐ）
  play: boolean; // いま流すべきか（クイズの回答中 かつ BGM が ON）
  token: string; // 変わったら頭から流し直す
  volume: number; // 0〜100
}): BgmStatus {
  const { videoId, hostRef, preload, play, token, volume } = opts;
  const player = useRef<YTPlayer | null>(null);
  const [status, setStatus] = useState<BgmStatus>("idle");
  const wanted = useRef({ play, volume });
  wanted.current = { play, volume };

  // プレーヤーは、最初に必要になったときに1度だけ作る
  useEffect(() => {
    if (!videoId || !(preload || play) || player.current || status !== "idle" || !hostRef.current) return;
    setStatus("loading");
    let cancelled = false;
    const mount = document.createElement("div");
    hostRef.current.append(mount);
    loadYouTubeApi().then((YT) => {
      if (cancelled) return;
      player.current = new YT.Player(mount, {
        videoId,
        width: "100%",
        height: "100%",
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1, controls: 1 },
        events: {
          onReady: () => {
            player.current?.setVolume(wanted.current.volume);
            setStatus("ready");
          },
          onStateChange: (e: { data: number }) => {
            if (e.data === YT.PlayerState.ENDED) {
              player.current?.seekTo(0, true);
              player.current?.playVideo();
            }
          },
          onError: () => setStatus("error"), // 埋め込みが許可されていない動画など
        },
      });
    });
    return () => {
      cancelled = true;
    };
  }, [videoId, preload, play, status, hostRef]);

  useEffect(() => {
    if (status !== "ready" || !player.current) return;
    if (play) {
      player.current.seekTo(0, true);
      player.current.playVideo();
    } else {
      player.current.pauseVideo();
    }
    // token が変わったとき（次の問題）と、流す/止めるが切り替わったときに動かす
  }, [status, play, token]);

  useEffect(() => {
    if (status === "ready") player.current?.setVolume(volume);
  }, [status, volume]);

  useEffect(
    () => () => {
      player.current?.destroy();
      player.current = null;
    },
    [],
  );

  return status;
}
