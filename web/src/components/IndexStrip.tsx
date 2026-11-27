import type { StockQuote } from "../types";
import { signNum } from "../utils";
import { Sparkline } from "./Sparkline";

interface IndexStripProps {
  indices: StockQuote[];
}

export function IndexStrip({ indices }: IndexStripProps) {
  if (indices.length === 0) return null;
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
    </section>
  );
}
