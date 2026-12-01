use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ashare_core::alert_engine::AlertEngine;
use ashare_core::market::MarketFeedCoordinator;
use ashare_core::models::{
    normalize_symbol, AlertEvent, AlertRule, AppSettings, BackupBundle, FiveDayPoint, Holding,
    IntradayPoint, KlinePoint, MarketBreadth, MarketSessionStatus, SearchCandidate, SessionPhase,
    StockQuote, WatchlistItem, WsBroadcast,
};
use ashare_core::notifier::{send_email_alert, send_test_email, send_test_webhook, send_webhook_alert};
use ashare_core::ring_buffer::RingBuffer;
use ashare_core::storage::Storage;
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{ConnectInfo, Path, Query, Request, State, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, Mutex, Notify, RwLock};
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};
use tracing::{error, info, warn};

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub data_dir: PathBuf,
    pub web_dir: Option<PathBuf>,
    pub host_override: Option<String>,
    pub port_override: Option<u16>,
    pub fallback_ephemeral_port: bool,
    pub warm_up_async: bool,
}

pub struct StartedServer {
    pub addr: SocketAddr,
    pub tx: broadcast::Sender<WsBroadcast>,
    pub initial_settings: AppSettings,
    pub join_handle: tokio::task::JoinHandle<anyhow::Result<()>>,
}

#[derive(Debug, Clone, Serialize)]
struct SnapshotCache {
    session: MarketSessionStatus,
    indices: Vec<StockQuote>,
    quotes: Vec<StockQuote>,
    breadth: Option<MarketBreadth>,
}

impl Default for SnapshotCache {
    fn default() -> Self {
        Self {
            session: MarketSessionStatus {
                phase: SessionPhase::PreMarket,
                label: "初始化中".to_string(),
                is_trading: false,
                active_source: "初始化".to_string(),
                latency_ms: 0,
                server_time: "--:--:--".to_string(),
            },
            indices: Vec::new(),
            quotes: Vec::new(),
            breadth: None,
        }
    }
}

struct AppState {
    storage: Storage,
    feed: MarketFeedCoordinator,
    ring: Mutex<RingBuffer>,
    alert_engine: Mutex<AlertEngine>,
    snapshot: RwLock<SnapshotCache>,
    tx: broadcast::Sender<WsBroadcast>,
    wake: Notify,
}

#[derive(Debug, Serialize)]
struct ApiError {
    error: String,
}

fn err_resp(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Json<ApiError>) {
    (status, Json(ApiError { error: msg.into() }))
}

