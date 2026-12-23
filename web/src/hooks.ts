import { useEffect, useRef, useState, type RefObject } from "react";
import QRCode from "qrcode";

/** 要素の大きさを監視する（棒グラフの高さ計算に使う）。 */
export function useSize(ref: RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** 参加用 QR コードを SVG 文字列で作る。 */
export function useQr(url: string): string {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let alive = true;
    QRCode.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#1c1b1a", light: "#ffffff" } }).then((s) => {
      if (alive) setSvg(s);
    });
    return () => {
      alive = false;
    };
  }, [url]);
  return svg;
}

/**
 * サーバから受け取った残り時間（ミリ秒）を、端末の時計で減らしていく。
 * 受け取った時刻を基準にするので、端末と時計がずれていても影響しない。
 */
export function useCountdown(remainingMs: number | null | undefined): number | null {
  const base = useRef<{ ms: number; at: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    base.current = remainingMs == null ? null : { ms: remainingMs, at: Date.now() };
    setNow(Date.now());
  }, [remainingMs]);
  useEffect(() => {
    if (remainingMs == null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [remainingMs]);
  const b = base.current;
  return b ? Math.max(0, b.ms - (now - b.at)) : null;
}
