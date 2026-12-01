import { useEffect, useState } from "react";
import { api, getWsUrl, invokeDesktop, listenDesktopEvent } from "../api";
import type { StockQuote, WsFrame } from "../types";
import { signNum } from "../utils";

export function MiniTicker() {
  const [indices, setIndices] = useState<StockQuote[]>([]);
  const [quotes, setQuotes] = useState<StockQuote[]>([]);
  const [miniSymbols, setMiniSymbols] = useState<string[]>([]);
  const [miniOpacity, setMiniOpacity] = useState<number>(0.92);

  useEffect(() => {
    document.body.classList.add("mini-mode");
    return () => document.body.classList.remove("mini-mode");
  }, []);

  useEffect(() => {
    api
      .bootstrap()
      .then((data) => {
        setIndices(data.indices);
        setQuotes(data.quotes);
        if (data.settings) {
          document.documentElement.dataset.theme = data.settings.theme === "dark" ? "dark" : "light";
          setMiniSymbols(data.settings.mini_symbols || []);
          setMiniOpacity(data.settings.mini_opacity ?? 0.92);
        }
      })
      .catch(() => {});

    let unlistenSync = () => {};
    void listenDesktopEvent<{ theme?: string; mini_opacity?: number; mini_symbols?: string[] }>(
      "settings-synced",
      (payload) => {
        if (payload.theme) {
          document.documentElement.dataset.theme = payload.theme === "dark" ? "dark" : "light";
        }
        if (typeof payload.mini_opacity === "number") {
          setMiniOpacity(payload.mini_opacity);
        }
        if (Array.isArray(payload.mini_symbols)) {
          setMiniSymbols(payload.mini_symbols);
        }
      }
    ).then((fn) => {
      unlistenSync = fn;
    });

    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | undefined;

    const connect = () => {
      ws = new WebSocket(getWsUrl(""));
      ws.onclose = () => {
        if (!closed) {
          retryTimer = window.setTimeout(connect, 2500);
        }
      };
      ws.onmessage = (evt) => {
        try {
          const frame = JSON.parse(evt.data) as WsFrame;
          if (frame.type === "quote_snapshot") {
            setIndices(frame.payload.indices);
            setQuotes(frame.payload.quotes);
          }
        } catch {
          // ignore
        }
      };
    };

    connect();
    return () => {
      closed = true;
      unlistenSync();
      if (retryTimer) window.clearTimeout(retryTimer);
      ws?.close();
    };
  }, []);

  const allMap = new Map<string, StockQuote>();
  [...indices, ...quotes].forEach((q) => allMap.set(q.symbol, q));

  const customList = miniSymbols.map((s) => allMap.get(s)).filter((x): x is StockQuote => Boolean(x));
  const displayItems = customList.length > 0 ? customList : [...indices.slice(0, 2), ...quotes.slice(0, 4)];

  return (
    <div
      className="mini-ticker-bar glass-surface"
      data-tauri-drag-region
      style={{ opacity: Math.min(1, Math.max(0.45, miniOpacity)) }}
    >
      <div className="mini-ticker-items" data-tauri-drag-region>
        <span className="mini-drag-handle" data-tauri-drag-region title="按住拖动悬浮条">
          ⋮⋮
        </span>
        {displayItems.length === 0 ? (
          <span className="muted" style={{ fontSize: 12 }} data-tauri-drag-region>
            正在连接行情...
          </span>
        ) : (
          displayItems.map((q) => {
            const cls = q.change_pct >= 0 ? "up" : "down";
            return (
              <button
                className="mini-chip-btn"
                key={q.symbol}
                data-tauri-drag-region="false"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => invokeDesktop("focus_symbol", { symbol: q.symbol })}
                title="点击在主窗口定位查看详情"
              >
                <span className="mini-name">{q.name}</span>
                <span className={`num ${cls}`} style={{ fontWeight: 700 }}>
                  {q.price.toFixed(q.decimals)}
                </span>
                <span className={`num ${cls}`} style={{ fontSize: 11, fontWeight: 650 }}>
                  {signNum(q.change_pct, 2)}%
                </span>
              </button>
            );
          })
        )}
      </div>

      <div className="mini-actions" data-tauri-drag-region="false" onMouseDown={(e) => e.stopPropagation()}>
        <button className="mini-btn" onClick={() => invokeDesktop("show_main_window")}>
          主窗口
        </button>
        <button className="mini-btn close" title="隐藏悬浮条" onClick={() => invokeDesktop("toggle_mini_bar")}>
          ×
        </button>
      </div>
    </div>
  );
}