pub async fn start_server(cfg: ServerConfig) -> anyhow::Result<StartedServer> {
    let db_path = cfg.data_dir.join("ashare-radar.db");
    let storage = Storage::open(&db_path)?;

    let settings = storage.get_settings()?;
    let host = cfg.host_override.unwrap_or_else(|| {
        if settings.lan_access {
            "0.0.0.0".to_string()
        } else {
            "127.0.0.1".to_string()
        }
    });
    let port = cfg.port_override.unwrap_or(settings.port);

    let (tx, _) = broadcast::channel::<WsBroadcast>(128);
    let state = Arc::new(AppState {
        storage,
        feed: MarketFeedCoordinator::new(),
        ring: Mutex::new(RingBuffer::new()),
        alert_engine: Mutex::new(AlertEngine::new()),
        snapshot: RwLock::new(SnapshotCache::default()),
        tx: tx.clone(),
        wake: Notify::new(),
    });

    if cfg.warm_up_async {
        let bg_state = Arc::clone(&state);
        tokio::spawn(async move {
            run_poll_cycle(&bg_state).await;
            background_poller(bg_state).await;
        });
    } else {
        // Initial synchronous quote warm-up before accepting traffic
        run_poll_cycle(&state).await;

        // Background polling loop
        let bg_state = Arc::clone(&state);
        tokio::spawn(async move {
            background_poller(bg_state).await;
        });
    }

    let api_router = Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/auth/verify", post(verify_passcode_handler))
        .route("/api/bootstrap", get(bootstrap_handler))
        .route("/api/search", get(search_handler))
        .route("/api/stocks/:symbol/intraday", get(intraday_handler))
        .route("/api/stocks/:symbol/intraday-5d", get(intraday_5d_handler))
        .route("/api/stocks/:symbol/kline", get(kline_handler))
        .route("/api/watchlist", post(add_watchlist_handler))
        .route("/api/watchlist/batch", post(batch_watchlist_handler))
        .route("/api/watchlist/reorder", put(reorder_watchlist_handler))
        .route("/api/watchlist/:symbol/group", patch(update_watchlist_group_handler))
        .route("/api/watchlist/:symbol", delete(delete_watchlist_handler))
        .route("/api/holdings/:symbol", put(upsert_holding_handler))
        .route("/api/holdings/:symbol", delete(delete_holding_handler))
        .route("/api/rules", post(create_rule_handler))
        .route("/api/rules/:id", put(update_rule_handler))
        .route("/api/rules/:id/toggle", patch(toggle_rule_handler))
        .route("/api/rules/:id", delete(delete_rule_handler))
        .route("/api/alerts", get(list_alerts_handler))
        .route("/api/alerts/:id/read", post(mark_alert_read_handler))
        .route("/api/alerts/read-all", post(mark_all_read_handler))
        .route("/api/settings", get(get_settings_handler))
        .route("/api/settings", put(save_settings_handler))
        .route("/api/settings/test-email", post(test_email_handler))
        .route("/api/settings/test-webhook", post(test_webhook_handler))
        .route("/api/backup/export", get(export_backup_handler))
        .route("/api/backup/import", post(import_backup_handler))
        .route("/ws", get(ws_handler))
        .layer(middleware::from_fn_with_state(
            Arc::clone(&state),
            auth_middleware,
        ));

    let mut app = Router::new().merge(api_router);
    if let Some(web_dir) = cfg.web_dir.filter(|d| d.exists()) {
        info!("Serving frontend static files from {}", web_dir.display());
        let serve = ServeDir::new(&web_dir).fallback(ServeFile::new(web_dir.join("index.html")));
        app = app.fallback_service(serve);
    }

    let app = app.layer(CorsLayer::permissive()).with_state(state);

    let desired_addr: SocketAddr = format!("{host}:{port}").parse()?;
    let listener = match tokio::net::TcpListener::bind(desired_addr).await {
        Ok(l) => l,
        Err(err) if cfg.fallback_ephemeral_port => {
            warn!("Port {desired_addr} unavailable ({err}), binding ephemeral 127.0.0.1:0");
            tokio::net::TcpListener::bind("127.0.0.1:0").await?
        }
        Err(err) => return Err(err.into()),
    };

    let bound_addr = listener.local_addr()?;
    info!("A-Share Radar server listening on http://{bound_addr}");

    let join_handle = tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await?;
        Ok(())
    });

    Ok(StartedServer {
        addr: bound_addr,
        tx,
        initial_settings: settings,
        join_handle,
    })
}

pub fn resolve_web_dist_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("ASHARE_WEB_DIR") {
        return PathBuf::from(dir);
    }
    let cwd_dist = PathBuf::from("web/dist");
    if cwd_dist.exists() {
        return cwd_dist;
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(root) = exe.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
            let candidate = root.join("web/dist");
            if candidate.exists() {
                return candidate;
            }
        }
    }
    cwd_dist
}

async fn background_poller(state: Arc<AppState>) {
    loop {
        let settings = state.storage.get_settings().unwrap_or_default();
        let is_trading = state.snapshot.read().await.session.is_trading;

        let wait_secs = if is_trading {
            settings.poll_interval_secs.clamp(2, 60)
        } else {
            30
        };

        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(wait_secs)) => {}
            _ = state.wake.notified() => {}
        }

        run_poll_cycle(&state).await;
    }
}

