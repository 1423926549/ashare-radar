import type { AlertEvent, AlertSeverity, RuleDimension, RuleKind, TriggerMode } from "./types";

export function signNum(val: number, decimals: number): string {
  const fixed = Math.abs(val).toFixed(decimals);
  return (val >= 0 ? "+" : "-") + fixed;
}

export function formatFlowYuan(yuan: number): string {
  const abs = Math.abs(yuan);
  const sign = yuan >= 0 ? "+" : "-";
  if (abs >= 1e8) {
    return `${sign}${(abs / 1e8).toFixed(2)}亿`;
  }
  return `${sign}${Math.round(abs / 1e4)}万`;
}

export function formatCurrency(yuan: number, masked: boolean): string {
  if (masked) return "••••";
  const sign = yuan >= 0 ? "+" : "-";
  return `${sign}¥${Math.abs(Math.round(yuan)).toLocaleString("zh-CN")}`;
}

export function formatValueMask(text: string, masked: boolean): string {
  return masked ? "••••" : text;
}

export const DIMENSION_LABELS: Record<RuleDimension, string> = {
  price_threshold: "价位与涨跌幅",
  volume_price_anomaly: "量价急涨急跌",
  holding_risk: "持仓与风控",
  capital_order_book: "资金与盘口",
};

export const RULE_KIND_META: Record<
  RuleKind,
  { label: string; dimension: RuleDimension; unit: string; needsWindow?: boolean; defaultThreshold: number }
> = {
  price_above: { label: "突破目标价", dimension: "price_threshold", unit: "元", defaultThreshold: 100 },
  price_below: { label: "跌破目标价", dimension: "price_threshold", unit: "元", defaultThreshold: 90 },
  change_pct_above: { label: "日涨幅达到", dimension: "price_threshold", unit: "%", defaultThreshold: 3 },
  change_pct_below: { label: "日跌幅达到", dimension: "price_threshold", unit: "%", defaultThreshold: 3 },
  limit_up: { label: "触及涨停", dimension: "price_threshold", unit: "%(自动)", defaultThreshold: 10 },
  limit_down: { label: "触及跌停", dimension: "price_threshold", unit: "%(自动)", defaultThreshold: 10 },
  limit_open: { label: "涨停开板/炸板", dimension: "price_threshold", unit: "%(自动)", defaultThreshold: 10 },
  vwap_above: { label: "站上分时均价线(VWAP)", dimension: "price_threshold", unit: "自动", defaultThreshold: 0 },
  vwap_below: { label: "跌破分时均价线(VWAP)", dimension: "price_threshold", unit: "自动", defaultThreshold: 0 },
  open_gap_up: { label: "竞价/开盘高开达到", dimension: "price_threshold", unit: "%", defaultThreshold: 3 },
  open_gap_down: { label: "竞价/开盘低开达到", dimension: "price_threshold", unit: "%", defaultThreshold: 3 },
  rapid_surge_pct: { label: "N分钟急涨", dimension: "volume_price_anomaly", unit: "%", needsWindow: true, defaultThreshold: 2 },
  rapid_drop_pct: { label: "N分钟急跌", dimension: "volume_price_anomaly", unit: "%", needsWindow: true, defaultThreshold: 2 },
  vol_ratio_above: { label: "量比突增高于", dimension: "volume_price_anomaly", unit: "倍", defaultThreshold: 2.2 },
  intraday_new_high: { label: "突破当日新高", dimension: "volume_price_anomaly", unit: "自动", defaultThreshold: 0 },
  intraday_new_low: { label: "跌破当日新低", dimension: "volume_price_anomaly", unit: "自动", defaultThreshold: 0 },
  holding_gain_pct_above: { label: "持仓浮盈达到", dimension: "holding_risk", unit: "%", defaultThreshold: 10 },
  holding_loss_pct_below: { label: "持仓浮亏触及", dimension: "holding_risk", unit: "%", defaultThreshold: 5 },
  trailing_stop_drawdown: { label: "移动止盈回撤", dimension: "holding_risk", unit: "%", defaultThreshold: 2.5 },
  main_flow_in_above: { label: "主力净流入高于", dimension: "capital_order_book", unit: "万元", defaultThreshold: 20000 },
  main_flow_out_above: { label: "主力净流出高于", dimension: "capital_order_book", unit: "万元", defaultThreshold: 20000 },
  bid_wall_lots_above: { label: "买一托单大于", dimension: "capital_order_book", unit: "手", defaultThreshold: 3000 },
  ask_wall_lots_above: { label: "卖一压单大于", dimension: "capital_order_book", unit: "手", defaultThreshold: 3000 },
};

export const TRIGGER_MODE_LABELS: Record<TriggerMode, string> = {
  once_per_day: "单日一次",
  cooldown_minutes: "冷却 N 分钟",
  cross_reset: "回落再次穿越",
};

export const SEVERITY_LABELS: Record<AlertSeverity, string> = {
  normal: "普通",
  important: "重要",
  urgent: "紧急",
};

let sharedAudioCtx: AudioContext | null = null;

export function playTieredChime(sev: AlertSeverity, enabled: boolean): void {
  if (!enabled) return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!sharedAudioCtx) sharedAudioCtx = new Ctx();
    if (sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume();
    }
    const notes = sev === "urgent" ? [880, 1174, 1396] : sev === "important" ? [659, 880] : [523];
    notes.forEach((freq, i) => {
      if (!sharedAudioCtx) return;
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = sev === "urgent" ? "triangle" : "sine";
      osc.frequency.value = freq;
      const t0 = sharedAudioCtx.currentTime + i * 0.09;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.exponentialRampToValueAtTime(0.075, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.24);
    });
  } catch {
    // ignore browser autoplay restriction
  }
}

export function speakAlertTts(event: AlertEvent, enabled: boolean): void {
  if (!enabled || typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    const synth = window.speechSynthesis;
    if (synth.pending) {
      synth.cancel();
    }
    const text = `${event.stock_name}，${event.title}`;
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "zh-CN";
    utter.rate = 1.08;
    synth.speak(utter);
  } catch {
    // ignore TTS restriction
  }
}
