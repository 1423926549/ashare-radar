use std::collections::HashMap;

use anyhow::{anyhow, Result};
use chrono::Utc;
use encoding_rs::GBK;
use reqwest::Client;

use crate::calendar::shanghai_now;
use crate::market::eastmoney::tag_order_book_anomalies;
use crate::models::{
    decimals_for_board, infer_board, symbol_code, CapitalFlow, IntradayPoint, OrderBook,
    OrderBookLevel, StockQuote,
};

fn parse_f64(parts: &[&str], idx: usize) -> f64 {
    parts.get(idx).and_then(|s| s.trim().parse::<f64>().ok()).unwrap_or(0.0)
}

fn parse_u64(parts: &[&str], idx: usize) -> u64 {
    parts
        .get(idx)
        .and_then(|s| s.trim().parse::<f64>().ok())
        .map(|v| v.max(0.0) as u64)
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
    let url = format!("https://qt.gtimg.cn/q={}", query_syms.join(","));
    let bytes = client.get(&url).send().await?.bytes().await?;
    let (decoded, _, _) = GBK.decode(&bytes);

    let is_index_map: HashMap<String, bool> = symbols.iter().cloned().collect();
    let now_str = shanghai_now(Utc::now()).format("%H:%M:%S").to_string();

    let mut out = Vec::new();
    for line in decoded.split(';') {
        if let Some(q) = parse_tencent_line(line, &is_index_map, &now_str) {
            out.push(q);
        }
    }
    if out.is_empty() {
        return Err(anyhow!("腾讯行情返回为空"));
    }
    Ok(out)
}

pub fn parse_tencent_line(
    line: &str,
    is_index_map: &HashMap<String, bool>,
    now_str: &str,
) -> Option<StockQuote> {
    let trimmed = line.trim();
    let eq_idx = trimmed.find('=')?;
    let key = trimmed[..eq_idx].trim();
    let sym = key.strip_prefix("v_").unwrap_or(key).to_ascii_lowercase();
    let payload = trimmed[eq_idx + 1..].trim().trim_matches('"');
    if payload.is_empty() {
        return None;
    }

    let parts: Vec<&str> = payload.split('~').collect();
    if parts.len() < 36 {
        return None;
    }

    let name = parts[1].trim().to_string();
    let code = symbol_code(&sym).to_string();
    let is_idx = *is_index_map.get(&sym).unwrap_or(&false);
    let board = infer_board(&sym, is_idx);
    let decimals = decimals_for_board(&board);

    let prev_close = parse_f64(&parts, 4);
    let raw_price = parse_f64(&parts, 3);
    let price = if raw_price > 0.0 { raw_price } else { prev_close };
    if price <= 0.0 {
        return None;
    }

    let open = {
        let v = parse_f64(&parts, 5);
        if v > 0.0 { v } else { prev_close }
    };
    let high = {
        let v = parse_f64(&parts, 33);
        if v > 0.0 { v } else { price }
    };
    let low = {
        let v = parse_f64(&parts, 34);
        if v > 0.0 { v } else { price }
    };

    let mut ob = if !is_idx {
        let asks = vec![
            OrderBookLevel { level: "卖5".into(), price: parse_f64(&parts, 27), volume: parse_u64(&parts, 28), anomaly_tag: None },
            OrderBookLevel { level: "卖4".into(), price: parse_f64(&parts, 25), volume: parse_u64(&parts, 26), anomaly_tag: None },
            OrderBookLevel { level: "卖3".into(), price: parse_f64(&parts, 23), volume: parse_u64(&parts, 24), anomaly_tag: None },
            OrderBookLevel { level: "卖2".into(), price: parse_f64(&parts, 21), volume: parse_u64(&parts, 22), anomaly_tag: None },
            OrderBookLevel { level: "卖1".into(), price: parse_f64(&parts, 19), volume: parse_u64(&parts, 20), anomaly_tag: None },
        ];
        let bids = vec![
            OrderBookLevel { level: "买1".into(), price: parse_f64(&parts, 9), volume: parse_u64(&parts, 10), anomaly_tag: None },
            OrderBookLevel { level: "买2".into(), price: parse_f64(&parts, 11), volume: parse_u64(&parts, 12), anomaly_tag: None },
            OrderBookLevel { level: "买3".into(), price: parse_f64(&parts, 13), volume: parse_u64(&parts, 14), anomaly_tag: None },
            OrderBookLevel { level: "买4".into(), price: parse_f64(&parts, 15), volume: parse_u64(&parts, 16), anomaly_tag: None },
            OrderBookLevel { level: "买5".into(), price: parse_f64(&parts, 17), volume: parse_u64(&parts, 18), anomaly_tag: None },
        ];
        OrderBook { asks, bids }
    } else {
        OrderBook::default()
    };
    tag_order_book_anomalies(&mut ob);

    let vol_ratio = {
        let vr = parse_f64(&parts, 49);
        if vr > 0.0 { vr } else { 1.0 }
    };

    Some(StockQuote {
        symbol: sym,
        code,
        name,
        board,
        price,
        prev_close,
        open,
        high,
        low,
        change_amt: parse_f64(&parts, 31),
        change_pct: parse_f64(&parts, 32),
        volume: parse_u64(&parts, 6),
        amount: parse_f64(&parts, 37) * 10_000.0,
        turnover_rate: parse_f64(&parts, 38),
        vol_ratio,
        order_book: ob,
        capital_flow: CapitalFlow {
            available: false,
            main_net_inflow: 0.0,
            super_net_inflow: 0.0,
            big_net_inflow: 0.0,
            note: Some("已降级至腾讯备用源，主力资金流暂不可用".to_string()),
        },
        source: "腾讯备用源".to_string(),
        updated_at: now_str.to_string(),
        decimals,
        sparkline: Vec::new(),
    })
}

