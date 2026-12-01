import { useState } from "react";
import type {
  AlertRule,
  FiveDayPoint,
  Holding,
  IntradayPoint,
  KlinePoint,
  StockQuote,
  WatchlistItem,
} from "../types";
import {
  DIMENSION_LABELS,
  SEVERITY_LABELS,
  TRIGGER_MODE_LABELS,
  formatCurrency,
  formatFlowYuan,
  formatValueMask,
  signNum,
} from "../utils";

export type ChartMode = "intraday" | "5d" | "kline";

interface DetailPanelProps {
  quote?: StockQuote;
  watchlistItem?: WatchlistItem;
  customGroups: string[];
  intraday: IntradayPoint[];
  fiveDay: FiveDayPoint[];
  kline: KlinePoint[];
  chartMode: ChartMode;
  holding?: Holding;
  totalHoldingValue: number;
  rules: AlertRule[];
  privacyMask: boolean;
  onChangeChartMode: (mode: ChartMode) => void;
  onChangeStockGroup: (symbol: string, groupName: string) => Promise<void>;
  onSaveHolding: (symbol: string, cost: number, shares: number, trailingStopPct: number) => Promise<void>;
  onDeleteHolding: (symbol: string) => Promise<void>;
  onToggleRule: (id: string) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onOpenNewRule: (symbol: string) => void;
  onEditRule: (rule: AlertRule) => void;
}

function timeToTradingMinute(hhmm: string): number {
  const parts = hhmm.split(":");
  if (parts.length < 2) return 0;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  const total = h * 60 + m;
  const amStart = 9 * 60 + 30;
  const amEnd = 11 * 60 + 30;
  const pmStart = 13 * 60;
  const pmEnd = 15 * 60;
  if (total <= amStart) return 0;
  if (total <= amEnd) return total - amStart;
  if (total < pmStart) return 120;
  if (total <= pmEnd) return 120 + (total - pmStart);
  return 240;
}

function formatLotsShort(lots: number): string {
  if (lots >= 10000) return `${(lots / 10000).toFixed(1)}万手`;
  return `${Math.round(lots).toLocaleString("zh-CN")}手`;
}

