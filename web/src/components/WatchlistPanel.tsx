import { useState } from "react";
import type { Holding, StockQuote, WatchlistItem } from "../types";
import { formatCurrency, formatFlowYuan, signNum } from "../utils";
import { Sparkline } from "./Sparkline";

type SortKey = "custom" | "change_pct" | "amount" | "vol_ratio" | "today_pnl" | "total_pnl";

interface WatchlistPanelProps {
  watchlist: WatchlistItem[];
  quotes: StockQuote[];
  holdings: Holding[];
  selectedSymbol: string;
  groupFilter: string;
  customGroups: string[];
  searchText: string;
  privacyMask: boolean;
  glowSymbols: Record<string, number>;
  onChangeGroup: (group: string) => void;
  onChangeSearch: (q: string) => void;
  onSelectSymbol: (symbol: string) => void;
  onRemoveSymbol: (symbol: string) => void;
  onReorder: (symbols: string[]) => Promise<void>;
  onAddCustomGroup: (name: string) => Promise<void>;
  onDeleteCustomGroup: (name: string) => Promise<void>;
}

const SORT_OPTIONS: [SortKey, string][] = [
  ["custom", "拖拽排序"],
  ["change_pct", "涨跌幅"],
  ["amount", "成交额"],
  ["vol_ratio", "量比"],
  ["today_pnl", "今日盈亏"],
  ["total_pnl", "总浮盈亏"],
];

