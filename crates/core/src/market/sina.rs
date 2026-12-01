use std::collections::HashMap;

use anyhow::{anyhow, Result};
use chrono::Utc;
use encoding_rs::GBK;
use reqwest::Client;

use crate::calendar::shanghai_now;
use crate::market::eastmoney::{compute_vwap, tag_order_book_anomalies};
use crate::models::{
    decimals_for_board, infer_board, symbol_code, CapitalFlow, KlinePoint, OrderBook,
    OrderBookLevel, StockQuote,
};

fn parse_f64(parts: &[&str], idx: usize) -> f64 {
    parts.get(idx).and_then(|s| s.trim().parse::<f64>().ok()).unwrap_or(0.0)
}

fn parse_lots_from_shares(parts: &[&str], idx: usize) -> u64 {
    parts
        .get(idx)
        .and_then(|s| s.trim().parse::<f64>().ok())
        .map(|v| (v / 100.0).max(0.0).round() as u64)
        .unwrap_or(0)
}

pub async fn fetch_batch_quotes(
    client: &Client,
    symbols: &[(String, bool)],
) -> Result<Vec<StockQuote>> {
    if symbols.is_empty() {
        return Ok(Vec::new());
    }
    let query_syms: Vec<String> = symbols.iter().map(|(s, _)| s.clone()).collect();
    let url = format!("https://hq.sinajs.cn/list={}", query_syms.join(","));
    let bytes = client
        .get(&url)
        .header("Referer", "https://finance.sina.com.cn")
        .send()
        .await?
        .bytes()
        .await?;
    let (decoded, _, _) = GBK.decode(&bytes);

    let is_index_map: HashMap<String, bool> = symbols.iter().cloned().collect();
    let now_str = shanghai_now(Utc::now()).format("%H:%M:%S").to_string();

    let mut out = Vec::new();
    for line in decoded.lines() {
        if let Some(q) = parse_sina_line(line, &is_index_map, &now_str) {
            out.push(q);
        }
    }
    if out.is_empty() {
        return Err(anyhow!("新浪行情返回为空"));
    }
    Ok(out)
}