function IntradayChart({
  quote,
  points,
  onHoverPoint,
}: {
  quote: StockQuote;
  points: IntradayPoint[];
  onHoverPoint: (pt: IntradayPoint | null) => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const W = 580;
  const H = 232;
  const padL = 8;
  const padR = 108;
  const padT = 14;
  const priceH = 136;
  const volTop = 160;
  const volH = 44;
  const plotW = W - padL - padR;

  if (points.length === 0) {
    return (
      <div
        className="muted"
        style={{
          height: 204,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 12,
        }}
      >
        正在加载今日分时数据...
      </div>
    );
  }

  const prev = quote.prev_close > 0 ? quote.prev_close : points[0].price;
  const prices = points.map((p) => p.price);
  const avgs = points.map((p) => (p.avg_price > 0 ? p.avg_price : p.price));

  const maxDev =
    Math.max(
      ...prices.map((p) => Math.abs(p - prev)),
      ...avgs.map((a) => Math.abs(a - prev)),
      prev * 0.005
    ) * 1.12;
  const yMax = prev + maxDev;
  const yMin = prev - maxDev;
  const span = Math.max(yMax - yMin, 0.001);
  const maxVol = Math.max(...points.map((p) => p.volume), 1);

  const slots = points.map((p) => timeToTradingMinute(p.time));
  const toXBySlot = (slot: number) => padL + (slot / 240) * plotW;
  const toY = (v: number) => padT + priceH - ((v - yMin) / span) * priceH;

  const coords = points.map((p, i) => ({
    x: toXBySlot(slots[i]),
    y: toY(p.price),
    avgY: toY(avgs[i]),
    volH: (p.volume / maxVol) * volH,
    isBarUp: i === 0 ? p.price >= prev : p.price >= points[i - 1].price,
  }));

  const pricePts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const avgPts = coords.map((c) => `${c.x.toFixed(1)},${c.avgY.toFixed(1)}`).join(" ");
  const firstX = coords[0].x.toFixed(1);
  const lastCoord = coords[coords.length - 1];
  const areaPts = `${firstX},${padT + priceH} ${pricePts} ${lastCoord.x.toFixed(1)},${padT + priceH}`;

  const midY = toY(prev);
  const dec = quote.decimals;
  const maxPct = ((yMax - prev) / prev) * 100;
  const minPct = ((yMin - prev) / prev) * 100;
  const isUp = quote.price >= prev;
  const lineColor = isUp ? "var(--up)" : "var(--down)";
  const barW = Math.max(1.2, (plotW / 240) * 0.72);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    if (svgX < padL || svgX > padL + plotW) {
      setHoverIdx(null);
      onHoverPoint(null);
      return;
    }
    let best = 0;
    let bestDist = Infinity;
    coords.forEach((c, i) => {
      const d = Math.abs(c.x - svgX);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    setHoverIdx(best);
    onHoverPoint(points[best]);
  };

  const handleMouseLeave = () => {
    setHoverIdx(null);
    onHoverPoint(null);
  };

  const hoverCoord = hoverIdx !== null ? coords[hoverIdx] : null;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block", cursor: "crosshair" }}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <defs>
        <linearGradient id="prismIntraArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={isUp ? "#E53945" : "#0FA37F"} stopOpacity="0.24" />
          <stop offset="100%" stopColor={isUp ? "#E53945" : "#0FA37F"} stopOpacity="0.0" />
        </linearGradient>
      </defs>

      {/* Price Gridlines */}
      <line x1={padL} y1={padT} x2={padL + plotW} y2={padT} stroke="var(--border-soft)" strokeWidth="1" />
      <line x1={padL} y1={padT + priceH * 0.25} x2={padL + plotW} y2={padT + priceH * 0.25} stroke="var(--border-soft)" strokeWidth="0.7" strokeDasharray="2 3" />
      <line x1={padL} y1={midY} x2={padL + plotW} y2={midY} stroke="var(--ink-3)" strokeWidth="1" strokeDasharray="4 3" />
      <line x1={padL} y1={padT + priceH * 0.75} x2={padL + plotW} y2={padT + priceH * 0.75} stroke="var(--border-soft)" strokeWidth="0.7" strokeDasharray="2 3" />
      <line x1={padL} y1={padT + priceH} x2={padL + plotW} y2={padT + priceH} stroke="var(--border-soft)" strokeWidth="1" />

      {/* Volume Pane Frame */}
      <line x1={padL} y1={volTop} x2={padL + plotW} y2={volTop} stroke="var(--border-soft)" strokeWidth="0.8" />
      <line x1={padL} y1={volTop + volH} x2={padL + plotW} y2={volTop + volH} stroke="var(--border-soft)" strokeWidth="1" />

      {/* Vertical Trading Time Gridlines */}
      {[0, 0.25, 0.5, 0.75, 1].map((frac, idx) => {
        const vx = padL + plotW * frac;
        return (
          <line
            key={idx}
            x1={vx}
            y1={padT}
            x2={vx}
            y2={volTop + volH}
            stroke={frac === 0.5 ? "var(--ink-3)" : "var(--border-soft)"}
            strokeWidth={frac === 0.5 ? "0.9" : "0.7"}
            strokeDasharray={frac === 0 || frac === 1 ? undefined : "2 3"}
            opacity={frac === 0.5 ? 0.5 : 0.75}
          />
        );
      })}

      {/* Volume Bars */}
      {coords.map((c, idx) => (
        <rect
          key={idx}
          x={(c.x - barW / 2).toFixed(1)}
          y={(volTop + volH - c.volH).toFixed(1)}
          width={barW.toFixed(1)}
          height={Math.max(c.volH, 0.6).toFixed(1)}
          fill={c.isBarUp ? "var(--up)" : "var(--down)"}
          opacity="0.75"
        />
      ))}

      {/* Area, VWAP & Price Line */}
      <polygon points={areaPts} fill="url(#prismIntraArea)" />
      <polyline points={avgPts} fill="none" stroke="var(--warn)" strokeWidth="1.35" strokeDasharray="3 2" />
      <polyline points={pricePts} fill="none" stroke={lineColor} strokeWidth="2" strokeLinejoin="round" />

      <circle cx={lastCoord.x.toFixed(1)} cy={lastCoord.y.toFixed(1)} r="3.6" fill={lineColor} stroke="#fff" strokeWidth="1.5" />

      {hoverCoord && (
        <>
          <line x1={hoverCoord.x} y1={padT} x2={hoverCoord.x} y2={volTop + volH} stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 2" />
          <line x1={padL} y1={hoverCoord.y} x2={padL + plotW} y2={hoverCoord.y} stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 2" />
          <circle cx={hoverCoord.x} cy={hoverCoord.y} r="4" fill="var(--accent)" stroke="#fff" strokeWidth="1.5" />
        </>
      )}

      {/* Right Y-Axis Labels */}
      <text x={padL + plotW + 6} y={padT + 8} fill="var(--up)" fontSize="10" fontFamily="var(--font-mono)">
        {yMax.toFixed(dec)} ({signNum(maxPct, 2)}%)
      </text>
      <text x={padL + plotW + 6} y={midY + 3} fill="var(--ink-2)" fontSize="10" fontFamily="var(--font-mono)">
        昨收 {prev.toFixed(dec)}
      </text>
      <text x={padL + plotW + 6} y={padT + priceH} fill="var(--down)" fontSize="10" fontFamily="var(--font-mono)">
        {yMin.toFixed(dec)} ({signNum(minPct, 2)}%)
      </text>
      <text x={padL + plotW + 6} y={volTop + 10} fill="var(--ink-3)" fontSize="9.5" fontFamily="var(--font-mono)">
        量 {formatLotsShort(maxVol)}
      </text>

      {/* Bottom X-Axis Labels */}
      <text x={padL} y={H - 5} fill="var(--ink-3)" fontSize="10" fontFamily="var(--font-mono)">09:30</text>
      <text x={padL + plotW * 0.25} y={H - 5} fill="var(--ink-3)" fontSize="10" fontFamily="var(--font-mono)" textAnchor="middle">10:30</text>
      <text x={padL + plotW * 0.5} y={H - 5} fill="var(--ink-2)" fontSize="10" fontFamily="var(--font-mono)" textAnchor="middle">11:30 / 13:00</text>
      <text x={padL + plotW * 0.75} y={H - 5} fill="var(--ink-3)" fontSize="10" fontFamily="var(--font-mono)" textAnchor="middle">14:00</text>
      <text x={padL + plotW} y={H - 5} fill="var(--ink-3)" fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">15:00</text>
    </svg>
  );
}

function FiveDayChart({
  quote,
  points,
  onHoverPoint,
}: {
  quote: StockQuote;
  points: FiveDayPoint[];
  onHoverPoint: (pt: FiveDayPoint | null) => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const W = 580;
  const H = 232;
  const padL = 8;
  const padR = 108;
  const padT = 14;
  const priceH = 136;
  const volTop = 160;
  const volH = 44;
  const plotW = W - padL - padR;

  if (points.length === 0) {
    return (
      <div className="muted" style={{ height: 204, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12 }}>
        正在加载 5 日分时数据...
      </div>
    );
  }

  const basePrev = points[0].prev_close > 0 ? points[0].prev_close : points[0].price;
  const minP = Math.min(...points.map((p) => p.price), ...points.map((p) => p.avg_price));
  const maxP = Math.max(...points.map((p) => p.price), ...points.map((p) => p.avg_price));
  const padVal = Math.max((maxP - minP) * 0.08, basePrev * 0.004);
  const yMax = maxP + padVal;
  const yMin = minP - padVal;
  const span = Math.max(yMax - yMin, 0.001);
  const maxVol = Math.max(...points.map((p) => p.volume), 1);

  const toX = (i: number) => padL + (points.length > 1 ? (i / (points.length - 1)) * plotW : plotW / 2);
  const toY = (v: number) => padT + priceH - ((v - yMin) / span) * priceH;

  const coords = points.map((p, i) => ({
    x: toX(i),
    y: toY(p.price),
    avgY: toY(p.avg_price > 0 ? p.avg_price : p.price),
    volH: (p.volume / maxVol) * volH,
    isBarUp: i === 0 ? p.price >= p.prev_close : p.price >= points[i - 1].price,
  }));

  const pricePts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const avgPts = coords.map((c) => `${c.x.toFixed(1)},${c.avgY.toFixed(1)}`).join(" ");
  const lastCoord = coords[coords.length - 1];
  const areaPts = `${coords[0].x.toFixed(1)},${padT + priceH} ${pricePts} ${lastCoord.x.toFixed(1)},${padT + priceH}`;

  const dayStarts: { idx: number; date: string }[] = [];
  points.forEach((p, idx) => {
    if (idx === 0 || p.date !== points[idx - 1].date) {
      dayStarts.push({ idx, date: p.date });
    }
  });

  const dec = quote.decimals;
  const isUp = points[points.length - 1].price >= basePrev;
  const lineColor = isUp ? "var(--up)" : "var(--down)";
  const barW = Math.max(1.0, (plotW / Math.max(points.length, 1)) * 0.72);
  const baseY = toY(basePrev);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    if (svgX < padL || svgX > padL + plotW) {
      setHoverIdx(null);
      onHoverPoint(null);
      return;
    }
    const idx = Math.min(points.length - 1, Math.max(0, Math.round(((svgX - padL) / plotW) * (points.length - 1))));
    setHoverIdx(idx);
    onHoverPoint(points[idx]);
  };

  const hoverCoord = hoverIdx !== null ? coords[hoverIdx] : null;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block", cursor: "crosshair" }}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => {
        setHoverIdx(null);
        onHoverPoint(null);
      }}
    >
      <defs>
        <linearGradient id="prism5dArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={isUp ? "#E53945" : "#0FA37F"} stopOpacity="0.22" />
          <stop offset="100%" stopColor={isUp ? "#E53945" : "#0FA37F"} stopOpacity="0.0" />
        </linearGradient>
      </defs>

      <line x1={padL} y1={padT} x2={padL + plotW} y2={padT} stroke="var(--border-soft)" strokeWidth="1" />
      <line x1={padL} y1={padT + priceH} x2={padL + plotW} y2={padT + priceH} stroke="var(--border-soft)" strokeWidth="1" />
      {baseY >= padT && baseY <= padT + priceH && (
        <line x1={padL} y1={baseY} x2={padL + plotW} y2={baseY} stroke="var(--ink-3)" strokeWidth="0.9" strokeDasharray="4 3" />
      )}
      <line x1={padL} y1={volTop} x2={padL + plotW} y2={volTop} stroke="var(--border-soft)" strokeWidth="0.8" />
      <line x1={padL} y1={volTop + volH} x2={padL + plotW} y2={volTop + volH} stroke="var(--border-soft)" strokeWidth="1" />

      {dayStarts.map((ds, i) => {
        const vx = toX(ds.idx);
        const nextIdx = i + 1 < dayStarts.length ? dayStarts[i + 1].idx : points.length;
        const centerX = (vx + toX(nextIdx - 1)) / 2;
        return (
          <g key={ds.date + ds.idx}>
            <line x1={vx} y1={padT} x2={vx} y2={volTop + volH} stroke="var(--border-soft)" strokeWidth="0.9" strokeDasharray="3 3" />
            <text x={centerX} y={H - 5} fill="var(--ink-3)" fontSize="10" fontFamily="var(--font-mono)" textAnchor="middle">
              {ds.date}
            </text>
          </g>
        );
      })}

      {coords.map((c, idx) => (
        <rect
          key={idx}
          x={(c.x - barW / 2).toFixed(1)}
          y={(volTop + volH - c.volH).toFixed(1)}
          width={barW.toFixed(1)}
          height={Math.max(c.volH, 0.6).toFixed(1)}
          fill={c.isBarUp ? "var(--up)" : "var(--down)"}
          opacity="0.72"
        />
      ))}

      <polygon points={areaPts} fill="url(#prism5dArea)" />
      <polyline points={avgPts} fill="none" stroke="var(--warn)" strokeWidth="1.2" strokeDasharray="3 2" />
      <polyline points={pricePts} fill="none" stroke={lineColor} strokeWidth="1.8" strokeLinejoin="round" />

      {hoverCoord && (
        <>
          <line x1={hoverCoord.x} y1={padT} x2={hoverCoord.x} y2={volTop + volH} stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 2" />
          <line x1={padL} y1={hoverCoord.y} x2={padL + plotW} y2={hoverCoord.y} stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 2" />
          <circle cx={hoverCoord.x} cy={hoverCoord.y} r="3.8" fill="var(--accent)" stroke="#fff" strokeWidth="1.4" />
        </>
      )}

      <text x={padL + plotW + 6} y={padT + 8} fill="var(--up)" fontSize="10" fontFamily="var(--font-mono)">
        {yMax.toFixed(dec)} ({signNum(((yMax - basePrev) / basePrev) * 100, 2)}%)
      </text>
      <text x={padL + plotW + 6} y={padT + priceH} fill="var(--down)" fontSize="10" fontFamily="var(--font-mono)">
        {yMin.toFixed(dec)} ({signNum(((yMin - basePrev) / basePrev) * 100, 2)}%)
      </text>
      <text x={padL + plotW + 6} y={volTop + 10} fill="var(--ink-3)" fontSize="9.5" fontFamily="var(--font-mono)">
        量 {formatLotsShort(maxVol)}
      </text>
    </svg>
  );
}

