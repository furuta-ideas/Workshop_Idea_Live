import { useCallback, useEffect, useRef, useState } from "react";

export type SocketStatus = "connecting" | "open" | "closed";

/**
 * 自動再接続つき WebSocket。再接続のたびにサーバが最新状態を送り直すので、
 * クライアント側に状態の復元ロジックは不要（状態の正はサーバ）。
 */
export function useSocket<In>(path: string | null, onMessage: (msg: In) => void) {
  const [status, setStatus] = useState<SocketStatus>("connecting");
  const wsRef = useRef<WebSocket | null>(null);
  const handler = useRef(onMessage);
  handler.current = onMessage;

  useEffect(() => {
    if (!path) return;
    let stopped = false;
    let attempt = 0;
    let timer: number | undefined;

    const connect = () => {
      if (stopped) return;
      setStatus("connecting");
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${location.host}${path}`);
      wsRef.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setStatus("open");
      };
      ws.onmessage = (ev) => {
        try {
          handler.current(JSON.parse(ev.data as string) as In);
        } catch {
          /* 不正なメッセージは無視 */
        }
      };
      ws.onclose = () => {
        setStatus("closed");
        if (stopped) return;
        const delay = Math.min(8000, 500 * 2 ** attempt++) + Math.random() * 300;
        timer = window.setTimeout(connect, delay);
      };
    };
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [path]);

  const send = useCallback((msg: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }, []);

  return { status, send };
}
