use std::collections::HashMap;
use std::time::Duration;

use anyhow::{anyhow, Result};
use chrono::Utc;
use reqwest::Client;
use serde_json::Value;

use crate::calendar::shanghai_now;
use crate::models::{
    decimals_for_board, infer_board, normalize_symbol, symbol_code, to_eastmoney_secid,
    CapitalFlow, IntradayPoint, MarketBreadth, OrderBook, SearchCandidate, StockQuote,
};

pub fn build_http_client() -> Client {
    Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36")
        .build()
        .unwrap_or_else(|_| Client::new())
}

fn json_f64(val: Option<&Value>) -> f64 {
    match val {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn json_u64(val: Option<&Value>) -> u64 {
    match val {
        Some(Value::Number(n)) => n.as_u64().or_else(|| n.as_f64().map(|f| f.max(0.0) as u64)).unwrap_or(0),
        Some(Value::String(s)) => s.parse::<f64>().map(|f| f.max(0.0) as u64).unwrap_or(0),
        _ => 0,
    }
}

pub fn tag_order_book_anomalies(ob: &mut OrderBook) {
    let mut vols: Vec<u64> = ob
        .asks
        .iter()
        .chain(ob.bids.iter())
        .map(|l| l.volume)
        .filter(|&v| v > 0)
        .collect();
    if vols.is_empty() {
        return;
    }
    vols.sort_unstable();
    let median = vols[vols.len() / 2].max(100);
    if let Some(ask1) = ob.asks.last_mut() {
        if ask1.volume >= 3000 || (ask1.volume >= 1200 && ask1.volume >= median * 4) {
            ask1.anomaly_tag = Some("压单".to_string());
        }
    }
    if let Some(bid1) = ob.bids.first_mut() {
        if bid1.volume >= 3000 || (bid1.volume >= 1200 && bid1.volume >= median * 4) {
            bid1.anomaly_tag = Some("拖单".to_string());
        }
    }
}

pub fn compute_vwap(price: f64, volume_hands: u64, amount_yuan: f64) -> f64 {
    if volume_hands > 0 && amount_yuan > 0.0 && price > 0.0 {
        let raw = amount_yuan / (volume_hands as f64 * 100.0);
        if raw >= price * 0.5 && raw <= price * 1.5 {
            return raw;
        }
    }
    price
}

pub async fn fetch_batch_quotes(
    client: &Client,
    symbols: &[(String, bool)], // (canonical_symbol, is_index)
) -> Result<Vec<StockQuote>> {
    if symbols.is_empty() {
        return Ok(Vec::new());
    }

    let secids: Vec<String> = symbols.iter().map(|(s, _)| to_eastmoney_secid(s)).collect();
    let url = format!(
        "https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f2,f3,f4,f5,f6,f8,f10,f12,f13,f14,f15,f16,f17,f18,f62,f66,f72&secids={}",
        secids.join(",")
    );

    let resp = client.get(&url).send().await?;
    if !resp.status().is_success() {
        return Err(anyhow!("Eastmoney HTTP {}", resp.status()));
    }
    let body: Value = resp.json().await?;
    let diff = body
        .pointer("/data/diff")
        .and_then(|v| v.as_array())
        .ok_or_else(|| anyhow!("Eastmoney ulist 响应结构异常"))?;

    let is_index_map: HashMap<String, bool> = symbols.iter().cloned().collect();
    let now_str = shanghai_now(Utc::now()).format("%H:%M:%S").to_string();

    let mut quotes = Vec::with_capacity(diff.len());
    for item in diff {
        let code = item.get("f12").and_then(|v| v.as_str()).unwrap_or_default();
        let market = item.get("f13").and_then(|v| v.as_i64()).unwrap_or(1);
        let prefix = if market == 1 { "sh" } else if code.starts_with('8') || code.starts_with('4') { "bj" } else { "sz" };
        let sym = format!("{prefix}{code}");
        let is_idx = *is_index_map.get(&sym).unwrap_or(&false);
        let board = infer_board(&sym, is_idx);
        let decimals = decimals_for_board(&board);

        let prev_close = json_f64(item.get("f18"));
        let raw_price = json_f64(item.get("f2"));
        let price = if raw_price > 0.0 { raw_price } else { prev_close };
        if price <= 0.0 {
            continue;
        }
        let open = {
            let v = json_f64(item.get("f17"));
            if v > 0.0 { v } else { prev_close }
        };
        let high = {
            let v = json_f64(item.get("f15"));
            if v > 0.0 { v } else { price }
        };
        let low = {
            let v = json_f64(item.get("f16"));
            if v > 0.0 { v } else { price }
        };

        let main_flow = json_f64(item.get("f62"));
        let super_flow = json_f64(item.get("f66"));
        let big_flow = json_f64(item.get("f72"));
        let volume = json_u64(item.get("f5"));
        let amount = json_f64(item.get("f6"));
        let vwap = compute_vwap(price, volume, amount);

        quotes.push(StockQuote {
            symbol: sym,
            code: code.to_string(),
            name: item
                .get("f14")
                .and_then(|v| v.as_str())
                .unwrap_or(code)
                .to_string(),
            board,
            price,
            prev_close,
            open,
            high,
            low,
            vwap,
            change_amt: json_f64(item.get("f4")),
            change_pct: json_f64(item.get("f3")),
            volume,
            amount,
            turnover_rate: json_f64(item.get("f8")),
            vol_ratio: {
                let vr = json_f64(item.get("f10"));
                if vr > 0.0 { vr } else { 1.0 }
            },
            order_book: OrderBook::default(),
            capital_flow: CapitalFlow {
                available: !is_idx,
                main_net_inflow: main_flow,
                super_net_inflow: super_flow,
                big_net_inflow: big_flow,
                note: None,
            },
            source: "东方财富".to_string(),
            updated_at: now_str.clone(),
            decimals,
            sparkline: Vec::new(),
        });
    }

    if quotes.is_empty() {
        return Err(anyhow!("Eastmoney 返回空行情"));
    }

    Ok(quotes)
}

pub async fn fetch_intraday(client: &Client, symbol: &str) -> Result<Vec<IntradayPoint>> {
    let secid = to_eastmoney_secid(symbol);
    let url = format!(
        "https://push2his.eastmoney.com/api/qt/stock/trends2/get?fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=1&secid={secid}"
    );
    let body: Value = client.get(&url).send().await?.json().await?;
    let trends = body
        .pointer("/data/trends")
        .and_then(|v| v.as_array())
        .ok_or_else(|| anyhow!("无分时数据"))?;

    let mut pts = Vec::with_capacity(trends.len());
    for row in trends {
        let Some(line) = row.as_str() else { continue };
        let parts: Vec<&str> = line.split(',').collect();
        if parts.len() < 8 {
            continue;
        }
        let time = parts[0].split_whitespace().nth(1).unwrap_or(parts[0]).to_string();
        let price = parts[2].parse::<f64>().unwrap_or(0.0);
        let volume = parts[5].parse::<f64>().unwrap_or(0.0).max(0.0) as u64;
        let avg_price = parts[7].parse::<f64>().unwrap_or(price);
        if price > 0.0 {
            pts.push(IntradayPoint {
                time,
                price,
                avg_price,
                volume,
            });
        }
    }
    Ok(pts)
}

pub async fn search_suggest(client: &Client, query: &str) -> Result<Vec<SearchCandidate>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let url = format!(
        "https://searchapi.eastmoney.com/api/suggest/get?input={}&type=14&count=10",
        q
    );
    let body: Value = client.get(&url).send().await?.json().await?;
    let items = body
        .pointer("/QuotationCodeTable/Data")
        .and_then(|v| v.as_array())
        .ok_or_else(|| anyhow!("搜索无结果"))?;

    let mut out = Vec::new();
    for item in items {
        let code = item.get("Code").and_then(|v| v.as_str()).unwrap_or_default();
        let name = item.get("Name").and_then(|v| v.as_str()).unwrap_or_default();
        let mkt = item.get("MktNum").and_then(|v| v.as_str()).unwrap_or("");
        let sym_opt = if mkt == "1" {
            normalize_symbol(&format!("sh{code}"), false)
        } else if mkt == "0" {
            normalize_symbol(&format!("sz{code}"), false)
        } else {
            normalize_symbol(code, false)
        };
        if let Some(symbol) = sym_opt {
            let board = infer_board(&symbol, false);
            out.push(SearchCandidate {
                code: symbol_code(&symbol).to_string(),
                symbol,
                name: name.to_string(),
                board,
            });
        }
    }
    Ok(out)
}

async fn fetch_pool_count(client: &Client, endpoint: &str, date_str: &str) -> u32 {
    let url = format!(
        "https://push2ex.eastmoney.com/{endpoint}?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=0&pagesize=1&sort=fbt:asc&date={date_str}"
    );
    let Ok(resp) = client.get(&url).send().await else {
        return 0;
    };
    let Ok(body) = resp.json::<Value>().await else {
        return 0;
    };
    json_u64(body.pointer("/data/tc")) as u32
}

pub async fn fetch_market_breadth(client: &Client) -> Result<MarketBreadth> {
    let now_local = shanghai_now(Utc::now());
    let date_str = now_local.format("%Y%m%d").to_string();
    let updated_at = now_local.format("%H:%M:%S").to_string();

    let idx_url = "https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&fields=f12,f14,f6,f104,f105,f106&secids=1.000001,0.399001,0.899050";

    let (idx_res, zt_count, dt_count) = tokio::join!(
        client.get(idx_url).send(),
        fetch_pool_count(client, "getTopicZTPool", &date_str),
        fetch_pool_count(client, "getTopicDTPool", &date_str)
    );

    let resp = idx_res?;
    if !resp.status().is_success() {
        return Err(anyhow!("Eastmoney breadth HTTP {}", resp.status()));
    }
    let body: Value = resp.json().await?;
    let diff = body
        .pointer("/data/diff")
        .and_then(|v| v.as_array())
        .ok_or_else(|| anyhow!("Eastmoney 市场宽度响应异常"))?;

    let mut up_count: u32 = 0;
    let mut down_count: u32 = 0;
    let mut flat_count: u32 = 0;
    let mut total_amount_yuan: f64 = 0.0;

    for item in diff {
        up_count = up_count.saturating_add(json_u64(item.get("f104")) as u32);
        down_count = down_count.saturating_add(json_u64(item.get("f105")) as u32);
        flat_count = flat_count.saturating_add(json_u64(item.get("f106")) as u32);
        let code = item.get("f12").and_then(|v| v.as_str()).unwrap_or_default();
        if code == "000001" || code == "399001" {
            total_amount_yuan += json_f64(item.get("f6"));
        }
    }

    Ok(MarketBreadth {
        up_count,
        down_count,
        flat_count,
        limit_up_count: zt_count,
        limit_down_count: dt_count,
        total_amount_yi: total_amount_yuan / 1e8,
        updated_at,
    })
}
