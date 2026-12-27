import { useEffect, useRef, useState } from "react";
import { useAuthStore } from "../stores/auth";

export type WsStatus = "connected" | "reconnecting" | "offline";

export interface WsEvent {
  id: string;
  type: string;
  queue_id?: string;
  ts: number;
  data: Record<string, any>;
}

/**
 * Authenticated WebSocket hook with auto-reconnect, duplicate-event filtering,
 * and automatic REST resynchronisation callback on reconnect.
 */
export function useQueueSocket(
  queueIds: string[],
  onEvent: (ev: WsEvent) => void,
  onReconnect?: () => void
): WsStatus {
  const token = useAuthStore((s) => s.accessToken);
  const [status, setStatus] = useState<WsStatus>("offline");
  const seenRef = useRef<Set<string>>(new Set());
  const onEventRef = useRef(onEvent);
  const onReconnectRef = useRef(onReconnect);
  onEventRef.current = onEvent;
  onReconnectRef.current = onReconnect;

  const key = queueIds.slice().sort().join(",");

  useEffect(() => {
    if (!token) {
      setStatus("offline");
      return;
    }
    let closed = false;
    let ws: WebSocket | null = null;
    let attempt = 0;
    let timer: number | undefined;
    let connectedOnce = false;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${window.location.host}/api/v1/ws`);

      ws.onopen = () => {
        ws?.send(JSON.stringify({ type: "auth", token }));
      };

      ws.onmessage = (msg) => {
        try {
          const frame = JSON.parse(msg.data);
          if (frame.type === "ready") {
            attempt = 0;
            setStatus("connected");
            for (const qid of queueIds) {
              ws?.send(JSON.stringify({ type: "subscribe", queue_id: qid }));
            }
            if (connectedOnce) onReconnectRef.current?.();
            connectedOnce = true;
          } else if (frame.type === "ping") {
            ws?.send('{"type":"pong"}');
          } else if (frame.type === "event" && frame.event) {
            const ev: WsEvent = frame.event;
            if (ev.id && seenRef.current.has(ev.id)) return;
            if (ev.id) {
              seenRef.current.add(ev.id);
              if (seenRef.current.size > 300) {
                const first = seenRef.current.values().next().value;
                if (first) seenRef.current.delete(first);
              }
            }
            onEventRef.current(ev);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setStatus("reconnecting");
        const delay = Math.min(1000 * 2 ** attempt, 15000);
        attempt += 1;
        timer = window.setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      ws?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, key]);

  return status;
}
