import { useEffect, useRef, useState } from 'react';

export interface RealtimeEvent {
  event: string;
  payload: unknown;
  timestamp?: string;
}

export function useRealtimeSocket(
  token: string | null,
  onEvent: (evt: RealtimeEvent) => void,
  enabled = Boolean(token),
  onUnauthenticated?: () => void,
  onReconnect?: () => void
): { status: 'connected' | 'connecting' | 'disconnected' } {
  const [status, setStatus] = useState<'connected' | 'connecting' | 'disconnected'>('disconnected');
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;
  const unauthRef = useRef(onUnauthenticated);
  unauthRef.current = onUnauthenticated;
  const reconnectRef = useRef(onReconnect);
  reconnectRef.current = onReconnect;
  const unauthNotifiedRef = useRef(false);
  const hasConnectedOnceRef = useRef(false);

  useEffect(() => {
    unauthNotifiedRef.current = false;
    hasConnectedOnceRef.current = false;
    if (!enabled && !token) {
      setStatus('disconnected');
      return;
    }

    let closedByUser = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;

    const connect = () => {
      if (closedByUser) return;
      setStatus('connecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = token
        ? `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`
        : `${proto}//${window.location.host}/ws`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        attempt = 0;
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25_000);
      };

      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data) as RealtimeEvent;
          if (!parsed.event || parsed.event === 'pong') return;

          if (parsed.event === 'ws:connected') {
            setStatus('connected');
            unauthNotifiedRef.current = false;
            if (hasConnectedOnceRef.current) {
              reconnectRef.current?.();
            } else {
              hasConnectedOnceRef.current = true;
            }
            return;
          }

          if (parsed.event === 'ws:unauthenticated') {
            setStatus('disconnected');
            if (!unauthNotifiedRef.current) {
              unauthNotifiedRef.current = true;
              unauthRef.current?.();
            }
            ws?.close();
            return;
          }

          handlerRef.current(parsed);
        } catch {
          // Ignore malformed message
        }
      };

      ws.onclose = () => {
        if (pingTimer) clearInterval(pingTimer);
        if (closedByUser) {
          setStatus('disconnected');
          return;
        }
        setStatus('connecting');
        const delay = Math.min(15_000, 1000 * Math.pow(2, attempt++));
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      closedByUser = true;
      if (pingTimer) clearInterval(pingTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [token, enabled]);

  return { status };
}