pub async fn fetch_intraday(client: &Client, symbol: &str) -> Result<Vec<IntradayPoint>> {
    let url = format!("https://web.ifzq.gtimg.cn/appstock/app/minute/query?code={symbol}");
    let body: serde_json::Value = client.get(&url).send().await?.json().await?;
    parse_tencent_intraday(symbol, &body)
}

pub fn parse_tencent_intraday(symbol: &str, body: &serde_json::Value) -> Result<Vec<IntradayPoint>> {
    let arr = body
        .pointer(&format!("/data/{symbol}/data/data"))
        .and_then(|v| v.as_array())
        .ok_or_else(|| anyhow!("腾讯分时返回结构异常"))?;

    let mut pts = Vec::with_capacity(arr.len());
    let mut sum_price = 0.0;
    let mut prev_cum_vol = 0_u64;

    for item in arr {
        let Some(line) = item.as_str() else { continue };
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 {
            continue;
        }
        let raw_t = parts[0];
        let time = if raw_t.len() == 4 {
            format!("{}:{}", &raw_t[..2], &raw_t[2..])
        } else {
            raw_t.to_string()
        };
        let price = parts[1].parse::<f64>().unwrap_or(0.0);
        if price <= 0.0 {
            continue;
        }
        let cum_vol = parts[2].parse::<f64>().unwrap_or(0.0).max(0.0) as u64;
        let cum_amount = parts.get(3).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);

        sum_price += price;
        let running_avg = sum_price / (pts.len() as f64 + 1.0);
        let raw_avg = if cum_vol > 0 && cum_amount > 0.0 {
            cum_amount / (cum_vol as f64 * 100.0)
        } else {
            running_avg
        };
        let avg_price = if raw_avg >= price * 0.5 && raw_avg <= price * 1.5 {
            raw_avg
        } else {
            running_avg
        };

        let bar_vol = cum_vol.saturating_sub(prev_cum_vol);
        prev_cum_vol = cum_vol;

        pts.push(IntradayPoint {
            time,
            price,
            avg_price,
            volume: bar_vol,
        });
    }

    if pts.is_empty() {
        return Err(anyhow!("腾讯分时数据为空"));
    }
    Ok(pts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_tencent_quote() {
        let raw = r#"v_sh600519="1~贵州茅台~600519~1546.80~1528.00~1530.00~28450~15000~13450~1546.80~320~1546.50~120~1546.00~90~1545.50~80~1545.00~50~1547.00~110~1547.50~130~1548.00~95~1548.50~60~1549.00~45~0~20261127103000~18.80~1.23~1551.20~1524.50~1546.80/28450/439800~28450~43980~0.42~22.5~~~~~~~~~~1.38";"#;
        let map = HashMap::from([("sh600519".to_string(), false)]);
        let q = parse_tencent_line(raw, &map, "10:30:00").unwrap();
        assert_eq!(q.name, "贵州茅台");
        assert!((q.price - 1546.80).abs() < 1e-6);
        assert!(!q.capital_flow.available);
        assert_eq!(q.order_book.bids[0].volume, 320);
    }

    #[test]
    fn test_parse_tencent_intraday() {
        let payload = serde_json::json!({
            "data": {
                "sh588000": {
                    "data": {
                        "data": [
                            "0930 1.243 253256 31479721.00",
                            "0931 1.246 400000 49780000.00"
                        ]
                    }
                }
            }
        });
        let pts = parse_tencent_intraday("sh588000", &payload).unwrap();
        assert_eq!(pts.len(), 2);
        assert_eq!(pts[0].time, "09:30");
        assert!((pts[0].price - 1.243).abs() < 1e-6);
        assert!((pts[0].avg_price - 1.243).abs() < 1e-4);
        assert_eq!(pts[1].time, "09:31");
        assert_eq!(pts[1].volume, 146744);
    }
}