function DailyKlineChart({
  quote,
  bars,
  onHoverBar,
}: {
  quote: StockQuote;
  bars: KlinePoint[];
  onHoverBar: (bar: KlinePoint | null, prevClose?: number) => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const W = 580;
  const H = 232;
  const padL = 8;
  const padR = 108;
  const padT = 14;
  const priceH = 136;
  const volTop = 160;
  const volH = 44;
  const plotW = W - padL - padR;

  if (bars.length === 0) {
    return (
      <div className="muted" style={{ height: 204, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12 }}>
        正在加载日K线数据...
      </div>
    );
  }

  const calcMa = (period: number) =>
    bars.map((_, idx) => {
      if (idx + 1 < period) return null;
      let sum = 0;
      for (let j = idx - period + 1; j <= idx; j++) sum += bars[j].close;
      return sum / period;
    });

  const ma5 = calcMa(5);
  const ma10 = calcMa(10);
  const ma20 = calcMa(20);

  const minLow = Math.min(...bars.map((b) => b.low));
  const maxHigh = Math.max(...bars.map((b) => b.high));
  const padVal = Math.max((maxHigh - minLow) * 0.06, maxHigh * 0.005);
  const yMax = maxHigh + padVal;
  const yMin = minLow - padVal;
  const span = Math.max(yMax - yMin, 0.001);
  const maxVol = Math.max(...bars.map((b) => b.volume), 1);

  const step = plotW / bars.length;
  const candleW = Math.max(2.2, Math.min(10, step * 0.66));
  const toX = (i: number) => padL + step * (i + 0.5);
  const toY = (v: number) => padT + priceH - ((v - yMin) / span) * priceH;

  const maPath = (arr: (number | null)[]) =>
    arr
      .map((v, i) => (v !== null ? `${toX(i).toFixed(1)},${toY(v).toFixed(1)}` : null))
      .filter(Boolean)
      .join(" ");

  const dec = quote.decimals;

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    if (svgX < padL || svgX > padL + plotW) {
      setHoverIdx(null);
      onHoverBar(null);
      return;
    }
    const idx = Math.min(bars.length - 1, Math.max(0, Math.floor((svgX - padL) / step)));
    setHoverIdx(idx);
    onHoverBar(bars[idx], idx > 0 ? bars[idx - 1].close : bars[idx].open);
  };

  const labelIndices = [0, Math.floor(bars.length / 2), bars.length - 1].filter(
    (v, i, a) => v >= 0 && a.indexOf(v) === i
  );

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block", cursor: "crosshair" }}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => {
        setHoverIdx(null);
        onHoverBar(null);
      }}
    >
      <line x1={padL} y1={padT} x2={padL + plotW} y2={padT} stroke="var(--border-soft)" strokeWidth="1" />
      <line x1={padL} y1={padT + priceH * 0.5} x2={padL + plotW} y2={padT + priceH * 0.5} stroke="var(--border-soft)" strokeWidth="0.7" strokeDasharray="3 3" />
      <line x1={padL} y1={padT + priceH} x2={padL + plotW} y2={padT + priceH} stroke="var(--border-soft)" strokeWidth="1" />
      <line x1={padL} y1={volTop} x2={padL + plotW} y2={volTop} stroke="var(--border-soft)" strokeWidth="0.8" />
      <line x1={padL} y1={volTop + volH} x2={padL + plotW} y2={volTop + volH} stroke="var(--border-soft)" strokeWidth="1" />

      {bars.map((b, i) => {
        const x = toX(i);
        const isRed = b.close >= b.open;
        const color = isRed ? "var(--up)" : "var(--down)";
        const yOpen = toY(b.open);
        const yClose = toY(b.close);
        const yHigh = toY(b.high);
        const yLow = toY(b.low);
        const bodyTop = Math.min(yOpen, yClose);
        const bodyH = Math.max(Math.abs(yClose - yOpen), 1.4);
        const vh = (b.volume / maxVol) * volH;
        return (
          <g key={b.date}>
            <line x1={x} y1={yHigh} x2={x} y2={yLow} stroke={color} strokeWidth="1.1" />
            <rect
              x={x - candleW / 2}
              y={bodyTop}
              width={candleW}
              height={bodyH}
              fill={color}
            />
            <rect
              x={x - candleW / 2}
              y={volTop + volH - vh}
              width={candleW}
              height={Math.max(vh, 0.8)}
              fill={color}
              opacity="0.78"
            />
          </g>
        );
      })}

      <polyline points={maPath(ma5)} fill="none" stroke="#F59E0B" strokeWidth="1.2" />
      <polyline points={maPath(ma10)} fill="none" stroke="#3B82F6" strokeWidth="1.2" />
      <polyline points={maPath(ma20)} fill="none" stroke="#A855F7" strokeWidth="1.2" />

      {hoverIdx !== null && (
        <>
          <line x1={toX(hoverIdx)} y1={padT} x2={toX(hoverIdx)} y2={volTop + volH} stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 2" />
          <line x1={padL} y1={toY(bars[hoverIdx].close)} x2={padL + plotW} y2={toY(bars[hoverIdx].close)} stroke="var(--accent)" strokeWidth="1" strokeDasharray="2 2" />
        </>
      )}

      <text x={padL + plotW + 6} y={padT + 8} fill="var(--up)" fontSize="10" fontFamily="var(--font-mono)">
        {yMax.toFixed(dec)}
      </text>
      <text x={padL + plotW + 6} y={padT + priceH * 0.5 + 3} fill="var(--ink-2)" fontSize="10" fontFamily="var(--font-mono)">
        {((yMax + yMin) / 2).toFixed(dec)}
      </text>
      <text x={padL + plotW + 6} y={padT + priceH} fill="var(--down)" fontSize="10" fontFamily="var(--font-mono)">
        {yMin.toFixed(dec)}
      </text>
      <text x={padL + plotW + 6} y={volTop + 10} fill="var(--ink-3)" fontSize="9.5" fontFamily="var(--font-mono)">
        量 {formatLotsShort(maxVol)}
      </text>

      {labelIndices.map((idx, i) => (
        <text
          key={idx}
          x={toX(idx)}
          y={H - 5}
          fill="var(--ink-3)"
          fontSize="10"
          fontFamily="var(--font-mono)"
          textAnchor={i === 0 ? "start" : i === labelIndices.length - 1 ? "end" : "middle"}
        >
          {bars[idx].date}
        </text>
      ))}
    </svg>
  );
}

