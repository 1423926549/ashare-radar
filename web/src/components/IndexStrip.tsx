import type { MarketBreadth, StockQuote } from "../types";
import { signNum } from "../utils";
import { Sparkline } from "./Sparkline";

interface IndexStripProps {
  indices: StockQuote[];
  breadth?: MarketBreadth | null;
}

export function IndexStrip({ indices, breadth }: IndexStripProps) {
  if (indices.length === 0 && !breadth) return null;

  const totalStocks = breadth
    ? Math.max(breadth.up_count + breadth.down_count + breadth.flat_count, 1)
    : 1;
  const upW = breadth ? (breadth.up_count / totalStocks) * 100 : 0;
  const flatW = breadth ? (breadth.flat_count / totalStocks) * 100 : 0;
  const downW = breadth ? (breadth.down_count / totalStocks) * 100 : 0;

  return (
    <section className="index-strip">
      {indices.map((idx) => {
        const isUp = idx.change_amt >= 0;
        const cls = isUp ? "up" : "down";
        return (
          <div className="index-card glass-surface" key={idx.symbol}>
            <div>
              <div className="index-name">
                <span>{idx.name}</span>
                <span className="index-code">{idx.code}</span>
              </div>
              <div className={`index-val num ${cls}`}>{idx.price.toFixed(2)}</div>
              <div className={`index-chg num ${cls}`}>
                {signNum(idx.change_amt, 2)} ({signNum(idx.change_pct, 2)}%)
              </div>
            </div>
            <Sparkline series={idx.sparkline} prevClose={idx.prev_close} width={88} height={36} isUp={isUp} />
          </div>
        );
      })}

      {breadth && (
        <div className="breadth-card glass-surface">
          <div className="breadth-counts num">
            <span className="up">涨 {breadth.up_count}</span>
            <span className="muted">平 {breadth.flat_count}</span>
            <span className="down">跌 {breadth.down_count}</span>
          </div>
          <div className="breadth-bar" title={`上涨 ${breadth.up_count} / 平盘 ${breadth.flat_count} / 下跌 ${breadth.down_count}`}>
            <div className="breadth-seg-up" style={{ width: `${upW.toFixed(1)}%` }} />
            <div className="breadth-seg-flat" style={{ width: `${flatW.toFixed(1)}%` }} />
            <div className="breadth-seg-down" style={{ width: `${downW.toFixed(1)}%` }} />
          </div>
          <div className="breadth-counts num" style={{ fontSize: 11, fontWeight: 600 }}>
            <span>
              涨停 <strong className="up">{breadth.limit_up_count}</strong> · 跌停{" "}
              <strong className="down">{breadth.limit_down_count}</strong>
            </span>
            <span className="muted">
              两市 <strong style={{ color: "var(--ink)" }}>{Math.round(breadth.total_amount_yi).toLocaleString("zh-CN")}亿</strong>
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