async fn run_poll_cycle(state: &Arc<AppState>) {
    let settings = match state.storage.get_settings() {
        Ok(s) => s,
        Err(e) => {
            error!("Failed to load settings: {e}");
            return;
        }
    };
    let watchlist = state.storage.list_watchlist().unwrap_or_default();
    let holdings = state.storage.list_holdings().unwrap_or_default();
    let rules = state.storage.list_rules().unwrap_or_default();

    let (session, indices, quotes, breadth) = {
        let mut ring = state.ring.lock().await;
        state
            .feed
            .fetch_all(&watchlist, &settings.indices, &mut ring)
            .await
    };

    for q in &quotes {
        if let Some(w) = watchlist.iter().find(|w| w.symbol == q.symbol) {
            if w.name == w.code && q.name != q.code {
                let _ = state.storage.update_watchlist_name(&q.symbol, &q.name);
            }
        }
    }

    let now_ms = Utc::now().timestamp_millis();
    let (events, peak_updates) = {
        let ring = state.ring.lock().await;
        let mut engine = state.alert_engine.lock().await;
        engine.evaluate_batch(&quotes, &rules, &holdings, &ring, &settings, now_ms)
    };

    for (sym, peak) in peak_updates {
        let _ = state.storage.update_holding_peak(&sym, peak);
    }

    {
        let mut snap = state.snapshot.write().await;
        snap.session = session.clone();
        snap.indices = indices.clone();
        snap.quotes = quotes.clone();
        snap.breadth = breadth.clone();
    }

    let _ = state.tx.send(WsBroadcast::QuoteSnapshot {
        session,
        indices,
        quotes,
        breadth,
    });

    for ev in events {
        if let Err(e) = state.storage.insert_alert(&ev) {
            error!("Failed to persist alert: {e}");
        }
        let _ = state.tx.send(WsBroadcast::AlertTriggered(ev.clone()));
        dispatch_external_notifications(&settings, &ev);
    }
}

fn dispatch_external_notifications(settings: &AppSettings, event: &AlertEvent) {
    if settings.smtp.enabled && settings.email_severities.contains(&event.severity) {
        let smtp = settings.smtp.clone();
        let ev = event.clone();
        tokio::spawn(async move {
            if let Err(e) = send_email_alert(&smtp, &ev).await {
                warn!("Email alert delivery failed: {e}");
            }
        });
    }
    if settings.webhook.enabled && settings.webhook.severities.contains(&event.severity) {
        let webhook = settings.webhook.clone();
        let ev = event.clone();
        tokio::spawn(async move {
            if let Err(e) = send_webhook_alert(&webhook, &ev).await {
                warn!("Webhook alert delivery failed: {e}");
            }
        });
    }
}

async fn auth_middleware(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path();
    if path == "/api/health" || path == "/api/auth/verify" {
        return next.run(req).await;
    }

    if addr.ip().is_loopback() {
        return next.run(req).await;
    }

    let settings = state.storage.get_settings().unwrap_or_default();
    if !settings.lan_access || settings.lan_passcode.is_empty() {
        return next.run(req).await;
    }

    let header_code = req
        .headers()
        .get("x-access-passcode")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let query_code = req
        .uri()
        .query()
        .and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("passcode=")))
        .unwrap_or("");

    if header_code == settings.lan_passcode || query_code == settings.lan_passcode {
        next.run(req).await
    } else {
        (
            StatusCode::UNAUTHORIZED,
            Json(ApiError {
                error: "需要局域网访问口令".to_string(),
            }),
        )
            .into_response()
    }
}

async fn health_handler() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true, "service": "ashare-radar" }))
}

#[derive(Deserialize)]
struct VerifyPasscodeReq {
    passcode: String,
}

async fn verify_passcode_handler(
    State(state): State<Arc<AppState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Json(body): Json<VerifyPasscodeReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    if addr.ip().is_loopback() {
        return Ok(Json(serde_json::json!({ "ok": true })));
    }
    let settings = state
        .storage
        .get_settings()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if !settings.lan_access || settings.lan_passcode.is_empty() || body.passcode == settings.lan_passcode {
        Ok(Json(serde_json::json!({ "ok": true })))
    } else {
        Err(err_resp(StatusCode::UNAUTHORIZED, "访问口令错误"))
    }
}

#[derive(Serialize)]
struct BootstrapPayload {
    session: MarketSessionStatus,
    indices: Vec<StockQuote>,
    quotes: Vec<StockQuote>,
    breadth: Option<MarketBreadth>,
    watchlist: Vec<WatchlistItem>,
    holdings: Vec<Holding>,
    rules: Vec<AlertRule>,
    alerts: Vec<AlertEvent>,
    settings: AppSettings,
}

async fn bootstrap_handler(
    State(state): State<Arc<AppState>>,
) -> Result<Json<BootstrapPayload>, (StatusCode, Json<ApiError>)> {
    let snap = state.snapshot.read().await.clone();
    let watchlist = state
        .storage
        .list_watchlist()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let holdings = state
        .storage
        .list_holdings()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let rules = state
        .storage
        .list_rules()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let alerts = state
        .storage
        .list_alerts(100)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let settings = state
        .storage
        .get_settings()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .masked();

    Ok(Json(BootstrapPayload {
        session: snap.session,
        indices: snap.indices,
        quotes: snap.quotes,
        breadth: snap.breadth,
        watchlist,
        holdings,
        rules,
        alerts,
        settings,
    }))
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
}