export function DetailPanel(props: DetailPanelProps) {
  const {
    quote,
    watchlistItem,
    customGroups,
    intraday,
    fiveDay,
    kline,
    chartMode,
    holding,
    totalHoldingValue,
    rules,
    privacyMask,
    onChangeChartMode,
    onChangeStockGroup,
    onSaveHolding,
    onDeleteHolding,
    onToggleRule,
    onDeleteRule,
    onOpenNewRule,
    onEditRule,
  } = props;

  const [editingHolding, setEditingHolding] = useState(false);
  const [costInput, setCostInput] = useState("");
  const [sharesInput, setSharesInput] = useState("");
  const [stopInput, setStopInput] = useState("2.5");
  const [hoverPoint, setHoverPoint] = useState<IntradayPoint | null>(null);
  const [hoverFive, setHoverFive] = useState<FiveDayPoint | null>(null);
  const [hoverKline, setHoverKline] = useState<{ bar: KlinePoint; prevClose: number } | null>(null);

  if (!quote) {
    return (
      <div className="panel glass-surface">
        <div className="panel-header">
          <div className="panel-title">单股透视与风控面板</div>
        </div>
        <div className="muted" style={{ padding: 48, textAlign: "center" }}>
          请在左侧选择一个自选标的查看分时、日K、五档盘口与告警规则
        </div>
      </div>
    );
  }

  const isUp = quote.change_pct >= 0;
  const cls = isUp ? "up" : "down";
  const dec = quote.decimals;
  const maxObVol = Math.max(
    ...quote.order_book.asks.map((a) => a.volume),
    ...quote.order_book.bids.map((b) => b.volume),
    1
  );
  const flowTotalAbs = Math.max(
    Math.abs(quote.capital_flow.super_net_inflow) + Math.abs(quote.capital_flow.big_net_inflow),
    1
  );

  const prevCloseBase = quote.prev_close > 0 ? quote.prev_close : quote.price;
  const holdGainPct = holding && holding.cost_price > 0 ? ((quote.price - holding.cost_price) / holding.cost_price) * 100 : 0;
  const holdPnl = holding ? (quote.price - holding.cost_price) * holding.shares : 0;
  const todayPnl = holding ? (quote.price - prevCloseBase) * holding.shares : 0;
  const todayPct = prevCloseBase > 0 ? ((quote.price - prevCloseBase) / prevCloseBase) * 100 : 0;
  const weightPct = holding && totalHoldingValue > 0 ? ((quote.price * holding.shares) / totalHoldingValue) * 100 : 0;
  const peak = holding ? Math.max(holding.peak_gain_pct, holdGainPct) : 0;
  const drawdown = holding ? Math.max(0, peak - holdGainPct) : 0;

  const startEditHolding = () => {
    setCostInput(holding ? String(holding.cost_price) : quote.price.toFixed(dec));
    setSharesInput(holding ? String(holding.shares) : "100");
    setStopInput(holding ? String(holding.trailing_stop_pct) : "2.5");
    setEditingHolding(true);
  };

  const submitHolding = async () => {
    const c = Number(costInput);
    const s = Number(sharesInput);
    const st = Number(stopInput);
    if (c > 0 && s > 0 && st > 0) {
      await onSaveHolding(quote.symbol, c, s, st);
      setEditingHolding(false);
    }
  };

  return (
    <div className="panel glass-surface">
      <div className="panel-header">
        <div className="panel-title">单股透视与风控面板</div>
        <span className="muted num" style={{ fontSize: 11 }}>
          数据源: {quote.source} · 更新 {quote.updated_at}
        </span>
      </div>

      <div className="detail-body">
        <div className="detail-hero">
          <div>
            <div className="detail-title" style={{ flexWrap: "wrap" }}>
              <span>{quote.name}</span>
              <span className="num muted" style={{ fontSize: 14, fontWeight: 600 }}>
                {quote.code}
              </span>
              <span className="board-tag">{quote.board}</span>
              {watchlistItem && (
                <select
                  value={watchlistItem.group_name}
                  onChange={(e) => onChangeStockGroup(quote.symbol, e.target.value)}
                  title="切换该标的所属分组"
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: "2px 8px",
                    borderRadius: 999,
                    border: "1px solid var(--border-soft)",
                    background: "var(--surface-2)",
                    color: "var(--ink-2)",
                  }}
                >
                  <option value="watch">自选观察</option>
                  <option value="holding">持仓</option>
                  <option value="etf">ETF</option>
                  {customGroups.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
              昨收 <span className="num">{quote.prev_close.toFixed(dec)}</span> · 最高{" "}
              <span className="num up">{quote.high.toFixed(dec)}</span> · 最低{" "}
              <span className="num down">{quote.low.toFixed(dec)}</span>
            </div>
          </div>

          <div className={`num ${cls}`}>
            <div className="detail-price">{quote.price.toFixed(dec)}</div>
            <div style={{ fontSize: 12.5, fontWeight: 700, textAlign: "right" }}>
              {signNum(quote.change_amt, dec)} ({signNum(quote.change_pct, 2)}%)
            </div>
          </div>
        </div>

        <div className="metrics-row num">
          <div className="metric-cell">
            <div className="metric-k">换手率</div>
            <div className="metric-v">{quote.turnover_rate.toFixed(2)}%</div>
          </div>
          <div className="metric-cell">
            <div className="metric-k">量比</div>
            <div className={`metric-v ${quote.vol_ratio >= 2 ? "warn" : ""}`}>{quote.vol_ratio.toFixed(2)}</div>
          </div>
          <div className="metric-cell">
            <div className="metric-k">主力净流入</div>
            <div className={`metric-v ${quote.capital_flow.available ? (quote.capital_flow.main_net_inflow >= 0 ? "up" : "down") : "muted"}`}>
              {quote.capital_flow.available ? formatFlowYuan(quote.capital_flow.main_net_inflow) : "降级不可用"}
            </div>
          </div>
          <div className="metric-cell">
            <div className="metric-k">启用规则</div>
            <div className="metric-v">
              {rules.filter((r) => r.enabled).length} / {rules.length}
            </div>
          </div>
        </div>

        <div className="sub-box">
          <div className="sub-title" style={{ flexWrap: "nowrap", gap: 8 }}>
            <div className="chart-mode-tabs">
              {(
                [
                  ["intraday", "今日分时"],
                  ["5d", "5日分时"],
                  ["kline", "日K线"],
                ] as [ChartMode, string][]
              ).map(([m, label]) => (
                <button
                  key={m}
                  className={`tab-btn ${chartMode === m ? "active" : ""}`}
                  onClick={() => onChangeChartMode(m)}
                >
                  {label}
                </button>
              ))}
            </div>

            {chartMode === "kline" ? (
              <div style={{ display: "flex", gap: 8, fontSize: 10.5, fontWeight: 600, whiteSpace: "nowrap" }} className="num">
                <span style={{ color: "#F59E0B" }}>MA5</span>
                <span style={{ color: "#3B82F6" }}>MA10</span>
                <span style={{ color: "#A855F7" }}>MA20</span>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 10, fontSize: 11, fontWeight: 500, whiteSpace: "nowrap" }}>
                <span>
                  <i style={{ display: "inline-block", width: 10, height: 2, background: isUp ? "var(--up)" : "var(--down)", marginRight: 4, verticalAlign: "middle" }} />
                  现价
                </span>
                <span>
                  <i style={{ display: "inline-block", width: 10, height: 2, background: "var(--warn)", marginRight: 4, verticalAlign: "middle" }} />
                  VWAP
                </span>
              </div>
            )}
          </div>

          <div
            className="num muted"
            style={{
              height: 18,
              lineHeight: "18px",
              fontSize: 11,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {(() => {
              if (chartMode === "intraday") {
                const pt = hoverPoint || intraday[intraday.length - 1];
                if (!pt) return "悬停图表查看分时明细";
                return `${pt.time} · 价 ${pt.price.toFixed(dec)} (${signNum(((pt.price - prevCloseBase) / prevCloseBase) * 100, 2)}%) · 均 ${pt.avg_price.toFixed(dec)} · 量 ${formatLotsShort(pt.volume)}`;
              }
              if (chartMode === "5d") {
                const pt = hoverFive || fiveDay[fiveDay.length - 1];
                if (!pt) return "悬停图表查看5日分时明细";
                const base = pt.prev_close || prevCloseBase;
                return `${pt.date} ${pt.time} · 价 ${pt.price.toFixed(dec)} (${signNum(((pt.price - base) / base) * 100, 2)}%) · 量 ${formatLotsShort(pt.volume)}`;
              }
              const lastIdx = kline.length - 1;
              const bar = hoverKline?.bar || (lastIdx >= 0 ? kline[lastIdx] : null);
              if (!bar) return "悬停图表查看日K明细";
              const prevC = hoverKline?.prevClose || (lastIdx > 0 ? kline[lastIdx - 1].close : bar.open);
              return `${bar.date} · 开${bar.open.toFixed(dec)} 收${bar.close.toFixed(dec)} 高${bar.high.toFixed(dec)} 低${bar.low.toFixed(dec)} (${signNum(((bar.close - prevC) / prevC) * 100, 2)}%) · 量 ${formatLotsShort(bar.volume)}`;
            })()}
          </div>

          {chartMode === "intraday" && (
            <IntradayChart quote={quote} points={intraday} onHoverPoint={setHoverPoint} />
          )}
          {chartMode === "5d" && (
            <FiveDayChart quote={quote} points={fiveDay} onHoverPoint={setHoverFive} />
          )}
          {chartMode === "kline" && (
            <DailyKlineChart
              quote={quote}
              bars={kline}
              onHoverBar={(bar, prevClose) =>
                setHoverKline(bar ? { bar, prevClose: prevClose || bar.open } : null)
              }
            />
          )}
        </div>

        <div className="orderbook-flow-grid">
          <div className="sub-box">
            <div className="sub-title">
              <span>五档盘口</span>
              <span className="muted" style={{ fontWeight: 400, fontSize: 10.5 }}>单位: 手</span>
            </div>
            {quote.order_book.asks.length === 0 ? (
              <div className="muted" style={{ fontSize: 11.5, padding: "12px 0" }}>暂无五档盘口数据</div>
            ) : (
              <>
                {quote.order_book.asks.map((a) => (
                  <div className="ob-row num" key={a.level}>
                    <span className="muted">{a.level}</span>
                    <span className="down">{a.price.toFixed(dec)}</span>
                    <div className="ob-vol-wrap">
                      <div className="ob-bar ask" style={{ width: `${Math.round((a.volume / maxObVol) * 100)}%` }} />
                      {a.anomaly_tag && <span className="ob-tag pressure">{a.anomaly_tag}</span>}
                      <span style={{ position: "relative", zIndex: 1 }}>{a.volume.toLocaleString("zh-CN")}</span>
                    </div>
                  </div>
                ))}
                <div className="ob-divider" />
                {quote.order_book.bids.map((b) => (
                  <div className="ob-row num" key={b.level}>
                    <span className="muted">{b.level}</span>
                    <span className="up">{b.price.toFixed(dec)}</span>
                    <div className="ob-vol-wrap">
                      <div className="ob-bar bid" style={{ width: `${Math.round((b.volume / maxObVol) * 100)}%` }} />
                      {b.anomaly_tag && <span className="ob-tag support">{b.anomaly_tag}</span>}
                      <span style={{ position: "relative", zIndex: 1 }}>{b.volume.toLocaleString("zh-CN")}</span>
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>

          <div className="sub-box">
            <div className="sub-title">
              <span>主力资金流向</span>
              {quote.capital_flow.available && (
                <span className={`num ${quote.capital_flow.main_net_inflow >= 0 ? "up" : "down"}`}>
                  {formatFlowYuan(quote.capital_flow.main_net_inflow)}
                </span>
              )}
            </div>
            {quote.capital_flow.available ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 9 }} className="num">
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, marginBottom: 3 }}>
                    <span>超大单净额</span>
                    <span className={quote.capital_flow.super_net_inflow >= 0 ? "up" : "down"}>
                      {formatFlowYuan(quote.capital_flow.super_net_inflow)}
                    </span>
                  </div>
                  <div className="flow-mini-track">
                    <div
                      style={{
                        height: "100%",
                        width: `${Math.min(100, (Math.abs(quote.capital_flow.super_net_inflow) / flowTotalAbs) * 100)}%`,
                        background: quote.capital_flow.super_net_inflow >= 0 ? "var(--up)" : "var(--down)",
                      }}
                    />
                  </div>
                </div>
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, marginBottom: 3 }}>
                    <span>大单净额</span>
                    <span className={quote.capital_flow.big_net_inflow >= 0 ? "up" : "down"}>
                      {formatFlowYuan(quote.capital_flow.big_net_inflow)}
                    </span>
                  </div>
                  <div className="flow-mini-track">
                    <div
                      style={{
                        height: "100%",
                        width: `${Math.min(100, (Math.abs(quote.capital_flow.big_net_inflow) / flowTotalAbs) * 100)}%`,
                        background: quote.capital_flow.big_net_inflow >= 0 ? "var(--up)" : "var(--down)",
                      }}
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="warn" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
                {quote.capital_flow.note || "当前数据源不支持主力资金细分，价格与五档盘口继续运行。"}
              </div>
            )}
          </div>
        </div>

        {/* Holding & Trailing Stop Risk Section */}
        <div className="sub-box">
          <div className="sub-title">
            <span>持仓成本与移动止盈风控</span>
            <div style={{ display: "flex", gap: 6 }}>
              {holding && !editingHolding && (
                <button className="btn-danger" onClick={() => onDeleteHolding(quote.symbol)}>
                  清仓移除
                </button>
              )}
              {!editingHolding && (
                <button className="tab-btn active" onClick={startEditHolding}>
                  {holding ? "编辑持仓" : "＋ 录入持仓"}
                </button>
              )}
            </div>
          </div>

          {editingHolding ? (
            <div className="form-grid" style={{ marginTop: 4 }}>
              <div className="field">
                <label>成本价 (元)</label>
                <input type="number" step="0.001" value={costInput} onChange={(e) => setCostInput(e.target.value)} />
              </div>
              <div className="field">
                <label>持仓股数</label>
                <input type="number" step="100" value={sharesInput} onChange={(e) => setSharesInput(e.target.value)} />
              </div>
              <div className="field">
                <label>移动止盈回撤线 (%)</label>
                <input type="number" step="0.1" value={stopInput} onChange={(e) => setStopInput(e.target.value)} />
              </div>
              <div className="field" style={{ justifyContent: "flex-end", flexDirection: "row", alignItems: "flex-end", gap: 6 }}>
                <button className="btn-ghost" onClick={() => setEditingHolding(false)}>取消</button>
                <button className="btn-primary" onClick={submitHolding}>保存</button>
              </div>
            </div>
          ) : holding ? (
            <div className="metrics-row num">
              <div>
                <div className="metric-k">成本价 × 股数</div>
                <div className="metric-v">
                  {holding.cost_price.toFixed(dec)} × {formatValueMask(`${holding.shares}股`, privacyMask)}
                </div>
              </div>
              <div>
                <div className="metric-k">今日盈亏</div>
                <div className={`metric-v ${todayPnl >= 0 ? "up" : "down"}`}>
                  {formatCurrency(todayPnl, privacyMask)} ({signNum(todayPct, 2)}%)
                </div>
              </div>
              <div>
                <div className="metric-k">累计浮盈 / 仓位</div>
                <div className={`metric-v ${holdGainPct >= 0 ? "up" : "down"}`}>
                  {signNum(holdGainPct, 2)}% ({formatCurrency(holdPnl, privacyMask)}) · {privacyMask ? "••" : `${weightPct.toFixed(1)}%`}
                </div>
              </div>
              <div>
                <div className="metric-k">峰值回撤 / 止盈线</div>
                <div className={`metric-v ${drawdown >= holding.trailing_stop_pct ? "up" : ""}`}>
                  {drawdown.toFixed(2)}% / {holding.trailing_stop_pct.toFixed(2)}%
                </div>
              </div>
            </div>
          ) : (
            <div className="muted" style={{ fontSize: 11.5 }}>
              未录入持仓。录入成本价与股数后可实时计算今日盈亏、累计浮盈亏及移动止盈回撤告警。
            </div>
          )}
        </div>

        {/* Per-Stock Rules */}
        <div>
          <div className="sub-title" style={{ marginBottom: 7 }}>
            <span>该标的告警规则 ({rules.length})</span>
            <button className="tab-btn active" onClick={() => onOpenNewRule(quote.symbol)}>
              ＋ 新建规则
            </button>
          </div>
          {rules.length === 0 ? (
            <div className="muted" style={{ fontSize: 11.5, padding: "8px 0" }}>
              暂无告警规则，点击「＋ 新建规则」配置价位、量价、持仓风控或资金盘口告警。
            </div>
          ) : (
            <div className="rules-list">
              {rules.map((r) => (
                <div className="rule-item" key={r.id}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span className={`sev-badge sev-${r.severity}`}>{SEVERITY_LABELS[r.severity]}</span>
                      <strong style={{ fontSize: 12.5 }}>{r.name}</strong>
                    </div>
                    <div className="muted num" style={{ fontSize: 11, display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <span>{DIMENSION_LABELS[r.dimension]}</span>
                      <span>·</span>
                      <span>{TRIGGER_MODE_LABELS[r.trigger_mode]}</span>
                      {r.trigger_mode === "cooldown_minutes" && <span>({r.cooldown_minutes}m)</span>}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button className="tab-btn" onClick={() => onEditRule(r)}>编辑</button>
                    <button className="tab-btn" style={{ color: "var(--up)" }} onClick={() => onDeleteRule(r.id)}>删除</button>
                    <button
                      className={`switch ${r.enabled ? "on" : ""}`}
                      onClick={() => onToggleRule(r.id)}
                      aria-label="切换规则状态"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
