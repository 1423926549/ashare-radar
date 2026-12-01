pub mod eastmoney;
pub mod sina;
pub mod tencent;

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use chrono::Utc;
use reqwest::Client;
use tokio::sync::Mutex;
use tokio::task::JoinSet;

use crate::calendar::{evaluate_session, shanghai_now};
use crate::models::{
    infer_board, symbol_code, FiveDayPoint, IndexItem, IntradayPoint, KlinePoint, MarketBreadth,
    MarketSessionStatus, SearchCandidate, StockQuote, WatchlistItem,
};
use crate::ring_buffer::{RingBuffer, TickSample};

pub struct MarketFeedCoordinator {
    client: Client,
    intraday_cache: Mutex<HashMap<String, Vec<IntradayPoint>>>,
    intraday_fetched_at: Mutex<HashMap<String, Instant>>,
    five_day_cache: Mutex<HashMap<String, (Instant, Vec<FiveDayPoint>)>>,
    kline_cache: Mutex<HashMap<String, (Instant, Vec<KlinePoint>)>>,
    breadth_cache: Mutex<Option<MarketBreadth>>,
    breadth_fetched_at: Mutex<Option<Instant>>,
    last_quotes_cache: Mutex<(Vec<StockQuote>, Vec<StockQuote>)>,
}

impl Default for MarketFeedCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

impl MarketFeedCoordinator {
    pub fn new() -> Self {
        Self {
            client: eastmoney::build_http_client(),
            intraday_cache: Mutex::new(HashMap::new()),
            intraday_fetched_at: Mutex::new(HashMap::new()),
            five_day_cache: Mutex::new(HashMap::new()),
            kline_cache: Mutex::new(HashMap::new()),
            breadth_cache: Mutex::new(None),
            breadth_fetched_at: Mutex::new(None),
            last_quotes_cache: Mutex::new((Vec::new(), Vec::new())),
        }
    }

    pub async fn fetch_all(
        &self,
        watchlist: &[WatchlistItem],
        indices_cfg: &[IndexItem],
        ring: &mut RingBuffer,
    ) -> (MarketSessionStatus, Vec<StockQuote>, Vec<StockQuote>, Option<MarketBreadth>) {
        let now_utc = Utc::now();
        let now_ms = now_utc.timestamp_millis();
        let (phase, phase_label, is_trading) = evaluate_session(now_utc);
        let server_time = shanghai_now(now_utc).format("%H:%M:%S").to_string();

        let mut query_list: Vec<(String, bool)> = indices_cfg
            .iter()
            .map(|i| (i.symbol.clone(), true))
            .collect();
        for w in watchlist {
            if !query_list.iter().any(|(s, _)| s == &w.symbol) {
                query_list.push((w.symbol.clone(), false));
            }
        }

        let t0 = Instant::now();
        let (source_name, mut all_quotes) = match eastmoney::fetch_batch_quotes(&self.client, &query_list).await {
            Ok(q) => ("东方财富主源".to_string(), q),
            Err(_) => match tencent::fetch_batch_quotes(&self.client, &query_list).await {
                Ok(q) => ("腾讯备用源".to_string(), q),
                Err(_) => match sina::fetch_batch_quotes(&self.client, &query_list).await {
                    Ok(q) => ("新浪备用源".to_string(), q),
                    Err(_) => {
                        let (mut cached_indices, mut cached_quotes) =
                            self.last_quotes_cache.lock().await.clone();
                        for q in cached_indices.iter_mut().chain(cached_quotes.iter_mut()) {
                            q.source = "上次快照缓存".to_string();
                        }
                        let intraday_map = self.intraday_cache.lock().await.clone();
                        attach_sparklines(ring, &intraday_map, &mut cached_indices);
                        attach_sparklines(ring, &intraday_map, &mut cached_quotes);
                        let session = MarketSessionStatus {
                            phase,
                            label: format!("{phase_label} · 暂未连上行情源"),
                            is_trading,
                            active_source: "行情源暂不可达（展示上次快照）".to_string(),
                            latency_ms: t0.elapsed().as_millis() as u64,
                            server_time,
                        };
                        let breadth = self.breadth_cache.lock().await.clone();
                        return (session, cached_indices, cached_quotes, breadth);
                    }
                },
            },
        };

        // Enrich 5-level order book via single batch Tencent quote call when Eastmoney primary succeeds
        if source_name == "东方财富主源" {
            let ob_syms: Vec<(String, bool)> = watchlist
                .iter()
                .map(|w| (w.symbol.clone(), false))
                .collect();
            if let Ok(qq_quotes) = tencent::fetch_batch_quotes(&self.client, &ob_syms).await {
                let mut ob_map: HashMap<String, _> = qq_quotes
                    .into_iter()
                    .map(|q| (q.symbol, q.order_book))
                    .collect();
                for q in &mut all_quotes {
                    if q.board != "指数" && q.order_book.asks.is_empty() {
                        if let Some(ob) = ob_map.remove(&q.symbol) {
                            q.order_book = ob;
                        }
                    }
                }
            }
        }

        let latency_ms = t0.elapsed().as_millis().max(1) as u64;
        push_samples(ring, &all_quotes, now_ms);

        let mut indices = Vec::new();
        for cfg in indices_cfg {
            if let Some(mut q) = all_quotes.iter().find(|x| x.symbol == cfg.symbol).cloned() {
                if q.name.trim().is_empty() || q.name == q.code {
                    q.name = cfg.name.clone();
                }
                indices.push(q);
            }
        }
        let mut quotes = Vec::new();
        for w in watchlist {
            if let Some(q) = all_quotes.iter().find(|x| x.symbol == w.symbol) {
                quotes.push(q.clone());
            }
        }

        let all_syms: Vec<String> = indices
            .iter()
            .chain(quotes.iter())
            .map(|q| q.symbol.clone())
            .collect();
        self.refresh_intraday_cache_for_symbols(&all_syms).await;
        let breadth = self.refresh_breadth_if_stale(is_trading).await;

        let intraday_map = self.intraday_cache.lock().await.clone();
        attach_sparklines(ring, &intraday_map, &mut indices);
        attach_sparklines(ring, &intraday_map, &mut quotes);

        {
            let mut cache = self.last_quotes_cache.lock().await;
            *cache = (indices.clone(), quotes.clone());
        }

        let session = MarketSessionStatus {
            phase,
            label: phase_label.to_string(),
            is_trading,
            active_source: source_name,
            latency_ms,
            server_time,
        };
        (session, indices, quotes, breadth)
    }

