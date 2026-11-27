import { useState } from "react";
import type { AlertEvent } from "../types";
import { SEVERITY_LABELS } from "../utils";

interface AlertStreamProps {
  alerts: AlertEvent[];
  onSelectSymbol: (symbol: string) => void;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
}

export function AlertStream({ alerts, onSelectSymbol, onMarkRead, onMarkAllRead }: AlertStreamProps) {
  const [sevFilter, setSevFilter] = useState<string>("all");

  const unreadCount = alerts.filter((a) => !a.read).length;
  const filtered = alerts.filter((a) => sevFilter === "all" || a.severity === sevFilter);

  return (
    <div className="panel glass-surface panel-alerts">
      <div className="panel-header">
        <div className="panel-title">
          <span>实时异动告警流</span>
          <span className="sev-badge sev-urgent num">{unreadCount} 未读</span>
        </div>
        <button className="tab-btn" onClick={onMarkAllRead}>
          全部已读
        </button>
      </div>

      <div className="search-bar-wrap">
        <div className="pill-tabs">
          {[
            ["all", "全部"],
            ["urgent", "紧急"],
            ["important", "重要"],
            ["normal", "普通"],
          ].map(([k, lbl]) => (
            <button key={k} className={`tab-btn ${sevFilter === k ? "active" : ""}`} onClick={() => setSevFilter(k)}>
              {lbl}
            </button>
          ))}
        </div>
        <span className="muted" style={{ fontSize: 11 }}>
          渠道: 浏览器 / 邮件 SMTP
        </span>
      </div>

      <div className="alert-stream">
        {filtered.length === 0 ? (
          <div className="muted" style={{ padding: 28, textAlign: "center" }}>
            当前级别暂无告警记录
          </div>
        ) : (
          filtered.map((a) => (
            <div
              key={a.id}
              className={`alert-item ${!a.read ? "unread" : ""}`}
              onClick={() => {
                if (!a.read) onMarkRead(a.id);
                onSelectSymbol(a.symbol);
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 11 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  {!a.read && <span className="unread-dot" />}
                  <span className={`sev-badge sev-${a.severity}`}>{SEVERITY_LABELS[a.severity]}</span>
                  <strong>{a.stock_name}</strong>
                  <span className="num muted">{a.symbol}</span>
                </div>
                <span className="num muted">{a.triggered_at.slice(11)}</span>
              </div>
              <div style={{ fontWeight: 700, fontSize: 12.5 }}>{a.title}</div>
              <div className="muted" style={{ fontSize: 11.5 }}>{a.description}</div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 10.5 }} className="muted">
                <span style={{ display: "flex", gap: 4 }}>
                  {a.channels.map((c) => (
                    <span className="ch-badge" key={c}>
                      {c}
                    </span>
                  ))}
                </span>
                <span>点击跳转详情 →</span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
