import { useEffect, useState } from "react";
import { api, getWsUrl, invokeDesktop } from "../api";
import type { StockQuote, WsFrame } from "../types";
import { signNum } from "../utils";

export function MiniTicker() {
  const [indices, setIndices] = useState<StockQuote[]>([]);
  const [quotes, setQuotes] = useState<StockQuote[]>([]);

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
      })
      .catch(() => {});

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
      if (retryTimer) window.clearTimeout(retryTimer);
      ws?.close();
    };
  }, []);

  const displayItems = [...indices.slice(0, 2), ...quotes.slice(0, 4)];

  return (
    <div className="mini-ticker-bar glass-surface" data-tauri-drag-region>
      <div className="mini-ticker-items" data-tauri-drag-region>
        {displayItems.length === 0 ? (
          <span className="muted" style={{ fontSize: 12 }}>
            正在连接行情...
          </span>
        ) : (
          displayItems.map((q) => {
            const cls = q.change_pct >= 0 ? "up" : "down";
            return (
              <div className="mini-chip" key={q.symbol} data-tauri-drag-region>
                <span className="mini-name">{q.name}</span>
                <span className={`num ${cls}`} style={{ fontWeight: 700 }}>
                  {q.price.toFixed(q.decimals)}
                </span>
                <span className={`num ${cls}`} style={{ fontSize: 11, fontWeight: 650 }}>
                  {signNum(q.change_pct, 2)}%
                </span>
              </div>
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