    async fn refresh_breadth_if_stale(&self, is_trading: bool) -> Option<MarketBreadth> {
        let ttl = Duration::from_secs(if is_trading { 15 } else { 60 });
        let is_stale = {
            let fetched_at = self.breadth_fetched_at.lock().await;
            fetched_at.is_none_or(|t| Instant::now().saturating_duration_since(t) >= ttl)
        };
        if is_stale {
            if let Ok(b) = eastmoney::fetch_market_breadth(&self.client).await {
                *self.breadth_cache.lock().await = Some(b);
                *self.breadth_fetched_at.lock().await = Some(Instant::now());
            }
        }
        self.breadth_cache.lock().await.clone()
    }

    async fn refresh_intraday_cache_for_symbols(&self, symbols: &[String]) {
        let now = Instant::now();
        let stale: Vec<String> = {
            let fetched_at = self.intraday_fetched_at.lock().await;
            let mut seen = HashSet::new();
            let mut out = Vec::new();
            for sym in symbols {
                if !seen.insert(sym.clone()) {
                    continue;
                }
                let need = fetched_at
                    .get(sym)
                    .is_none_or(|t| now.saturating_duration_since(*t) >= Duration::from_secs(60));
                if need {
                    out.push(sym.clone());
                    if out.len() >= 32 {
                        break;
                    }
                }
            }
            out
        };

        if stale.is_empty() {
            return;
        }

        let mut join_set = JoinSet::new();
        for sym in stale {
            let client = self.client.clone();
            join_set.spawn(async move {
                let pts = match tencent::fetch_intraday(&client, &sym).await {
                    Ok(p) if !p.is_empty() => Some(p),
                    _ => match eastmoney::fetch_intraday(&client, &sym).await {
                        Ok(p) if !p.is_empty() => Some(p),
                        _ => None,
                    },
                };
                (sym, pts)
            });
        }

        let mut updates = Vec::new();
        while let Some(res) = join_set.join_next().await {
            if let Ok((sym, Some(pts))) = res {
                updates.push((sym, pts));
            }
        }

        if !updates.is_empty() {
            let mut cache = self.intraday_cache.lock().await;
            let mut fetched_at = self.intraday_fetched_at.lock().await;
            let done_at = Instant::now();
            for (sym, pts) in updates {
                cache.insert(sym.clone(), pts);
                fetched_at.insert(sym, done_at);
            }
        }
    }

    pub async fn fetch_intraday(&self, symbol: &str) -> Vec<IntradayPoint> {
        if let Ok(pts) = tencent::fetch_intraday(&self.client, symbol).await {
            if !pts.is_empty() {
                self.intraday_cache.lock().await.insert(symbol.to_string(), pts.clone());
                self.intraday_fetched_at.lock().await.insert(symbol.to_string(), Instant::now());
                return pts;
            }
        }

        if let Ok(pts) = eastmoney::fetch_intraday(&self.client, symbol).await {
            if !pts.is_empty() {
                self.intraday_cache.lock().await.insert(symbol.to_string(), pts.clone());
                self.intraday_fetched_at.lock().await.insert(symbol.to_string(), Instant::now());
                return pts;
            }
        }

        let cache = self.intraday_cache.lock().await;
        cache.get(symbol).cloned().unwrap_or_default()
    }

