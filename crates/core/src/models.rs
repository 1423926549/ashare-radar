use serde::{Deserialize, Serialize};

pub const MAJOR_INDICES: [(&str, &str); 4] = [
    ("sh000001", "上证指数"),
    ("sz399001", "深证成指"),
    ("sz399006", "创业板指"),
    ("sh000300", "沪深300"),
];

pub fn normalize_symbol(input: &str, is_index: bool) -> Option<String> {
    let mut raw = input.trim().to_ascii_lowercase();
    if raw.is_empty() {
        return None;
    }
    if let Some((code, suffix)) = raw.split_once('.') {
        if matches!(suffix, "sh" | "sz" | "bj") && code.len() == 6 && code.chars().all(|c| c.is_ascii_digit()) {
            raw = format!("{suffix}{code}");
        }
    }
    if raw.len() == 8 {
        let prefix = &raw[..2];
        let code = &raw[2..];
        if matches!(prefix, "sh" | "sz" | "bj") && code.chars().all(|c| c.is_ascii_digit()) {
            return Some(raw);
        }
    }
    if raw.len() == 6 && raw.chars().all(|c| c.is_ascii_digit()) {
        let prefix = if is_index {
            if raw.starts_with("399") {
                "sz"
            } else if raw.starts_with("899") {
                "bj"
            } else {
                "sh"
            }
        } else if raw.starts_with('6') || raw.starts_with('5') {
            "sh"
        } else if raw.starts_with('0') || raw.starts_with('3') || raw.starts_with('1') || raw.starts_with('2') {
            "sz"
        } else if raw.starts_with('8') || raw.starts_with('4') || raw.starts_with('9') {
            "bj"
        } else {
            return None;
        };
        return Some(format!("{prefix}{raw}"));
    }
    None
}

pub fn symbol_code(symbol: &str) -> &str {
    if symbol.len() == 8 {
        &symbol[2..]
    } else {
        symbol
    }
}

pub fn to_eastmoney_secid(symbol: &str) -> String {
    let code = symbol_code(symbol);
    if symbol.starts_with("sh") {
        format!("1.{code}")
    } else {
        format!("0.{code}")
    }
}

pub fn infer_board(symbol: &str, is_index: bool) -> String {
    if is_index {
        return "指数".to_string();
    }
    let code = symbol_code(symbol);
    if symbol.starts_with("sh51")
        || symbol.starts_with("sh56")
        || symbol.starts_with("sh58")
        || symbol.starts_with("sz15")
        || symbol.starts_with("sz16")
    {
        "ETF".to_string()
    } else if symbol.starts_with("sh688") || symbol.starts_with("sh689") {
        "科创板".to_string()
    } else if symbol.starts_with("sz300") || symbol.starts_with("sz301") {
        "创业板".to_string()
    } else if symbol.starts_with("bj") || code.starts_with('8') || code.starts_with('4') {
        "北交所".to_string()
    } else {
        "主板".to_string()
    }
}

