import type { Holding, StockQuote, WatchlistItem } from "../types";
import { formatCurrency, formatFlowYuan, signNum } from "../utils";
import { Sparkline } from "./Sparkline";

interface WatchlistPanelProps {
  watchlist: WatchlistItem[];
  quotes: StockQuote[];
  holdings: Holding[];
  selectedSymbol: string;
  groupFilter: string;
  searchText: string;
  privacyMask: boolean;
  glowSymbols: Record<string, number>;
  onChangeGroup: (group: string) => void;
  onChangeSearch: (q: string) => void;
  onSelectSymbol: (symbol: string) => void;
  onRemoveSymbol: (symbol: string) => void;
}

export function WatchlistPanel(props: WatchlistPanelProps) {
  const {
    watchlist,
    quotes,
    holdings,
    selectedSymbol,
    groupFilter,
    searchText,
    privacyMask,
    glowSymbols,
    onChangeGroup,
    onChangeSearch,
    onSelectSymbol,
    onRemoveSymbol,
  } = props;

  const quoteMap = new Map(quotes.map((q) => [q.symbol, q]));
  const holdingMap = new Map(holdings.map((h) => [h.symbol, h]));

  let totalValue = 0;
  let totalPnl = 0;
  holdings.forEach((h) => {
    const q = quoteMap.get(h.symbol);
    if (q) {
      totalValue += q.price * h.shares;
      totalPnl += (q.price - h.cost_price) * h.shares;
    }
  });

  const query = searchText.trim().toLowerCase();
  const filtered = watchlist.filter((item) => {
    const isHeld = holdingMap.has(item.symbol);
    if (groupFilter === "holding" && !isHeld) return false;
    if (groupFilter === "watch" && item.group_name !== "watch") return false;
    if (groupFilter === "etf" && item.board !== "ETF") return false;
    if (query) {
      const q = quoteMap.get(item.symbol);
      const name = (q?.name || item.name).toLowerCase();
      if (!item.code.includes(query) && !item.symbol.includes(query) && !name.includes(query)) {
        return false;
      }
    }
    return true;
  });

  const now = Date.now();

  return (
    <div className="panel glass-surface">
      <div className="panel-header">
        <div className="panel-title">
          <span>自选与持仓浮舱</span>
          <span className="num muted" style={{ fontSize: 11.5, fontWeight: 500 }}>
            {filtered.length} 标的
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
            持仓市值 <strong>{privacyMask ? "••••" : `¥${Math.round(totalValue).toLocaleString("zh-CN")}`}</strong>
          </span>
          <span>
            总浮盈亏{" "}
            <strong className={totalPnl >= 0 ? "up" : "down"}>
              {formatCurrency(totalPnl, privacyMask)}
            </strong>
          </span>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="muted" style={{ padding: 32, textAlign: "center" }}>
          暂无符合条件的标的，可点击顶部「＋ 添加自选」导入
        </div>
      ) : (
        <div className="prism-grid">
          {filtered.map((item) => {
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

            return (
              <div
                key={item.symbol}
                className={`prism-pod ${isSelected ? "selected" : ""} ${isGlowing ? "alert-glow" : ""}`}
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
                    主力{" "}
                    {q?.capital_flow.available ? (
                      <strong className={q.capital_flow.main_net_inflow >= 0 ? "up" : "down"}>
                        {formatFlowYuan(q.capital_flow.main_net_inflow)}
                      </strong>
                    ) : (
                      <span>降级</span>
                    )}
                  </span>
                  <span>
                    {holdGainPct !== null && holdPnl !== null ? (
                      <>
                        浮盈{" "}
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