    pub async fn fetch_5day(&self, symbol: &str) -> Vec<FiveDayPoint> {
        let now = Instant::now();
        {
            let cache = self.five_day_cache.lock().await;
            if let Some((ts, pts)) = cache.get(symbol) {
                if now.saturating_duration_since(*ts) < Duration::from_secs(60) {
                    return pts.clone();
                }
            }
        }
        if let Ok(pts) = tencent::fetch_5day_intraday(&self.client, symbol).await {
            self.five_day_cache
                .lock()
                .await
                .insert(symbol.to_string(), (Instant::now(), pts.clone()));
            return pts;
        }
        self.five_day_cache
            .lock()
            .await
            .get(symbol)
            .map(|(_, pts)| pts.clone())
            .unwrap_or_default()
    }

    pub async fn fetch_kline(&self, symbol: &str) -> Vec<KlinePoint> {
        let now = Instant::now();
        {
            let cache = self.kline_cache.lock().await;
            if let Some((ts, pts)) = cache.get(symbol) {
                if now.saturating_duration_since(*ts) < Duration::from_secs(300) {
                    return pts.clone();
                }
            }
        }
        let fetched = match tencent::fetch_daily_kline(&self.client, symbol, 60).await {
            Ok(pts) if !pts.is_empty() => Ok(pts),
            _ => sina::fetch_daily_kline(&self.client, symbol, 60).await,
        };
        if let Ok(pts) = fetched {
            self.kline_cache
                .lock()
                .await
                .insert(symbol.to_string(), (Instant::now(), pts.clone()));
            return pts;
        }
        self.kline_cache
            .lock()
            .await
            .get(symbol)
            .map(|(_, pts)| pts.clone())
            .unwrap_or_default()
    }

    pub async fn search_symbols(&self, query: &str) -> Vec<SearchCandidate> {
        if let Ok(list) = eastmoney::search_suggest(&self.client, query).await {
            if !list.is_empty() {
                return list;
            }
        }
        offline_catalog_search(query)
    }
}

fn push_samples(ring: &mut RingBuffer, quotes: &[StockQuote], now_ms: i64) {
    for q in quotes {
        ring.push(
            &q.symbol,
            TickSample {
                timestamp_ms: now_ms,
                price: q.price,
                volume: q.volume,
                high: q.high,
                low: q.low,
            },
        );
    }
}

fn attach_sparklines(
    ring: &RingBuffer,
    intraday_map: &HashMap<String, Vec<IntradayPoint>>,
    quotes: &mut [StockQuote],
) {
    for q in quotes {
        if let Some(pts) = intraday_map.get(&q.symbol) {
            if let Some(last_pt) = pts.last() {
                if last_pt.avg_price > 0.0 {
                    q.vwap = last_pt.avg_price;
                }
            }
            if pts.len() >= 2 {
                let mut sp: Vec<f64> = pts.iter().map(|p| p.price).collect();
                if let Some(last) = sp.last_mut() {
                    if q.price > 0.0 {
                        *last = q.price;
                    }
                }
                q.sparkline = sp;
                continue;
            }
        }
        let sp = ring.recent_sparkline(&q.symbol, 24);
        if sp.len() >= 2 {
            q.sparkline = sp;
        } else if q.sparkline.is_empty() {
            q.sparkline = vec![q.prev_close, q.price];
        }
    }
}

fn offline_catalog_search(query: &str) -> Vec<SearchCandidate> {
    let catalog: &[(&str, &str)] = &[
        ("sh600519", "贵州茅台"),
        ("sz300750", "宁德时代"),
        ("sh688981", "中芯国际"),
        ("sh600036", "招商银行"),
        ("sz002594", "比亚迪"),
        ("sh601138", "工业富联"),
        ("sh510300", "沪深300ETF"),
        ("sh588000", "科创50ETF"),
        ("sz000858", "五粮液"),
        ("sh601318", "中国平安"),
        ("sh600900", "长江电力"),
        ("sh601899", "紫金矿业"),
        ("sz000333", "美的集团"),
        ("sz300059", "东方财富"),
        ("sh600030", "中信证券"),
        ("sh601127", "赛力斯"),
        ("sz002475", "立讯精密"),
        ("sh688256", "寒武纪"),
        ("sh510050", "上证50ETF"),
        ("sz159915", "创业板ETF"),
        ("sh512100", "中证1000ETF"),
        ("sh518880", "黄金ETF"),
    ];
    let q = query.trim().to_lowercase();
    catalog
        .iter()
        .filter(|(sym, name)| {
            q.is_empty()
                || sym.contains(&q)
                || symbol_code(sym).contains(&q)
                || name.to_lowercase().contains(&q)
        })
        .take(10)
        .map(|(sym, name)| SearchCandidate {
            symbol: (*sym).to_string(),
            code: symbol_code(sym).to_string(),
            name: (*name).to_string(),
            board: infer_board(sym, false),
        })
        .collect()
}
