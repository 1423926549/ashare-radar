use std::collections::HashMap;

use chrono::Utc;
use uuid::Uuid;

use crate::calendar::shanghai_now;
use crate::models::{
    AlertEvent, AlertRule, AlertSeverity, AppSettings, Holding, RuleKind, StockQuote, TriggerMode,
};
use crate::ring_buffer::RingBuffer;

#[derive(Debug, Default)]
struct RuleRuntimeState {
    last_triggered_date: Option<String>,
    last_triggered_at_ms: i64,
    armed: bool,
    was_limit_locked: bool,
}

#[derive(Debug)]
pub struct AlertEngine {
    states: HashMap<String, RuleRuntimeState>,
}

impl Default for AlertEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl AlertEngine {
    pub fn new() -> Self {
        Self {
            states: HashMap::new(),
        }
    }

    pub fn evaluate_batch(
        &mut self,
        quotes: &[StockQuote],
        rules: &[AlertRule],
        holdings: &[Holding],
        ring: &RingBuffer,
        settings: &AppSettings,
        now_ms: i64,
    ) -> (Vec<AlertEvent>, Vec<(String, f64)>) {
        let mut events = Vec::new();
        let mut peak_updates = Vec::new();

        let quote_map: HashMap<&str, &StockQuote> =
            quotes.iter().map(|q| (q.symbol.as_str(), q)).collect();
        let holding_map: HashMap<&str, &Holding> =
            holdings.iter().map(|h| (h.symbol.as_str(), h)).collect();

        // Update holding peak gains first
        for (sym, h) in &holding_map {
            if let Some(q) = quote_map.get(sym) {
                if h.cost_price > 0.0 {
                    let gain_pct = ((q.price - h.cost_price) / h.cost_price) * 100.0;
                    if gain_pct > h.peak_gain_pct {
                        peak_updates.push(((*sym).to_string(), gain_pct));
                    }
                }
            }
        }

        let local_now = shanghai_now(Utc::now());
        let today = local_now.format("%Y-%m-%d").to_string();
        let time_str = local_now.format("%H:%M:%S").to_string();

        for rule in rules {
            if !rule.enabled {
                continue;
            }
            let Some(quote) = quote_map.get(rule.symbol.as_str()) else {
                continue;
            };
            let holding = holding_map.get(rule.symbol.as_str()).copied();

            let state = self
                .states
                .entry(rule.id.clone())
                .or_insert_with(|| RuleRuntimeState {
                    armed: true,
                    ..Default::default()
                });

            let eval = evaluate_single_rule(rule, quote, holding, ring, state, now_ms);

            match eval {
                EvalOutcome::Triggered(desc) => {
                    let can_fire = match rule.trigger_mode {
                        TriggerMode::OncePerDay => {
                            state.last_triggered_date.as_deref() != Some(today.as_str())
                        }
                        TriggerMode::CooldownMinutes => {
                            let cd_ms = (rule.cooldown_minutes.max(1) as i64) * 60 * 1000;
                            now_ms - state.last_triggered_at_ms >= cd_ms
                        }
                        TriggerMode::CrossReset => state.armed,
                    };

                    if can_fire {
                        state.last_triggered_date = Some(today.clone());
                        state.last_triggered_at_ms = now_ms;
                        if rule.trigger_mode == TriggerMode::CrossReset {
                            state.armed = false;
                        }

                        let channels = channels_for_severity(rule.severity, settings);
                        events.push(AlertEvent {
                            id: Uuid::new_v4().to_string(),
                            rule_id: rule.id.clone(),
                            symbol: quote.symbol.clone(),
                            stock_name: quote.name.clone(),
                            severity: rule.severity,
                            title: rule.name.clone(),
                            description: desc,
                            channels,
                            read: false,
                            triggered_at: format!("{today} {time_str}"),
                        });
                    }
                }
                EvalOutcome::ResetReady => {
                    if rule.trigger_mode == TriggerMode::CrossReset {
                        state.armed = true;
                    }
                }
                EvalOutcome::NotMet => {}
            }
        }

        (events, peak_updates)
    }
}