pub fn decimals_for_board(board: &str) -> u8 {
    if board == "ETF" {
        3
    } else {
        2
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct OrderBookLevel {
    pub level: String,
    pub price: f64,
    pub volume: u64,
    pub anomaly_tag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct OrderBook {
    pub asks: Vec<OrderBookLevel>,
    pub bids: Vec<OrderBookLevel>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CapitalFlow {
    pub available: bool,
    pub main_net_inflow: f64,
    pub super_net_inflow: f64,
    pub big_net_inflow: f64,
    pub note: Option<String>,
}

impl Default for CapitalFlow {
    fn default() -> Self {
        Self {
            available: false,
            main_net_inflow: 0.0,
            super_net_inflow: 0.0,
            big_net_inflow: 0.0,
            note: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct IntradayPoint {
    pub time: String,
    pub price: f64,
    pub avg_price: f64,
    pub volume: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct KlinePoint {
    pub date: String,
    pub open: f64,
    pub close: f64,
    pub high: f64,
    pub low: f64,
    pub volume: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FiveDayPoint {
    pub date: String,
    pub time: String,
    pub price: f64,
    pub avg_price: f64,
    pub volume: u64,
    pub prev_close: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct MarketBreadth {
    pub up_count: u32,
    pub down_count: u32,
    pub flat_count: u32,
    pub limit_up_count: u32,
    pub limit_down_count: u32,
    pub total_amount_yi: f64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockQuote {
    pub symbol: String,
    pub code: String,
    pub name: String,
    pub board: String,
    pub price: f64,
    pub prev_close: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    #[serde(default)]
    pub vwap: f64,
    pub change_amt: f64,
    pub change_pct: f64,
    pub volume: u64,
    pub amount: f64,
    pub turnover_rate: f64,
    pub vol_ratio: f64,
    pub order_book: OrderBook,
    pub capital_flow: CapitalFlow,
    pub source: String,
    pub updated_at: String,
    pub decimals: u8,
    pub sparkline: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchlistItem {
    pub symbol: String,
    pub code: String,
    pub name: String,
    pub board: String,
    pub group_name: String,
    pub sort_order: i32,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Holding {
    pub symbol: String,
    pub cost_price: f64,
    pub shares: f64,
    pub peak_gain_pct: f64,
    pub trailing_stop_pct: f64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RuleDimension {
    PriceThreshold,
    VolumePriceAnomaly,
    HoldingRisk,
    CapitalOrderBook,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RuleKind {
    PriceAbove,
    PriceBelow,
    ChangePctAbove,
    ChangePctBelow,
    LimitUp,
    LimitDown,
    LimitOpen,
    VwapAbove,
    VwapBelow,
    OpenGapUp,
    OpenGapDown,
    RapidSurgePct,
    RapidDropPct,
    VolRatioAbove,
    IntradayNewHigh,
    IntradayNewLow,
    HoldingGainPctAbove,
    HoldingLossPctBelow,
    TrailingStopDrawdown,
    MainFlowInAbove,
    MainFlowOutAbove,
    BidWallLotsAbove,
    AskWallLotsAbove,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TriggerMode {
    OncePerDay,
    CooldownMinutes,
    CrossReset,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AlertSeverity {
    Normal,
    Important,
    Urgent,
}

impl AlertSeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            AlertSeverity::Normal => "normal",
            AlertSeverity::Important => "important",
            AlertSeverity::Urgent => "urgent",
        }
    }

    pub fn zh_label(&self) -> &'static str {
        match self {
            AlertSeverity::Normal => "普通",
            AlertSeverity::Important => "重要",
            AlertSeverity::Urgent => "紧急",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlertRule {
    pub id: String,
    pub symbol: String,
    pub name: String,
    pub dimension: RuleDimension,
    pub kind: RuleKind,
    pub threshold: f64,
    pub window_minutes: Option<u32>,
    pub trigger_mode: TriggerMode,
    pub cooldown_minutes: u32,
    pub severity: AlertSeverity,
    pub enabled: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlertEvent {
    pub id: String,
    pub rule_id: String,
    pub symbol: String,
    pub stock_name: String,
    pub severity: AlertSeverity,
    pub title: String,
    pub description: String,
    pub channels: Vec<String>,
    pub read: bool,
    pub triggered_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmtpConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub from_email: String,
    pub to_email: String,
    pub use_tls: bool,
}

impl Default for SmtpConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            host: String::new(),
            port: 465,
            username: String::new(),
            password: String::new(),
            from_email: String::new(),
            to_email: String::new(),
            use_tls: true,
        }
    }
}

impl SmtpConfig {
    pub fn masked(&self) -> Self {
        let mut copy = self.clone();
        if !copy.password.is_empty() {
            copy.password = "********".to_string();
        }
        copy
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct IndexItem {
    pub symbol: String,
    pub name: String,
}

pub fn default_indices() -> Vec<IndexItem> {
    MAJOR_INDICES
        .iter()
        .map(|(sym, name)| IndexItem {
            symbol: (*sym).to_string(),
            name: (*name).to_string(),
        })
        .collect()
}

fn default_webhook_severities() -> Vec<AlertSeverity> {
    vec![AlertSeverity::Important, AlertSeverity::Urgent]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebhookConfig {
    pub enabled: bool,
    pub provider: String,
    pub url: String,
    #[serde(default)]
    pub token: String,
    #[serde(default = "default_webhook_severities")]
    pub severities: Vec<AlertSeverity>,
}

impl Default for WebhookConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: "wecom".to_string(),
            url: String::new(),
            token: String::new(),
            severities: default_webhook_severities(),
        }
    }
}

impl WebhookConfig {
    pub fn masked(&self) -> Self {
        let mut copy = self.clone();
        if !copy.token.is_empty() {
            copy.token = "********".to_string();
        }
        copy
    }
}

fn default_theme() -> String {
    "light".to_string()
}

fn default_mini_opacity() -> f32 {
    0.92
}

fn default_boss_key() -> String {
    "Alt+H".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    pub poll_interval_secs: u64,
    pub lan_access: bool,
    pub lan_passcode: String,
    pub port: u16,
    #[serde(default = "default_indices")]
    pub indices: Vec<IndexItem>,
    #[serde(default)]
    pub update_endpoint: String,
    #[serde(default)]
    pub update_fallback_endpoints: Vec<String>,
    #[serde(default)]
    pub auto_download_update: bool,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub tts_enabled: bool,
    #[serde(default)]
    pub custom_groups: Vec<String>,
    #[serde(default)]
    pub mini_symbols: Vec<String>,
    #[serde(default = "default_mini_opacity")]
    pub mini_opacity: f32,
    #[serde(default = "default_boss_key")]
    pub boss_key: String,
    #[serde(default)]
    pub start_minimized: bool,
    pub email_severities: Vec<AlertSeverity>,
    pub smtp: SmtpConfig,
    #[serde(default)]
    pub webhook: WebhookConfig,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            poll_interval_secs: 3,
            lan_access: false,
            lan_passcode: String::new(),
            port: 8765,
            indices: default_indices(),
            update_endpoint: String::new(),
            update_fallback_endpoints: Vec::new(),
            auto_download_update: false,
            theme: default_theme(),
            tts_enabled: false,
            custom_groups: Vec::new(),
            mini_symbols: Vec::new(),
            mini_opacity: default_mini_opacity(),
            boss_key: default_boss_key(),
            start_minimized: false,
            email_severities: vec![AlertSeverity::Important, AlertSeverity::Urgent],
            smtp: SmtpConfig::default(),
            webhook: WebhookConfig::default(),
        }
    }
}

impl AppSettings {
    pub fn masked(&self) -> Self {
        let mut copy = self.clone();
        copy.smtp = self.smtp.masked();
        copy.webhook = self.webhook.masked();
        copy
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SessionPhase {
    PreMarket,
    CallAuction,
    Morning,
    LunchBreak,
    Afternoon,
    Closed,
    Holiday,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketSessionStatus {
    pub phase: SessionPhase,
    pub label: String,
    pub is_trading: bool,
    pub active_source: String,
    pub latency_ms: u64,
    pub server_time: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchCandidate {
    pub symbol: String,
    pub code: String,
    pub name: String,
    pub board: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupBundle {
    pub version: u32,
    pub exported_at: String,
    pub watchlist: Vec<WatchlistItem>,
    pub holdings: Vec<Holding>,
    pub rules: Vec<AlertRule>,
    pub settings: AppSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum WsBroadcast {
    QuoteSnapshot {
        session: MarketSessionStatus,
        indices: Vec<StockQuote>,
        quotes: Vec<StockQuote>,
        breadth: Option<MarketBreadth>,
    },
    AlertTriggered(AlertEvent),
    SessionUpdate(MarketSessionStatus),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_and_board() {
        assert_eq!(normalize_symbol("600519", false).as_deref(), Some("sh600519"));
        assert_eq!(normalize_symbol("300750.SZ", false).as_deref(), Some("sz300750"));
        assert_eq!(normalize_symbol("000001", true).as_deref(), Some("sh000001"));
        assert_eq!(normalize_symbol("000001", false).as_deref(), Some("sz000001"));
        assert_eq!(normalize_symbol("510300", false).as_deref(), Some("sh510300"));
        assert_eq!(infer_board("sh688981", false), "科创板");
        assert_eq!(infer_board("sz300750", false), "创业板");
        assert_eq!(infer_board("sh510300", false), "ETF");
        assert_eq!(to_eastmoney_secid("sh600519"), "1.600519");
        assert_eq!(to_eastmoney_secid("sz300750"), "0.300750");
    }

    #[test]
    fn test_v010_settings_backward_compat() {
        let v010 = r#"{
            "poll_interval_secs": 5,
            "lan_access": false,
            "lan_passcode": "",
            "port": 8765,
            "email_severities": ["urgent"],
            "smtp": {
                "enabled": false,
                "host": "",
                "port": 465,
                "username": "",
                "password": "",
                "from_email": "",
                "to_email": "",
                "use_tls": true
            }
        }"#;
        let parsed: AppSettings = serde_json::from_str(v010).unwrap();
        assert_eq!(parsed.poll_interval_secs, 5);
        assert_eq!(parsed.theme, "light");
        assert!((parsed.mini_opacity - 0.92).abs() < 1e-4);
        assert_eq!(parsed.boss_key, "Alt+H");
        assert_eq!(parsed.webhook.provider, "wecom");
        assert_eq!(parsed.indices.len(), 4);
    }
}