pub fn parse_sina_line(
    line: &str,
    is_index_map: &HashMap<String, bool>,
    now_str: &str,
) -> Option<StockQuote> {
    let trimmed = line.trim().trim_end_matches(';');
    let eq_idx = trimmed.find('=')?;
    let key = trimmed[..eq_idx].trim();
    let sym = key.strip_prefix("var hq_str_").unwrap_or(key).to_ascii_lowercase();
    let payload = trimmed[eq_idx + 1..].trim().trim_matches('"');
    if payload.is_empty() {
        return None;
    }
    let parts: Vec<&str> = payload.split(',').collect();
    if parts.len() < 30 {
        return None;
    }

    let name = parts[0].trim().to_string();
    let code = symbol_code(&sym).to_string();
    let is_idx = *is_index_map.get(&sym).unwrap_or(&false);
    let board = infer_board(&sym, is_idx);
    let decimals = decimals_for_board(&board);

    let prev_close = parse_f64(&parts, 2);
    let raw_price = parse_f64(&parts, 3);
    let price = if raw_price > 0.0 { raw_price } else { prev_close };
    if price <= 0.0 {
        return None;
    }

    let change_amt = price - prev_close;
    let change_pct = if prev_close > 0.0 {
        (change_amt / prev_close) * 100.0
    } else {
        0.0
    };

    let mut ob = if !is_idx {
        let asks = vec![
            OrderBookLevel { level: "卖5".into(), price: parse_f64(&parts, 29), volume: parse_lots_from_shares(&parts, 28), anomaly_tag: None },
            OrderBookLevel { level: "卖4".into(), price: parse_f64(&parts, 27), volume: parse_lots_from_shares(&parts, 26), anomaly_tag: None },
            OrderBookLevel { level: "卖3".into(), price: parse_f64(&parts, 25), volume: parse_lots_from_shares(&parts, 24), anomaly_tag: None },
            OrderBookLevel { level: "卖2".into(), price: parse_f64(&parts, 23), volume: parse_lots_from_shares(&parts, 22), anomaly_tag: None },
            OrderBookLevel { level: "卖1".into(), price: parse_f64(&parts, 21), volume: parse_lots_from_shares(&parts, 20), anomaly_tag: None },
        ];
        let bids = vec![
            OrderBookLevel { level: "买1".into(), price: parse_f64(&parts, 11), volume: parse_lots_from_shares(&parts, 10), anomaly_tag: None },
            OrderBookLevel { level: "买2".into(), price: parse_f64(&parts, 13), volume: parse_lots_from_shares(&parts, 12), anomaly_tag: None },
            OrderBookLevel { level: "买3".into(), price: parse_f64(&parts, 15), volume: parse_lots_from_shares(&parts, 14), anomaly_tag: None },
            OrderBookLevel { level: "买4".into(), price: parse_f64(&parts, 17), volume: parse_lots_from_shares(&parts, 16), anomaly_tag: None },
            OrderBookLevel { level: "买5".into(), price: parse_f64(&parts, 19), volume: parse_lots_from_shares(&parts, 18), anomaly_tag: None },
        ];
        OrderBook { asks, bids }
    } else {
        OrderBook::default()
    };
    tag_order_book_anomalies(&mut ob);

    let volume = parse_lots_from_shares(&parts, 8);
    let amount = parse_f64(&parts, 9);
    let vwap = compute_vwap(price, volume, amount);

    Some(StockQuote {
        symbol: sym,
        code,
        name,
        board,
        price,
        prev_close,
        open: parse_f64(&parts, 1),
        high: parse_f64(&parts, 4).max(price),
        low: {
            let l = parse_f64(&parts, 5);
            if l > 0.0 { l.min(price) } else { price }
        },
        vwap,
        change_amt,
        change_pct,
        volume,
        amount,
        turnover_rate: 0.0,
        vol_ratio: 1.0,
        order_book: ob,
        capital_flow: CapitalFlow {
            available: false,
            main_net_inflow: 0.0,
            super_net_inflow: 0.0,
            big_net_inflow: 0.0,
            note: Some("已降级至新浪备用源，主力资金流暂不可用".to_string()),
        },
        source: "新浪备用源".to_string(),
        updated_at: now_str.to_string(),
        decimals,
        sparkline: Vec::new(),
    })
}

pub async fn fetch_daily_kline(
    client: &Client,
    symbol: &str,
    limit: usize,
) -> Result<Vec<KlinePoint>> {
    let url = format!(
        "https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol={symbol}&scale=240&ma=no&datalen={limit}"
    );
    let arr: Vec<serde_json::Value> = client
        .get(&url)
        .header("Referer", "https://finance.sina.com.cn/")
        .send()
        .await?
        .json()
        .await?;

    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(date) = item.get("day").and_then(|v| v.as_str()) else { continue };
        let open = item.get("open").and_then(|v| v.as_str()).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        let close = item.get("close").and_then(|v| v.as_str()).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        let high = item.get("high").and_then(|v| v.as_str()).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        let low = item.get("low").and_then(|v| v.as_str()).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        let vol_shares = item.get("volume").and_then(|v| v.as_str()).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        if close > 0.0 {
            out.push(KlinePoint {
                date: date.to_string(),
                open,
                close,
                high,
                low,
                volume: (vol_shares / 100.0).max(0.0).round() as u64,
            });
        }
    }
    if out.is_empty() {
        return Err(anyhow!("新浪日K数据为空"));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_sina_quote() {
        let raw = r#"var hq_str_sz300750="宁德时代,257.00,256.40,268.90,270.10,255.80,268.89,268.90,1200000,320000000,52000,268.89,12000,268.88,8000,268.85,5000,268.80,4000,268.75,18000,268.90,9000,268.95,7000,269.00,6000,269.05,5000,269.10,2026-11-27,10:30:00,00";"#;
        let map = HashMap::from([("sz300750".to_string(), false)]);
        let q = parse_sina_line(raw, &map, "10:30:00").unwrap();
        assert_eq!(q.name, "宁德时代");
        assert_eq!(q.order_book.bids[0].volume, 520);
        assert!(!q.capital_flow.available);
    }
}