export function WatchlistPanel(props: WatchlistPanelProps) {
  const {
    watchlist,
    quotes,
    holdings,
    selectedSymbol,
    groupFilter,
    customGroups,
    searchText,
    privacyMask,
    glowSymbols,
    onChangeGroup,
    onChangeSearch,
    onSelectSymbol,
    onRemoveSymbol,
    onReorder,
    onAddCustomGroup,
    onDeleteCustomGroup,
  } = props;

  const [sortBy, setSortBy] = useState<SortKey>("custom");
  const [sortDesc, setSortDesc] = useState(true);
  const [addingGroup, setAddingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [dragSrc, setDragSrc] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);

  const quoteMap = new Map(quotes.map((q) => [q.symbol, q]));
  const holdingMap = new Map(holdings.map((h) => [h.symbol, h]));

  let totalValue = 0;
  let totalPnl = 0;
  let totalTodayPnl = 0;
  let totalTodayBase = 0;
  holdings.forEach((h) => {
    const q = quoteMap.get(h.symbol);
    if (q && q.price > 0) {
      totalValue += q.price * h.shares;
      totalPnl += (q.price - h.cost_price) * h.shares;
      const base = q.prev_close > 0 ? q.prev_close : q.price;
      totalTodayPnl += (q.price - base) * h.shares;
      totalTodayBase += base * h.shares;
    }
  });
  const totalTodayPct = totalTodayBase > 0 ? (totalTodayPnl / totalTodayBase) * 100 : 0;

  const query = searchText.trim().toLowerCase();
  const filtered = watchlist.filter((item) => {
    const isHeld = holdingMap.has(item.symbol);
    if (groupFilter === "holding" && !isHeld) return false;
    else if (groupFilter === "watch" && item.group_name !== "watch") return false;
    else if (groupFilter === "etf" && item.board !== "ETF") return false;
    else if (!["all", "holding", "watch", "etf"].includes(groupFilter) && item.group_name !== groupFilter) {
      return false;
    }

    if (query) {
      const q = quoteMap.get(item.symbol);
      const name = (q?.name || item.name).toLowerCase();
      if (!item.code.includes(query) && !item.symbol.includes(query) && !name.includes(query)) {
        return false;
      }
    }
    return true;
  });

  const metricForSort = (symbol: string): number => {
    const q = quoteMap.get(symbol);
    const h = holdingMap.get(symbol);
    if (sortBy === "change_pct") return q?.change_pct ?? -999;
    if (sortBy === "amount") return q?.amount ?? 0;
    if (sortBy === "vol_ratio") return q?.vol_ratio ?? 0;
    if (sortBy === "today_pnl") {
      if (!h || !q || q.price <= 0) return -Infinity;
      const prev = q.prev_close > 0 ? q.prev_close : q.price;
      return (q.price - prev) * h.shares;
    }
    if (sortBy === "total_pnl") {
      if (!h || !q || q.price <= 0) return -Infinity;
      return (q.price - h.cost_price) * h.shares;
    }
    return 0;
  };

  const sorted =
    sortBy === "custom"
      ? filtered
      : [...filtered].sort((a, b) => {
          const av = metricForSort(a.symbol);
          const bv = metricForSort(b.symbol);
          if (av === bv) return 0;
          return sortDesc ? (bv > av ? 1 : -1) : av > bv ? 1 : -1;
        });

  const canDrag = sortBy === "custom";
  const now = Date.now();

  const handleSortClick = (key: SortKey) => {
    if (key === sortBy && key !== "custom") {
      setSortDesc((v) => !v);
    } else {
      setSortBy(key);
      if (key !== "custom") setSortDesc(true);
    }
  };

  const handleCreateGroup = async () => {
    const trimmed = newGroupName.trim();
    if (!trimmed) return;
    await onAddCustomGroup(trimmed);
    setNewGroupName("");
    setAddingGroup(false);
    onChangeGroup(trimmed);
  };

  const handleDropOnCard = async (targetSymbol: string) => {
    if (!canDrag || !dragSrc || dragSrc === targetSymbol) {
      setDragSrc(null);
      setDragOver(null);
      return;
    }
    const ordered = watchlist.map((w) => w.symbol);
    const fromIdx = ordered.indexOf(dragSrc);
    const toIdx = ordered.indexOf(targetSymbol);
    if (fromIdx < 0 || toIdx < 0) return;
    ordered.splice(fromIdx, 1);
    ordered.splice(toIdx, 0, dragSrc);
    setDragSrc(null);
    setDragOver(null);
    await onReorder(ordered);
  };

  return (
    <div className="panel glass-surface">
      <div className="panel-header">
        <div className="panel-title">
          <span>自选与持仓浮舱</span>
          <span className="num muted" style={{ fontSize: 11.5, fontWeight: 500 }}>
            {sorted.length} 标的
          </span>
        </div>
        <div className="pill-tabs">
          {[
            ["all", "全部"],
            ["holding", "持仓"],
            ["watch", "自选观察"],
            ["etf", "ETF"],
          ].map(([key, label]) => (
            <button
              key={key}
              className={`tab-btn ${groupFilter === key ? "active" : ""}`}
              onClick={() => onChangeGroup(key)}
            >
              {label}
            </button>
          ))}
          {customGroups.map((grp) => (
            <span className="group-tab-wrap" key={grp}>
              <button
                className={`tab-btn ${groupFilter === grp ? "active" : ""}`}
                onClick={() => onChangeGroup(grp)}
              >
                {grp}
              </button>
              <button
                className="group-pill-del"
                title={`删除分组「${grp}」`}
                onClick={() => onDeleteCustomGroup(grp)}
              >
                ×
              </button>
            </span>
          ))}
          {addingGroup ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <input
                type="text"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleCreateGroup()}
                placeholder="分组名"
                autoFocus
                style={{
                  width: 72,
                  padding: "3px 7px",
                  borderRadius: 999,
                  border: "1px solid var(--border-soft)",
                  background: "var(--surface-solid)",
                  fontSize: 11,
                }}
              />
              <button className="tab-btn active" onClick={handleCreateGroup}>
                确定
              </button>
              <button className="tab-btn" onClick={() => setAddingGroup(false)}>
                取消
              </button>
            </span>
          ) : (
            <button className="tab-btn" onClick={() => setAddingGroup(true)} title="新建自定义分组">
              ＋ 分组
            </button>
          )}
        </div>
      </div>

      <div className="search-bar-wrap">
        <input
          className="search-input"
          type="text"
          value={searchText}
          onChange={(e) => onChangeSearch(e.target.value)}
          placeholder="按代码 / 名称过滤 (如 600519, 宁德)..."
        />
        <div className="summary-strip num">
          <span>
            市值 <strong>{privacyMask ? "••••" : `¥${Math.round(totalValue).toLocaleString("zh-CN")}`}</strong>
          </span>
          <span>
            今日{" "}
            <strong className={totalTodayPnl >= 0 ? "up" : "down"}>
              {formatCurrency(totalTodayPnl, privacyMask)}
              {!privacyMask && totalTodayBase > 0 ? ` (${signNum(totalTodayPct, 2)}%)` : ""}
            </strong>
          </span>
          <span>
            累计{" "}
            <strong className={totalPnl >= 0 ? "up" : "down"}>
              {formatCurrency(totalPnl, privacyMask)}
            </strong>
          </span>
        </div>
      </div>

      <div className="sort-toolbar">
        <div className="pill-tabs">
          <span className="muted" style={{ fontSize: 11, marginRight: 2 }}>
            排序:
          </span>
          {SORT_OPTIONS.map(([key, label]) => (
            <button
              key={key}
              className={`tab-btn ${sortBy === key ? "active" : ""}`}
              onClick={() => handleSortClick(key)}
            >
              {label}
              {sortBy === key && key !== "custom" ? (sortDesc ? " ↓" : " ↑") : ""}
            </button>
          ))}
        </div>
        {canDrag && (
          <span className="muted" style={{ fontSize: 10.5 }}>
            可直接拖动卡片调整顺序
          </span>
        )}
      </div>

      {sorted.length === 0 ? (
        <div className="muted" style={{ padding: 32, textAlign: "center" }}>
          暂无符合条件的标的，可点击顶部「＋ 添加自选」导入
        </div>
      ) : (
        <div className="prism-grid">
          {sorted.map((item) => {
            const q = quoteMap.get(item.symbol);
            const h = holdingMap.get(item.symbol);
            const price = q?.price ?? 0;
            const prev = q?.prev_close ?? price;
            const pct = q?.change_pct ?? 0;
            const isUp = pct >= 0;
            const cls = isUp ? "up" : "down";
            const dec = q?.decimals ?? (item.board === "ETF" ? 3 : 2);
            const isSelected = item.symbol === selectedSymbol;
            const isGlowing = (glowSymbols[item.symbol] || 0) > now;
            const holdGainPct = h && h.cost_price > 0 && price > 0 ? ((price - h.cost_price) / h.cost_price) * 100 : null;
            const holdPnl = h && price > 0 ? (price - h.cost_price) * h.shares : null;
            const todayPnl = h && price > 0 ? (price - (prev > 0 ? prev : price)) * h.shares : null;
            const weightPct = h && totalValue > 0 && price > 0 ? ((price * h.shares) / totalValue) * 100 : null;

            return (
              <div
                key={item.symbol}
                draggable={canDrag}
                onDragStart={() => setDragSrc(item.symbol)}
                onDragOver={(e) => {
                  if (canDrag) {
                    e.preventDefault();
                    setDragOver(item.symbol);
                  }
                }}
                onDragLeave={() => {
                  if (dragOver === item.symbol) setDragOver(null);
                }}
                onDrop={() => handleDropOnCard(item.symbol)}
                onDragEnd={() => {
                  setDragSrc(null);
                  setDragOver(null);
                }}
                className={`prism-pod ${isSelected ? "selected" : ""} ${isGlowing ? "alert-glow" : ""} ${
                  dragOver === item.symbol && dragSrc !== item.symbol ? "drag-over" : ""
                }`}
                onClick={() => onSelectSymbol(item.symbol)}
              >
                <button
                  className="pod-remove-btn"
                  title="移出自选"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveSymbol(item.symbol);
                  }}
                >
                  ×
                </button>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, paddingRight: 16 }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 750 }}>{q?.name || item.name}</div>
                    <div className="num muted" style={{ fontSize: 11 }}>
                      {item.code} · <span className="board-tag">{item.board}</span>
                      {weightPct !== null && (
                        <>
                          {" "}
                          · 仓{privacyMask ? "••" : `${weightPct.toFixed(0)}%`}
                        </>
                      )}
                    </div>
                  </div>
                  <span className={`prism-pill num ${cls}`}>{signNum(pct, 2)}%</span>
                </div>

                <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 8 }}>
                  <div className={`num ${cls}`} style={{ fontSize: 21, fontWeight: 800, lineHeight: 1.1 }}>
                    {price > 0 ? price.toFixed(dec) : "--"}
                  </div>
                  <Sparkline
                    series={q?.sparkline || [prev, price]}
                    prevClose={prev}
                    width={82}
                    height={30}
                    isUp={isUp}
                  />
                </div>

                <div
                  className="num muted"
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    paddingTop: 6,
                    borderTop: "1px solid var(--border-soft)",
                    fontSize: 11,
                  }}
                >
                  <span>
                    {todayPnl !== null ? (
                      <>
                        今{" "}
                        <strong className={todayPnl >= 0 ? "up" : "down"}>
                          {formatCurrency(todayPnl, privacyMask)}
                        </strong>
                      </>
                    ) : (
                      <>
                        主力{" "}
                        {q?.capital_flow.available ? (
                          <strong className={q.capital_flow.main_net_inflow >= 0 ? "up" : "down"}>
                            {formatFlowYuan(q.capital_flow.main_net_inflow)}
                          </strong>
                        ) : (
                          <span>降级</span>
                        )}
                      </>
                    )}
                  </span>
                  <span>
                    {holdGainPct !== null && holdPnl !== null ? (
                      <>
                        总{" "}
                        <strong className={holdGainPct >= 0 ? "up" : "down"}>
                          {signNum(holdGainPct, 2)}% ({formatCurrency(holdPnl, privacyMask)})
                        </strong>
                      </>
                    ) : (
                      <>量比 {(q?.vol_ratio ?? 1).toFixed(2)}</>
                    )}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