async fn search_handler(
    State(state): State<Arc<AppState>>,
    Query(params): Query<SearchQuery>,
) -> Json<Vec<SearchCandidate>> {
    let q = params.q.unwrap_or_default();
    Json(state.feed.search_symbols(&q).await)
}

async fn intraday_handler(
    State(state): State<Arc<AppState>>,
    Path(symbol): Path<String>,
) -> Json<Vec<IntradayPoint>> {
    Json(state.feed.fetch_intraday(&symbol).await)
}

async fn intraday_5d_handler(
    State(state): State<Arc<AppState>>,
    Path(symbol): Path<String>,
) -> Json<Vec<FiveDayPoint>> {
    Json(state.feed.fetch_5day(&symbol).await)
}

async fn kline_handler(
    State(state): State<Arc<AppState>>,
    Path(symbol): Path<String>,
) -> Json<Vec<KlinePoint>> {
    Json(state.feed.fetch_kline(&symbol).await)
}

#[derive(Deserialize)]
struct ReorderWatchlistReq {
    symbols: Vec<String>,
}

async fn reorder_watchlist_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ReorderWatchlistReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    state
        .storage
        .reorder_watchlist(&req.symbols)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct UpdateGroupReq {
    group_name: String,
}

async fn update_watchlist_group_handler(
    State(state): State<Arc<AppState>>,
    Path(symbol): Path<String>,
    Json(req): Json<UpdateGroupReq>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    state
        .storage
        .update_watchlist_group(&symbol, &req.group_name)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct AddWatchlistReq {
    symbol: String,
    name: Option<String>,
    group_name: Option<String>,
}

async fn add_watchlist_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<AddWatchlistReq>,
) -> Result<Json<WatchlistItem>, (StatusCode, Json<ApiError>)> {
    let item = state
        .storage
        .upsert_watchlist_item(
            &req.symbol,
            req.name.as_deref().unwrap_or(""),
            req.group_name.as_deref().unwrap_or(""),
        )
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    run_poll_cycle(&state).await;
    state.wake.notify_one();
    Ok(Json(item))
}

#[derive(Deserialize)]
struct BatchWatchlistReq {
    codes: String,
    group_name: Option<String>,
}

#[derive(Serialize)]
struct BatchWatchlistResp {
    added: Vec<WatchlistItem>,
    invalid: Vec<String>,
}

async fn batch_watchlist_handler(
    State(state): State<Arc<AppState>>,
    Json(req): Json<BatchWatchlistReq>,
) -> Json<BatchWatchlistResp> {
    let mut added = Vec::new();
    let mut invalid = Vec::new();
    let grp = req.group_name.as_deref().unwrap_or("");

    for token in req
        .codes
        .split(|c: char| c == ',' || c == '，' || c == ';' || c.is_whitespace())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if normalize_symbol(token, false).is_some() {
            if let Ok(item) = state.storage.upsert_watchlist_item(token, "", grp) {
                added.push(item);
            }
        } else {
            invalid.push(token.to_string());
        }
    }

    if !added.is_empty() {
        run_poll_cycle(&state).await;
        state.wake.notify_one();
    }

    Json(BatchWatchlistResp { added, invalid })
}

async fn delete_watchlist_handler(
    State(state): State<Arc<AppState>>,
    Path(symbol): Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    state
        .storage
        .delete_watchlist_item(&symbol)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    run_poll_cycle(&state).await;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct UpsertHoldingReq {
    cost_price: f64,
    shares: f64,
    trailing_stop_pct: f64,
}

async fn upsert_holding_handler(
    State(state): State<Arc<AppState>>,
    Path(symbol): Path<String>,
    Json(req): Json<UpsertHoldingReq>,
) -> Result<Json<Holding>, (StatusCode, Json<ApiError>)> {
    if req.cost_price <= 0.0 || req.shares <= 0.0 {
        return Err(err_resp(StatusCode::BAD_REQUEST, "成本价和持仓股数必须大于 0"));
    }
    let h = state
        .storage
        .upsert_holding(&symbol, req.cost_price, req.shares, req.trailing_stop_pct.max(0.1))
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(h))
}