pub fn webhook_channel_label(provider: &str) -> &'static str {
    match provider {
        "wecom" => "企业微信",
        "dingtalk" => "钉钉",
        "feishu" => "飞书",
        "pushplus" => "PushPlus",
        "serverchan" => "Server酱",
        _ => "Webhook",
    }
}

pub fn channels_for_severity(severity: AlertSeverity, settings: &AppSettings) -> Vec<String> {
    let mut out = vec!["浏览器".to_string()];
    if settings.smtp.enabled && settings.email_severities.contains(&severity) {
        out.push("邮件 SMTP".to_string());
    }
    if settings.webhook.enabled && settings.webhook.severities.contains(&severity) {
        out.push(webhook_channel_label(&settings.webhook.provider).to_string());
    }
    out
}

enum EvalOutcome {
    Triggered(String),
    ResetReady,
    NotMet,
}

fn limit_pct_for_stock(quote: &StockQuote) -> f64 {
    if quote.name.contains("ST") {
        4.9
    } else if quote.board == "创业板" || quote.board == "科创板" {
        19.9
    } else if quote.board == "北交所" {
        29.9
    } else {
        9.9
    }
}

fn evaluate_single_rule(
    rule: &AlertRule,
    quote: &StockQuote,
    holding: Option<&Holding>,
    ring: &RingBuffer,
    state: &mut RuleRuntimeState,
    now_ms: i64,
) -> EvalOutcome {
    let dec = quote.decimals as usize;
    match rule.kind {
        RuleKind::PriceAbove => {
            if quote.price >= rule.threshold {
                EvalOutcome::Triggered(format!(
                    "现价 {:.dec$} 已突破阈值 {:.dec$} (涨跌幅 {:+.2}%)",
                    quote.price, rule.threshold, quote.change_pct
                ))
            } else if quote.price <= rule.threshold * 0.996 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::PriceBelow => {
            if quote.price > 0.0 && quote.price <= rule.threshold {
                EvalOutcome::Triggered(format!(
                    "现价 {:.dec$} 已跌破阈值 {:.dec$} (涨跌幅 {:+.2}%)",
                    quote.price, rule.threshold, quote.change_pct
                ))
            } else if quote.price >= rule.threshold * 1.004 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::ChangePctAbove => {
            if quote.change_pct >= rule.threshold {
                EvalOutcome::Triggered(format!(
                    "当日涨幅达 {:+.2}% (>= {:+.2}%)，现价 {:.dec$}",
                    quote.change_pct, rule.threshold, quote.price
                ))
            } else if quote.change_pct <= rule.threshold - 0.35 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::ChangePctBelow => {
            let target = -rule.threshold.abs();
            if quote.change_pct <= target {
                EvalOutcome::Triggered(format!(
                    "当日跌幅达 {:+.2}% (<= {:+.2}%)，现价 {:.dec$}",
                    quote.change_pct, target, quote.price
                ))
            } else if quote.change_pct >= target + 0.35 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::LimitUp => {
            let lim = limit_pct_for_stock(quote);
            if quote.change_pct >= lim {
                state.was_limit_locked = true;
                EvalOutcome::Triggered(format!(
                    "触及涨停板附近，现价 {:.dec$} ({:+.2}%)",
                    quote.price, quote.change_pct
                ))
            } else {
                EvalOutcome::ResetReady
            }
        }
        RuleKind::LimitDown => {
            let lim = -limit_pct_for_stock(quote);
            if quote.change_pct <= lim {
                EvalOutcome::Triggered(format!(
                    "触及跌停板附近，现价 {:.dec$} ({:+.2}%)",
                    quote.price, quote.change_pct
                ))
            } else {
                EvalOutcome::ResetReady
            }
        }
        RuleKind::LimitOpen => {
            let lim = limit_pct_for_stock(quote);
            let touched_limit = quote.prev_close > 0.0
                && quote.high >= quote.prev_close * (1.0 + lim / 100.0);
            if quote.change_pct >= lim {
                state.was_limit_locked = true;
                EvalOutcome::NotMet
            } else if (state.was_limit_locked || touched_limit) && quote.change_pct < lim - 0.25 {
                state.was_limit_locked = false;
                EvalOutcome::Triggered(format!(
                    "涨停开板/炸板提醒！最高 {:.dec$}，现价 {:.dec$} ({:+.2}%)",
                    quote.high, quote.price, quote.change_pct
                ))
            } else {
                EvalOutcome::ResetReady
            }
        }
        RuleKind::VwapAbove => {
            if quote.vwap <= 0.0 {
                return EvalOutcome::NotMet;
            }
            if quote.price >= quote.vwap {
                EvalOutcome::Triggered(format!(
                    "现价 {:.dec$} 已站上分时均价线 VWAP {:.dec$} ({:+.2}%)",
                    quote.price, quote.vwap, quote.change_pct
                ))
            } else if quote.price <= quote.vwap * 0.998 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::VwapBelow => {
            if quote.vwap <= 0.0 || quote.price <= 0.0 {
                return EvalOutcome::NotMet;
            }
            if quote.price <= quote.vwap {
                EvalOutcome::Triggered(format!(
                    "现价 {:.dec$} 已跌破分时均价线 VWAP {:.dec$} ({:+.2}%)",
                    quote.price, quote.vwap, quote.change_pct
                ))
            } else if quote.price >= quote.vwap * 1.002 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::OpenGapUp => {
            if quote.prev_close <= 0.0 || quote.open <= 0.0 {
                return EvalOutcome::NotMet;
            }
            let gap = ((quote.open - quote.prev_close) / quote.prev_close) * 100.0;
            if gap >= rule.threshold {
                EvalOutcome::Triggered(format!(
                    "今日大幅高开 {:+.2}% (>= {:+.2}%)，开盘 {:.dec$}，现价 {:.dec$}",
                    gap, rule.threshold, quote.open, quote.price
                ))
            } else {
                EvalOutcome::ResetReady
            }
        }
        RuleKind::OpenGapDown => {
            if quote.prev_close <= 0.0 || quote.open <= 0.0 {
                return EvalOutcome::NotMet;
            }
            let gap = ((quote.open - quote.prev_close) / quote.prev_close) * 100.0;
            let target = -rule.threshold.abs();
            if gap <= target {
                EvalOutcome::Triggered(format!(
                    "今日大幅低开 {:+.2}% (<= {:+.2}%)，开盘 {:.dec$}，现价 {:.dec$}",
                    gap, target, quote.open, quote.price
                ))
            } else {
                EvalOutcome::ResetReady
            }
        }
        RuleKind::RapidSurgePct => {
            let win = rule.window_minutes.unwrap_or(3).max(1);
            if let Some(delta) = ring.pct_change_over_minutes(&quote.symbol, win, now_ms) {
                if delta >= rule.threshold {
                    return EvalOutcome::Triggered(format!(
                        "{win}分钟内快速拉升 {:+.2}%，现价 {:.dec$}，量比 {:.2}",
                        delta, quote.price, quote.vol_ratio
                    ));
                } else if delta < rule.threshold * 0.5 {
                    return EvalOutcome::ResetReady;
                }
            }
            EvalOutcome::NotMet
        }
        RuleKind::RapidDropPct => {
            let win = rule.window_minutes.unwrap_or(3).max(1);
            let target = -rule.threshold.abs();
            if let Some(delta) = ring.pct_change_over_minutes(&quote.symbol, win, now_ms) {
                if delta <= target {
                    return EvalOutcome::Triggered(format!(
                        "{win}分钟内急跌 {:+.2}%，现价 {:.dec$}，量比 {:.2}",
                        delta, quote.price, quote.vol_ratio
                    ));
                } else if delta > target * 0.5 {
                    return EvalOutcome::ResetReady;
                }
            }
            EvalOutcome::NotMet
        }
        RuleKind::VolRatioAbove => {
            if quote.vol_ratio >= rule.threshold {
                EvalOutcome::Triggered(format!(
                    "量比突增至 {:.2} (>= {:.2})，现价 {:.dec$} ({:+.2}%)",
                    quote.vol_ratio, rule.threshold, quote.price, quote.change_pct
                ))
            } else if quote.vol_ratio <= rule.threshold * 0.85 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::IntradayNewHigh => {
            if let Some((prev_high, _)) = ring.previous_high_low(&quote.symbol) {
                if quote.high > prev_high && quote.price >= prev_high {
                    return EvalOutcome::Triggered(format!(
                        "突破当日新高至 {:.dec$} ({:+.2}%)",
                        quote.high, quote.change_pct
                    ));
                }
            }
            EvalOutcome::ResetReady
        }
        RuleKind::IntradayNewLow => {
            if let Some((_, prev_low)) = ring.previous_high_low(&quote.symbol) {
                if prev_low > 0.0 && quote.low < prev_low && quote.price <= prev_low {
                    return EvalOutcome::Triggered(format!(
                        "跌破当日新低至 {:.dec$} ({:+.2}%)",
                        quote.low, quote.change_pct
                    ));
                }
            }
            EvalOutcome::ResetReady
        }
        RuleKind::HoldingGainPctAbove => {
            let Some(h) = holding else { return EvalOutcome::NotMet };
            if h.cost_price <= 0.0 {
                return EvalOutcome::NotMet;
            }
            let gain = ((quote.price - h.cost_price) / h.cost_price) * 100.0;
            if gain >= rule.threshold {
                EvalOutcome::Triggered(format!(
                    "持仓浮盈达到 {:+.2}% (>= {:+.2}%)，现价 {:.dec$}",
                    gain, rule.threshold, quote.price
                ))
            } else if gain <= rule.threshold - 0.5 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::HoldingLossPctBelow => {
            let Some(h) = holding else { return EvalOutcome::NotMet };
            if h.cost_price <= 0.0 {
                return EvalOutcome::NotMet;
            }
            let gain = ((quote.price - h.cost_price) / h.cost_price) * 100.0;
            let target = -rule.threshold.abs();
            if gain <= target {
                EvalOutcome::Triggered(format!(
                    "持仓浮亏触及 {:+.2}% (<= {:+.2}%)，注意风控",
                    gain, target
                ))
            } else if gain >= target + 0.5 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::TrailingStopDrawdown => {
            let Some(h) = holding else { return EvalOutcome::NotMet };
            if h.cost_price <= 0.0 {
                return EvalOutcome::NotMet;
            }
            let gain = ((quote.price - h.cost_price) / h.cost_price) * 100.0;
            let peak = h.peak_gain_pct.max(gain);
            let drawdown = (peak - gain).max(0.0);
            if peak > 0.0 && drawdown >= rule.threshold {
                EvalOutcome::Triggered(format!(
                    "移动止盈触发：峰值浮盈 {:+.2}% 回撤至 {:+.2}% (回撤 {:.2}% >= {:.2}%)",
                    peak, gain, drawdown, rule.threshold
                ))
            } else if drawdown <= rule.threshold * 0.6 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::MainFlowInAbove => {
            if !quote.capital_flow.available {
                return EvalOutcome::NotMet;
            }
            let wan = quote.capital_flow.main_net_inflow / 10_000.0;
            if wan >= rule.threshold {
                EvalOutcome::Triggered(format!(
                    "主力净流入 {:.0} 万元 (>= {:.0} 万元)，现价 {:.dec$}",
                    wan, rule.threshold, quote.price
                ))
            } else if wan <= rule.threshold * 0.8 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::MainFlowOutAbove => {
            if !quote.capital_flow.available {
                return EvalOutcome::NotMet;
            }
            let out_wan = -quote.capital_flow.main_net_inflow / 10_000.0;
            if out_wan >= rule.threshold {
                EvalOutcome::Triggered(format!(
                    "主力净流出 {:.0} 万元 (>= {:.0} 万元)，现价 {:.dec$}",
                    out_wan, rule.threshold, quote.price
                ))
            } else if out_wan <= rule.threshold * 0.8 {
                EvalOutcome::ResetReady
            } else {
                EvalOutcome::NotMet
            }
        }
        RuleKind::BidWallLotsAbove => {
            if let Some(bid1) = quote.order_book.bids.first() {
                if (bid1.volume as f64) >= rule.threshold {
                    return EvalOutcome::Triggered(format!(
                        "买一({:.dec$}) 出现大单托单 {} 手 (>= {:.0} 手)",
                        bid1.price, bid1.volume, rule.threshold
                    ));
                } else if (bid1.volume as f64) <= rule.threshold * 0.7 {
                    return EvalOutcome::ResetReady;
                }
            }
            EvalOutcome::NotMet
        }
        RuleKind::AskWallLotsAbove => {
            if let Some(ask1) = quote.order_book.asks.last() {
                if (ask1.volume as f64) >= rule.threshold {
                    return EvalOutcome::Triggered(format!(
                        "卖一({:.dec$}) 出现大单压单 {} 手 (>= {:.0} 手)",
                        ask1.price, ask1.volume, rule.threshold
                    ));
                } else if (ask1.volume as f64) <= rule.threshold * 0.7 {
                    return EvalOutcome::ResetReady;
                }
            }
            EvalOutcome::NotMet
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{CapitalFlow, OrderBook, OrderBookLevel, RuleDimension};
    use crate::ring_buffer::TickSample;

    fn sample_quote(symbol: &str, price: f64, prev: f64) -> StockQuote {
        StockQuote {
            symbol: symbol.to_string(),
            code: symbol[2..].to_string(),
            name: "测试股".to_string(),
            board: "主板".to_string(),
            price,
            prev_close: prev,
            open: prev,
            high: price.max(prev),
            low: price.min(prev),
            vwap: price,
            change_amt: price - prev,
            change_pct: ((price - prev) / prev) * 100.0,
            volume: 10000,
            amount: 1_000_000.0,
            turnover_rate: 1.5,
            vol_ratio: 2.5,
            order_book: OrderBook {
                asks: vec![OrderBookLevel {
                    level: "卖1".to_string(),
                    price: price + 0.01,
                    volume: 5200,
                    anomaly_tag: Some("压单".to_string()),
                }],
                bids: vec![OrderBookLevel {
                    level: "买1".to_string(),
                    price,
                    volume: 6000,
                    anomaly_tag: Some("拖单".to_string()),
                }],
            },
            capital_flow: CapitalFlow {
                available: true,
                main_net_inflow: 600_000_000.0,
                super_net_inflow: 400_000_000.0,
                big_net_inflow: 200_000_000.0,
                note: None,
            },
            source: "测试".to_string(),
            updated_at: "10:00:00".to_string(),
            decimals: 2,
            sparkline: vec![prev, price],
        }
    }

    #[test]
    fn test_four_dimensions_and_dedup() {
        let mut engine = AlertEngine::new();
        let mut rb = RingBuffer::new();
        let t0 = 1_700_000_000_000_i64;
        rb.push(
            "sh600519",
            TickSample {
                timestamp_ms: t0,
                price: 100.0,
                volume: 1000,
                high: 100.0,
                low: 99.0,
            },
        );
        rb.push(
            "sh600519",
            TickSample {
                timestamp_ms: t0 + 180_000,
                price: 103.0,
                volume: 3000,
                high: 103.0,
                low: 99.0,
            },
        );

        let holding = Holding {
            symbol: "sh600519".to_string(),
            cost_price: 95.0,
            shares: 100.0,
            peak_gain_pct: 12.0,
            trailing_stop_pct: 2.5,
            updated_at: "".to_string(),
        };

        let rules = vec![
            AlertRule {
                id: "r_price".into(),
                symbol: "sh600519".into(),
                name: "突破102".into(),
                dimension: RuleDimension::PriceThreshold,
                kind: RuleKind::PriceAbove,
                threshold: 102.0,
                window_minutes: None,
                trigger_mode: TriggerMode::OncePerDay,
                cooldown_minutes: 5,
                severity: AlertSeverity::Important,
                enabled: true,
                created_at: "".into(),
            },
            AlertRule {
                id: "r_surge".into(),
                symbol: "sh600519".into(),
                name: "3m急涨2%".into(),
                dimension: RuleDimension::VolumePriceAnomaly,
                kind: RuleKind::RapidSurgePct,
                threshold: 2.0,
                window_minutes: Some(3),
                trigger_mode: TriggerMode::CooldownMinutes,
                cooldown_minutes: 5,
                severity: AlertSeverity::Urgent,
                enabled: true,
                created_at: "".into(),
            },
            AlertRule {
                id: "r_trail".into(),
                symbol: "sh600519".into(),
                name: "移动止盈".into(),
                dimension: RuleDimension::HoldingRisk,
                kind: RuleKind::TrailingStopDrawdown,
                threshold: 2.5,
                window_minutes: None,
                trigger_mode: TriggerMode::CrossReset,
                cooldown_minutes: 5,
                severity: AlertSeverity::Urgent,
                enabled: true,
                created_at: "".into(),
            },
            AlertRule {
                id: "r_bid".into(),
                symbol: "sh600519".into(),
                name: "买一拖单".into(),
                dimension: RuleDimension::CapitalOrderBook,
                kind: RuleKind::BidWallLotsAbove,
                threshold: 5000.0,
                window_minutes: None,
                trigger_mode: TriggerMode::OncePerDay,
                cooldown_minutes: 5,
                severity: AlertSeverity::Normal,
                enabled: true,
                created_at: "".into(),
            },
        ];

        let q = sample_quote("sh600519", 103.0, 100.0);
        let settings = AppSettings::default();
        let (ev1, _) = engine.evaluate_batch(&[q.clone()], &rules, &[holding.clone()], &rb, &settings, t0 + 180_000);
        assert_eq!(ev1.len(), 4);

        // Second evaluation immediately after should trigger 0 due to OncePerDay / Cooldown / CrossReset
        let (ev2, _) = engine.evaluate_batch(&[q], &rules, &[holding], &rb, &settings, t0 + 185_000);
        assert_eq!(ev2.len(), 0);
    }

    #[test]
    fn test_vwap_open_gap_and_webhook_channels() {
        let mut engine = AlertEngine::new();
        let rb = RingBuffer::new();
        let t0 = 1_700_000_000_000_i64;
        let mut q = sample_quote("sz300750", 105.0, 100.0);
        q.open = 104.0;
        q.vwap = 103.0;

        let mut settings = AppSettings::default();
        settings.webhook.enabled = true;
        settings.webhook.provider = "feishu".into();
        settings.webhook.severities = vec![AlertSeverity::Important, AlertSeverity::Urgent];

        let rules = vec![
            AlertRule {
                id: "r_vwap".into(),
                symbol: "sz300750".into(),
                name: "站上均价".into(),
                dimension: RuleDimension::PriceThreshold,
                kind: RuleKind::VwapAbove,
                threshold: 0.0,
                window_minutes: None,
                trigger_mode: TriggerMode::OncePerDay,
                cooldown_minutes: 5,
                severity: AlertSeverity::Important,
                enabled: true,
                created_at: "".into(),
            },
            AlertRule {
                id: "r_gap".into(),
                symbol: "sz300750".into(),
                name: "高开3%".into(),
                dimension: RuleDimension::PriceThreshold,
                kind: RuleKind::OpenGapUp,
                threshold: 3.0,
                window_minutes: None,
                trigger_mode: TriggerMode::OncePerDay,
                cooldown_minutes: 5,
                severity: AlertSeverity::Urgent,
                enabled: true,
                created_at: "".into(),
            },
        ];

        let (evs, _) = engine.evaluate_batch(&[q], &rules, &[], &rb, &settings, t0);
        assert_eq!(evs.len(), 2);
        assert!(evs[0].channels.contains(&"飞书".to_string()));
        assert!(evs[1].channels.contains(&"飞书".to_string()));
    }
}
