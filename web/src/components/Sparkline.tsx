import { useId } from "react";

interface SparklineProps {
  series: number[];
  prevClose: number;
  width?: number;
  height?: number;
  isUp: boolean;
}

export function Sparkline({ series, prevClose, width = 84, height = 32, isUp }: SparklineProps) {
  const gradId = useId();
  const data = series.length >= 2 ? series : [prevClose, prevClose];
  const min = Math.min(...data, prevClose);
  const max = Math.max(...data, prevClose);
  const span = Math.max(max - min, prevClose * 0.002, 0.001);
  const useFullDayScale = data.length >= 3;
  const maxSlots = useFullDayScale ? Math.max(240, data.length - 1) : Math.max(1, data.length - 1);

  const coords = data.map((v, i) => {
    const x = (i / maxSlots) * width;
    const y = height - ((v - min) / span) * (height - 6) - 3;
    return { x, y };
  });

  const pts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const last = coords[coords.length - 1];
  const areaPts = `0,${height} ${pts} ${last.x.toFixed(1)},${height}`;
  const baseY = (height - ((prevClose - min) / span) * (height - 6) - 3).toFixed(1);
  const stroke = isUp ? "var(--up)" : "var(--down)";
  const hex = isUp ? "#E53945" : "#0FA37F";

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={hex} stopOpacity="0.22" />
          <stop offset="100%" stopColor={hex} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <line
        x1="0"
        y1={baseY}
        x2={width}
        y2={baseY}
        stroke="var(--ink-3)"
        strokeWidth="1"
        strokeDasharray="2 2"
        opacity="0.45"
      />
      <polygon points={areaPts} fill={`url(#${gradId})`} />
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        points={pts}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {useFullDayScale && (
        <circle cx={last.x.toFixed(1)} cy={last.y.toFixed(1)} r="2.2" fill={stroke} />
      )}
    </svg>
  );
}