async fn delete_holding_handler(
    State(state): State<Arc<AppState>>,
    Path(symbol): Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    state
        .storage
        .delete_holding(&symbol)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn create_rule_handler(
    State(state): State<Arc<AppState>>,
    Json(rule): Json<AlertRule>,
) -> Result<Json<AlertRule>, (StatusCode, Json<ApiError>)> {
    let saved = state
        .storage
        .upsert_rule(rule)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(saved))
}

async fn update_rule_handler(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(mut rule): Json<AlertRule>,
) -> Result<Json<AlertRule>, (StatusCode, Json<ApiError>)> {
    rule.id = id;
    let saved = state
        .storage
        .upsert_rule(rule)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(saved))
}

async fn toggle_rule_handler(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let enabled = state
        .storage
        .toggle_rule(&id)
        .map_err(|e| err_resp(StatusCode::NOT_FOUND, e.to_string()))?;
    Ok(Json(serde_json::json!({ "id": id, "enabled": enabled })))
}

async fn delete_rule_handler(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    state
        .storage
        .delete_rule(&id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn list_alerts_handler(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<AlertEvent>>, (StatusCode, Json<ApiError>)> {
    let list = state
        .storage
        .list_alerts(100)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(list))
}

async fn mark_alert_read_handler(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    state
        .storage
        .mark_alert_read(&id)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn mark_all_read_handler(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    state
        .storage
        .mark_all_alerts_read()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn get_settings_handler(
    State(state): State<Arc<AppState>>,
) -> Result<Json<AppSettings>, (StatusCode, Json<ApiError>)> {
    let s = state
        .storage
        .get_settings()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(s.masked()))
}

async fn save_settings_handler(
    State(state): State<Arc<AppState>>,
    Json(next): Json<AppSettings>,
) -> Result<Json<AppSettings>, (StatusCode, Json<ApiError>)> {
    let saved = state
        .storage
        .save_settings(next)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    run_poll_cycle(&state).await;
    state.wake.notify_one();
    Ok(Json(saved.masked()))
}

async fn test_email_handler(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let settings = state
        .storage
        .get_settings()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    send_test_email(&settings.smtp)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true, "message": "测试邮件发送成功" })))
}

async fn test_webhook_handler(
    State(state): State<Arc<AppState>>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    let settings = state
        .storage
        .get_settings()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    send_test_webhook(&settings.webhook)
        .await
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(serde_json::json!({ "ok": true, "message": "Webhook 测试消息发送成功" })))
}

async fn export_backup_handler(
    State(state): State<Arc<AppState>>,
) -> Result<(HeaderMap, Json<BackupBundle>), (StatusCode, Json<ApiError>)> {
    let bundle = state
        .storage
        .export_backup()
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let mut headers = HeaderMap::new();
    headers.insert(
        axum::http::header::CONTENT_DISPOSITION,
        "attachment; filename=\"ashare-radar-backup.json\"".parse().unwrap(),
    );
    Ok((headers, Json(bundle)))
}

async fn import_backup_handler(
    State(state): State<Arc<AppState>>,
    Json(bundle): Json<BackupBundle>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<ApiError>)> {
    state
        .storage
        .import_backup(bundle)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e.to_string()))?;
    run_poll_cycle(&state).await;
    state.wake.notify_one();
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn ws_handler(
    State(state): State<Arc<AppState>>,
    ws: WebSocketUpgrade,
) -> Response {
    ws.on_upgrade(move |socket| handle_ws_client(state, socket))
}

async fn handle_ws_client(state: Arc<AppState>, mut socket: WebSocket) {
    let snap = state.snapshot.read().await.clone();
    let initial = WsBroadcast::QuoteSnapshot {
        session: snap.session,
        indices: snap.indices,
        quotes: snap.quotes,
        breadth: snap.breadth,
    };
    if let Ok(text) = serde_json::to_string(&initial) {
        if socket.send(Message::Text(text)).await.is_err() {
            return;
        }
    }

    let mut rx = state.tx.subscribe();
    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(frame) => {
                        if let Ok(text) = serde_json::to_string(&frame) {
                            if socket.send(Message::Text(text)).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            client_msg = socket.recv() => {
                match client_msg {
                    Some(Ok(Message::Ping(p))) => {
                        let _ = socket.send(Message::Pong(p)).await;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }
}
