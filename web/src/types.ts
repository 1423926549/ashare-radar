export type RuleDimension =
  | "price_threshold"
  | "volume_price_anomaly"
  | "holding_risk"
  | "capital_order_book";

export type RuleKind =
  | "price_above"
  | "price_below"
  | "change_pct_above"
  | "change_pct_below"
  | "limit_up"
  | "limit_down"
  | "limit_open"
  | "rapid_surge_pct"
  | "rapid_drop_pct"
  | "vol_ratio_above"
  | "intraday_new_high"
  | "intraday_new_low"
  | "holding_gain_pct_above"
  | "holding_loss_pct_below"
  | "trailing_stop_drawdown"
  | "main_flow_in_above"
  | "main_flow_out_above"
  | "bid_wall_lots_above"
  | "ask_wall_lots_above";

export type TriggerMode = "once_per_day" | "cooldown_minutes" | "cross_reset";
export type AlertSeverity = "normal" | "important" | "urgent";

export interface OrderBookLevel {
  level: string;
  price: number;
  volume: number;
  anomaly_tag?: string | null;
}

export interface OrderBook {
  asks: OrderBookLevel[];
  bids: OrderBookLevel[];
}

export interface CapitalFlow {
  available: boolean;
  main_net_inflow: number;
  super_net_inflow: number;
  big_net_inflow: number;
  note?: string | null;
}

export interface IntradayPoint {
  time: string;
  price: number;
  avg_price: number;
  volume: number;
}

export interface StockQuote {
  symbol: string;
  code: string;
  name: string;
  board: string;
  price: number;
  prev_close: number;
  open: number;
  high: number;
  low: number;
  change_amt: number;
  change_pct: number;
  volume: number;
  amount: number;
  turnover_rate: number;
  vol_ratio: number;
  order_book: OrderBook;
  capital_flow: CapitalFlow;
  source: string;
  updated_at: string;
  decimals: number;
  sparkline: number[];
}

export interface WatchlistItem {
  symbol: string;
  code: string;
  name: string;
  board: string;
  group_name: string;
  sort_order: number;
  created_at: string;
}

export interface Holding {
  symbol: string;
  cost_price: number;
  shares: number;
  peak_gain_pct: number;
  trailing_stop_pct: number;
  updated_at: string;
}

export interface AlertRule {
  id: string;
  symbol: string;
  name: string;
  dimension: RuleDimension;
  kind: RuleKind;
  threshold: number;
  window_minutes?: number | null;
  trigger_mode: TriggerMode;
  cooldown_minutes: number;
  severity: AlertSeverity;
  enabled: boolean;
  created_at: string;
}

export interface AlertEvent {
  id: string;
  rule_id: string;
  symbol: string;
  stock_name: string;
  severity: AlertSeverity;
  title: string;
  description: string;
  channels: string[];
  read: boolean;
  triggered_at: string;
}

export interface SmtpConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  password: string;
  from_email: string;
  to_email: string;
  use_tls: boolean;
}

export interface IndexItem {
  symbol: string;
  name: string;
}

export interface AppSettings {
  poll_interval_secs: number;
  lan_access: boolean;
  lan_passcode: string;
  port: number;
  indices: IndexItem[];
  update_endpoint: string;
  email_severities: AlertSeverity[];
  smtp: SmtpConfig;
}

export interface UpdateInfo {
  available: boolean;
  current_version: string;
  version?: string | null;
  notes?: string | null;
  pub_date?: string | null;
}

export interface UpdateProgress {
  downloaded: number;
  total?: number | null;
  percent: number;
}

export interface MarketSessionStatus {
  phase: string;
  label: string;
  is_trading: boolean;
  active_source: string;
  latency_ms: number;
  server_time: string;
}

export interface SearchCandidate {
  symbol: string;
  code: string;
  name: string;
  board: string;
}

export interface BootstrapPayload {
  session: MarketSessionStatus;
  indices: StockQuote[];
  quotes: StockQuote[];
  watchlist: WatchlistItem[];
  holdings: Holding[];
  rules: AlertRule[];
  alerts: AlertEvent[];
  settings: AppSettings;
}

export type WsFrame =
  | {
      type: "quote_snapshot";
      payload: {
        session: MarketSessionStatus;
        indices: StockQuote[];
        quotes: StockQuote[];
      };
    }
  | {
      type: "alert_triggered";
      payload: AlertEvent;
    }
  | {
      type: "session_update";
      payload: MarketSessionStatus;
    };
