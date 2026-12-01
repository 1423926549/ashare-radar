use std::path::Path;
use std::sync::Mutex;

use anyhow::{Context, Result};
use chrono::Utc;
use rusqlite::{params, Connection};
use uuid::Uuid;

use crate::calendar::shanghai_now;
use crate::models::{
    decimals_for_board, infer_board, normalize_symbol, symbol_code, AlertEvent, AlertRule,
    AlertSeverity, AppSettings, BackupBundle, Holding, IndexItem, RuleDimension, RuleKind,
    TriggerMode, WatchlistItem,
};

pub struct Storage {
    conn: Mutex<Connection>,
}

impl Storage {
    pub fn open<P: AsRef<Path>>(path: P) -> Result<Self> {
        if let Some(parent) = path.as_ref().parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(path).context("打开 SQLite 数据库失败")?;
        let storage = Self {
            conn: Mutex::new(conn),
        };
        storage.init_schema()?;
        storage.seed_if_fresh()?;
        Ok(storage)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let storage = Self {
            conn: Mutex::new(conn),
        };
        storage.init_schema()?;
        storage.seed_if_fresh()?;
        Ok(storage)
    }

    fn init_schema(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS watchlist_items (
                symbol TEXT PRIMARY KEY,
                code TEXT NOT NULL,
                name TEXT NOT NULL,
                board TEXT NOT NULL,
                group_name TEXT NOT NULL DEFAULT 'watch',
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS holdings (
                symbol TEXT PRIMARY KEY,
                cost_price REAL NOT NULL,
                shares REAL NOT NULL,
                peak_gain_pct REAL NOT NULL DEFAULT 0,
                trailing_stop_pct REAL NOT NULL DEFAULT 2.0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS alert_rules (
                id TEXT PRIMARY KEY,
                symbol TEXT NOT NULL,
                name TEXT NOT NULL,
                dimension TEXT NOT NULL,
                kind TEXT NOT NULL,
                threshold REAL NOT NULL,
                window_minutes INTEGER,
                trigger_mode TEXT NOT NULL,
                cooldown_minutes INTEGER NOT NULL DEFAULT 5,
                severity TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS alert_events (
                id TEXT PRIMARY KEY,
                rule_id TEXT NOT NULL,
                symbol TEXT NOT NULL,
                stock_name TEXT NOT NULL,
                severity TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                channels TEXT NOT NULL,
                read INTEGER NOT NULL DEFAULT 0,
                triggered_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            "#,
        )?;
        Ok(())
    }

    fn seed_if_fresh(&self) -> Result<()> {
        let now = shanghai_now(Utc::now()).format("%Y-%m-%d %H:%M:%S").to_string();
        let conn = self.conn.lock().unwrap();

        let seeded: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'seeded_v1'",
                [],
                |row| row.get(0),
            )
            .ok();

        if seeded.is_some() {
            return Ok(());
        }

        let default_watchlist = [
            ("sh600519", "600519", "贵州茅台", "主板", "holding", 1),
            ("sz300750", "300750", "宁德时代", "创业板", "holding", 2),
            ("sh688981", "688981", "中芯国际", "科创板", "holding", 3),
            ("sh600036", "600036", "招商银行", "主板", "holding", 4),
            ("sz002594", "002594", "比亚迪", "主板", "watch", 5),
            ("sh601138", "601138", "工业富联", "主板", "watch", 6),
            ("sh510300", "510300", "沪深300ETF", "ETF", "etf", 7),
            ("sh588000", "588000", "科创50ETF", "ETF", "etf", 8),
        ];

        for (sym, code, name, board, grp, ord) in default_watchlist {
            conn.execute(
                "INSERT OR IGNORE INTO watchlist_items (symbol, code, name, board, group_name, sort_order, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![sym, code, name, board, grp, ord, now],
            )?;
        }

        let default_holdings = [
            ("sh600519", 1492.0, 200.0, 4.45, 1.8),
            ("sz300750", 242.5, 600.0, 11.4, 3.0),
            ("sh688981", 91.8, 1500.0, 7.95, 2.5),
            ("sh600036", 37.9, 4000.0, 2.1, 1.5),
        ];

        for (sym, cost, shares, peak, stop) in default_holdings {
            conn.execute(
                "INSERT OR IGNORE INTO holdings (symbol, cost_price, shares, peak_gain_pct, trailing_stop_pct, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![sym, cost, shares, peak, stop, now],
            )?;
        }

        let default_rules = [
            (
                "seed-r1",
                "sh600519",
                "突破 1550.00 目标价",
                RuleDimension::PriceThreshold,
                RuleKind::PriceAbove,
                1550.0,
                None,
                TriggerMode::OncePerDay,
                5,
                AlertSeverity::Important,
            ),
            (
                "seed-r2",
                "sh600519",
                "移动止盈回撤 >= 1.80%",
                RuleDimension::HoldingRisk,
                RuleKind::TrailingStopDrawdown,
                1.8,
                None,
                TriggerMode::CooldownMinutes,
                15,
                AlertSeverity::Urgent,
            ),
            (
                "seed-r3",
                "sz300750",
                "3分钟快速拉升 >= +2.0%",
                RuleDimension::VolumePriceAnomaly,
                RuleKind::RapidSurgePct,
                2.0,
                Some(3),
                TriggerMode::CooldownMinutes,
                5,
                AlertSeverity::Urgent,
            ),
            (
                "seed-r4",
                "sz300750",
                "主力净流入突破 5 亿元",
                RuleDimension::CapitalOrderBook,
                RuleKind::MainFlowInAbove,
                50000.0,
                None,
                TriggerMode::OncePerDay,
                10,
                AlertSeverity::Important,
            ),
            (
                "seed-r5",
                "sh688981",
                "卖一压单 > 4500手",
                RuleDimension::CapitalOrderBook,
                RuleKind::AskWallLotsAbove,
                4500.0,
                None,
                TriggerMode::CooldownMinutes,
                5,
                AlertSeverity::Important,
            ),
            (
                "seed-r6",
                "sh600036",
                "跌破保护线 38.00",
                RuleDimension::PriceThreshold,
                RuleKind::PriceBelow,
                38.0,
                None,
                TriggerMode::CrossReset,
                5,
                AlertSeverity::Urgent,
            ),
            (
                "seed-r7",
                "sz002594",
                "日内涨幅 >= +3.0%",
                RuleDimension::PriceThreshold,
                RuleKind::ChangePctAbove,
                3.0,
                None,
                TriggerMode::OncePerDay,
                10,
                AlertSeverity::Important,
            ),
            (
                "seed-r8",
                "sh588000",
                "量比突增 > 2.2",
                RuleDimension::VolumePriceAnomaly,
                RuleKind::VolRatioAbove,
                2.2,
                None,
                TriggerMode::CooldownMinutes,
                15,
                AlertSeverity::Normal,
            ),
        ];

        for (id, sym, name, dim, kind, threshold, win, tmode, cd, sev) in default_rules {
            conn.execute(
                "INSERT OR IGNORE INTO alert_rules
                 (id, symbol, name, dimension, kind, threshold, window_minutes, trigger_mode, cooldown_minutes, severity, enabled, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11)",
                params![
                    id,
                    sym,
                    name,
                    serde_json::to_string(&dim)?,
                    serde_json::to_string(&kind)?,
                    threshold,
                    win.map(|v| v as i64),
                    serde_json::to_string(&tmode)?,
                    cd as i64,
                    serde_json::to_string(&sev)?,
                    now
                ],
            )?;
        }

        let settings_json = serde_json::to_string(&AppSettings::default())?;
        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value) VALUES ('settings', ?1)",
            params![settings_json],
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO app_settings (key, value) VALUES ('seeded_v1', '1')",
            [],
        )?;

        Ok(())
    }

    pub fn list_watchlist(&self) -> Result<Vec<WatchlistItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT symbol, code, name, board, group_name, sort_order, created_at
             FROM watchlist_items ORDER BY sort_order ASC, created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(WatchlistItem {
                symbol: row.get(0)?,
                code: row.get(1)?,
                name: row.get(2)?,
                board: row.get(3)?,
                group_name: row.get(4)?,
                sort_order: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_watchlist_item(
        &self,
        raw_symbol: &str,
        name: &str,
        group_name: &str,
    ) -> Result<WatchlistItem> {
        let symbol = normalize_symbol(raw_symbol, false)
            .with_context(|| format!("无效的 A 股或 ETF 代码: {raw_symbol}"))?;
        let code = symbol_code(&symbol).to_string();
        let board = infer_board(&symbol, false);
        let _ = decimals_for_board(&board);
        let now = shanghai_now(Utc::now()).format("%Y-%m-%d %H:%M:%S").to_string();

        let conn = self.conn.lock().unwrap();
        let max_order: i32 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) FROM watchlist_items",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let clean_name = if name.trim().is_empty() {
            code.clone()
        } else {
            name.trim().to_string()
        };

        let group = if group_name.trim().is_empty() {
            if board == "ETF" {
                "etf".to_string()
            } else {
                "watch".to_string()
            }
        } else {
            group_name.trim().to_string()
        };

        conn.execute(
            "INSERT INTO watchlist_items (symbol, code, name, board, group_name, sort_order, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(symbol) DO UPDATE SET
               name = CASE WHEN excluded.name != excluded.code THEN excluded.name ELSE watchlist_items.name END,
               group_name = excluded.group_name",
            params![symbol, code, clean_name, board, group, max_order + 1, now],
        )?;

        Ok(WatchlistItem {
            symbol,
            code,
            name: clean_name,
            board,
            group_name: group,
            sort_order: max_order + 1,
            created_at: now,
        })
    }

    pub fn update_watchlist_name(&self, symbol: &str, name: &str) -> Result<()> {
        if name.trim().is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE watchlist_items SET name = ?1 WHERE symbol = ?2",
            params![name.trim(), symbol],
        )?;
        Ok(())
    }

    pub fn delete_watchlist_item(&self, symbol: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM watchlist_items WHERE symbol = ?1", params![symbol])?;
        Ok(())
    }

    pub fn reorder_watchlist(&self, symbols: &[String]) -> Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        for (idx, sym) in symbols.iter().enumerate() {
            tx.execute(
                "UPDATE watchlist_items SET sort_order = ?1 WHERE symbol = ?2",
                params![(idx as i32) + 1, sym],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn update_watchlist_group(&self, symbol: &str, group_name: &str) -> Result<()> {
        let clean = group_name.trim();
        let group = if clean.is_empty() { "watch" } else { clean };
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE watchlist_items SET group_name = ?1 WHERE symbol = ?2",
            params![group, symbol],
        )?;
        Ok(())
    }

    pub fn list_holdings(&self) -> Result<Vec<Holding>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT symbol, cost_price, shares, peak_gain_pct, trailing_stop_pct, updated_at FROM holdings",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Holding {
                symbol: row.get(0)?,
                cost_price: row.get(1)?,
                shares: row.get(2)?,
                peak_gain_pct: row.get(3)?,
                trailing_stop_pct: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_holding(
        &self,
        symbol: &str,
        cost_price: f64,
        shares: f64,
        trailing_stop_pct: f64,
    ) -> Result<Holding> {
        let now = shanghai_now(Utc::now()).format("%Y-%m-%d %H:%M:%S").to_string();
        let conn = self.conn.lock().unwrap();
        let existing_peak: f64 = conn
            .query_row(
                "SELECT peak_gain_pct FROM holdings WHERE symbol = ?1",
                params![symbol],
                |r| r.get(0),
            )
            .unwrap_or(0.0);

        conn.execute(
            "INSERT INTO holdings (symbol, cost_price, shares, peak_gain_pct, trailing_stop_pct, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(symbol) DO UPDATE SET
               cost_price = excluded.cost_price,
               shares = excluded.shares,
               trailing_stop_pct = excluded.trailing_stop_pct,
               updated_at = excluded.updated_at",
            params![symbol, cost_price, shares, existing_peak, trailing_stop_pct, now],
        )?;

        conn.execute(
            "UPDATE watchlist_items SET group_name = 'holding' WHERE symbol = ?1",
            params![symbol],
        )?;

        Ok(Holding {
            symbol: symbol.to_string(),
            cost_price,
            shares,
            peak_gain_pct: existing_peak,
            trailing_stop_pct,
            updated_at: now,
        })
    }

    pub fn update_holding_peak(&self, symbol: &str, peak_gain_pct: f64) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE holdings SET peak_gain_pct = ?1 WHERE symbol = ?2 AND peak_gain_pct < ?1",
            params![peak_gain_pct, symbol],
        )?;
        Ok(())
    }

    pub fn delete_holding(&self, symbol: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM holdings WHERE symbol = ?1", params![symbol])?;
        Ok(())
    }

    pub fn list_rules(&self) -> Result<Vec<AlertRule>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, symbol, name, dimension, kind, threshold, window_minutes, trigger_mode, cooldown_minutes, severity, enabled, created_at
             FROM alert_rules ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            let dim_s: String = row.get(3)?;
            let kind_s: String = row.get(4)?;
            let tmode_s: String = row.get(7)?;
            let sev_s: String = row.get(9)?;
            let win_i: Option<i64> = row.get(6)?;
            let enabled_i: i64 = row.get(10)?;
            Ok(AlertRule {
                id: row.get(0)?,
                symbol: row.get(1)?,
                name: row.get(2)?,
                dimension: serde_json::from_str(&dim_s).unwrap_or(RuleDimension::PriceThreshold),
                kind: serde_json::from_str(&kind_s).unwrap_or(RuleKind::PriceAbove),
                threshold: row.get(5)?,
                window_minutes: win_i.map(|v| v as u32),
                trigger_mode: serde_json::from_str(&tmode_s).unwrap_or(TriggerMode::OncePerDay),
                cooldown_minutes: row.get::<_, i64>(8)? as u32,
                severity: serde_json::from_str(&sev_s).unwrap_or(AlertSeverity::Normal),
                enabled: enabled_i != 0,
                created_at: row.get(11)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_rule(&self, mut rule: AlertRule) -> Result<AlertRule> {
        if rule.id.trim().is_empty() {
            rule.id = Uuid::new_v4().to_string();
        }
        if rule.created_at.trim().is_empty() {
            rule.created_at = shanghai_now(Utc::now()).format("%Y-%m-%d %H:%M:%S").to_string();
        }
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO alert_rules
             (id, symbol, name, dimension, kind, threshold, window_minutes, trigger_mode, cooldown_minutes, severity, enabled, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
               symbol = excluded.symbol,
               name = excluded.name,
               dimension = excluded.dimension,
               kind = excluded.kind,
               threshold = excluded.threshold,
               window_minutes = excluded.window_minutes,
               trigger_mode = excluded.trigger_mode,
               cooldown_minutes = excluded.cooldown_minutes,
               severity = excluded.severity,
               enabled = excluded.enabled",
            params![
                rule.id,
                rule.symbol,
                rule.name,
                serde_json::to_string(&rule.dimension)?,
                serde_json::to_string(&rule.kind)?,
                rule.threshold,
                rule.window_minutes.map(|v| v as i64),
                serde_json::to_string(&rule.trigger_mode)?,
                rule.cooldown_minutes as i64,
                serde_json::to_string(&rule.severity)?,
                if rule.enabled { 1 } else { 0 },
                rule.created_at
            ],
        )?;
        Ok(rule)
    }

    pub fn toggle_rule(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let current: i64 = conn.query_row(
            "SELECT enabled FROM alert_rules WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )?;
        let next = if current == 0 { 1 } else { 0 };
        conn.execute(
            "UPDATE alert_rules SET enabled = ?1 WHERE id = ?2",
            params![next, id],
        )?;
        Ok(next != 0)
    }

    pub fn delete_rule(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM alert_rules WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn insert_alert(&self, event: &AlertEvent) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO alert_events (id, rule_id, symbol, stock_name, severity, title, description, channels, read, triggered_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                event.id,
                event.rule_id,
                event.symbol,
                event.stock_name,
                serde_json::to_string(&event.severity)?,
                event.title,
                event.description,
                serde_json::to_string(&event.channels)?,
                if event.read { 1 } else { 0 },
                event.triggered_at
            ],
        )?;
        Ok(())
    }

    pub fn list_alerts(&self, limit: usize) -> Result<Vec<AlertEvent>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, rule_id, symbol, stock_name, severity, title, description, channels, read, triggered_at
             FROM alert_events ORDER BY triggered_at DESC, rowid DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            let sev_s: String = row.get(4)?;
            let ch_s: String = row.get(7)?;
            let read_i: i64 = row.get(8)?;
            Ok(AlertEvent {
                id: row.get(0)?,
                rule_id: row.get(1)?,
                symbol: row.get(2)?,
                stock_name: row.get(3)?,
                severity: serde_json::from_str(&sev_s).unwrap_or(AlertSeverity::Normal),
                title: row.get(5)?,
                description: row.get(6)?,
                channels: serde_json::from_str(&ch_s).unwrap_or_default(),
                read: read_i != 0,
                triggered_at: row.get(9)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn mark_alert_read(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE alert_events SET read = 1 WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn mark_all_alerts_read(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE alert_events SET read = 1", [])?;
        Ok(())
    }

    pub fn get_settings(&self) -> Result<AppSettings> {
        let conn = self.conn.lock().unwrap();
        let json: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'settings'",
                [],
                |r| r.get(0),
            )
            .ok();
        match json {
            Some(s) => Ok(serde_json::from_str(&s).unwrap_or_default()),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn save_settings(&self, mut next: AppSettings) -> Result<AppSettings> {
        let current = self.get_settings()?;
        if next.smtp.password == "********" {
            next.smtp.password = current.smtp.password;
        }
        if next.webhook.token == "********" {
            next.webhook.token = current.webhook.token;
        }
        next.poll_interval_secs = next.poll_interval_secs.clamp(2, 60);
        next.mini_opacity = next.mini_opacity.clamp(0.45, 1.0);
        next.theme = if next.theme == "dark" {
            "dark".to_string()
        } else {
            "light".to_string()
        };
        next.boss_key = {
            let trimmed = next.boss_key.trim();
            if trimmed.is_empty() {
                "Alt+H".to_string()
            } else {
                trimmed.to_string()
            }
        };

        let mut clean_groups: Vec<String> = Vec::new();
        for grp in next.custom_groups {
            let t = grp.trim().to_string();
            if t.is_empty() || matches!(t.as_str(), "all" | "holding" | "watch" | "etf") {
                continue;
            }
            if !clean_groups.iter().any(|x| x == &t) {
                clean_groups.push(t);
                if clean_groups.len() >= 12 {
                    break;
                }
            }
        }
        next.custom_groups = clean_groups;

        next.update_fallback_endpoints = next
            .update_fallback_endpoints
            .into_iter()
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .collect();

        let mut normalized_indices: Vec<IndexItem> = Vec::new();
        for item in next.indices {
            if let Some(sym) = normalize_symbol(&item.symbol, true) {
                if !normalized_indices.iter().any(|x| x.symbol == sym) {
                    let clean_name = if item.name.trim().is_empty() {
                        symbol_code(&sym).to_string()
                    } else {
                        item.name.trim().to_string()
                    };
                    normalized_indices.push(IndexItem {
                        symbol: sym,
                        name: clean_name,
                    });
                    if normalized_indices.len() >= 12 {
                        break;
                    }
                }
            }
        }
        next.indices = normalized_indices;

        let conn = self.conn.lock().unwrap();
        let json = serde_json::to_string(&next)?;
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES ('settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![json],
        )?;
        Ok(next)
    }

    pub fn export_backup(&self) -> Result<BackupBundle> {
        Ok(BackupBundle {
            version: 1,
            exported_at: shanghai_now(Utc::now()).format("%Y-%m-%d %H:%M:%S").to_string(),
            watchlist: self.list_watchlist()?,
            holdings: self.list_holdings()?,
            rules: self.list_rules()?,
            settings: self.get_settings()?.masked(),
        })
    }

    pub fn import_backup(&self, bundle: BackupBundle) -> Result<()> {
        {
            let conn = self.conn.lock().unwrap();
            conn.execute("DELETE FROM watchlist_items", [])?;
            conn.execute("DELETE FROM holdings", [])?;
            conn.execute("DELETE FROM alert_rules", [])?;
            for item in &bundle.watchlist {
                conn.execute(
                    "INSERT INTO watchlist_items (symbol, code, name, board, group_name, sort_order, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        item.symbol,
                        item.code,
                        item.name,
                        item.board,
                        item.group_name,
                        item.sort_order,
                        item.created_at
                    ],
                )?;
            }
            for h in &bundle.holdings {
                conn.execute(
                    "INSERT INTO holdings (symbol, cost_price, shares, peak_gain_pct, trailing_stop_pct, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        h.symbol,
                        h.cost_price,
                        h.shares,
                        h.peak_gain_pct,
                        h.trailing_stop_pct,
                        h.updated_at
                    ],
                )?;
            }
            for r in &bundle.rules {
                conn.execute(
                    "INSERT INTO alert_rules
                     (id, symbol, name, dimension, kind, threshold, window_minutes, trigger_mode, cooldown_minutes, severity, enabled, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    params![
                        r.id,
                        r.symbol,
                        r.name,
                        serde_json::to_string(&r.dimension)?,
                        serde_json::to_string(&r.kind)?,
                        r.threshold,
                        r.window_minutes.map(|v| v as i64),
                        serde_json::to_string(&r.trigger_mode)?,
                        r.cooldown_minutes as i64,
                        serde_json::to_string(&r.severity)?,
                        if r.enabled { 1 } else { 0 },
                        r.created_at
                    ],
                )?;
            }
        }
        self.save_settings(bundle.settings)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_storage_crud_and_backup() {
        let storage = Storage::open_in_memory().unwrap();
        let list = storage.list_watchlist().unwrap();
        assert_eq!(list.len(), 8);

        let added = storage
            .upsert_watchlist_item("000858", "五粮液", "watch")
            .unwrap();
        assert_eq!(added.symbol, "sz000858");

        storage.upsert_holding("sz000858", 145.0, 300.0, 2.5).unwrap();
        let holdings = storage.list_holdings().unwrap();
        assert!(holdings.iter().any(|h| h.symbol == "sz000858"));

        let backup = storage.export_backup().unwrap();
        assert!(backup.watchlist.len() >= 9);

        storage.delete_watchlist_item("sz000858").unwrap();
        storage.import_backup(backup).unwrap();
        let restored = storage.list_watchlist().unwrap();
        assert!(restored.iter().any(|w| w.symbol == "sz000858"));
    }

    #[test]
    fn test_settings_custom_indices_roundtrip() {
        let storage = Storage::open_in_memory().unwrap();
        let mut settings = storage.get_settings().unwrap();
        assert_eq!(settings.indices.len(), 4);

        settings.indices = vec![
            IndexItem { symbol: "000001".into(), name: "上证指数".into() },
            IndexItem { symbol: "sh000688".into(), name: "科创50".into() },
            IndexItem { symbol: "000688".into(), name: "重复应去重".into() },
            IndexItem { symbol: "899050".into(), name: "北证50".into() },
        ];
        let saved = storage.save_settings(settings).unwrap();
        assert_eq!(saved.indices.len(), 3);
        assert_eq!(saved.indices[0].symbol, "sh000001");
        assert_eq!(saved.indices[1].symbol, "sh000688");
        assert_eq!(saved.indices[2].symbol, "bj899050");

        let reloaded = storage.get_settings().unwrap();
        assert_eq!(reloaded.indices, saved.indices);
    }

    #[test]
    fn test_reorder_group_and_settings_preserve() {
        let storage = Storage::open_in_memory().unwrap();
        storage.update_watchlist_group("sz002594", "新能源").unwrap();
        let list = storage.list_watchlist().unwrap();
        let byd = list.iter().find(|w| w.symbol == "sz002594").unwrap();
        assert_eq!(byd.group_name, "新能源");

        storage
            .reorder_watchlist(&["sz002594".into(), "sh600519".into()])
            .unwrap();
        let reordered = storage.list_watchlist().unwrap();
        assert_eq!(reordered[0].symbol, "sz002594");
        assert_eq!(reordered[1].symbol, "sh600519");

        let mut s = storage.get_settings().unwrap();
        s.webhook.token = "secret-tok".into();
        s.theme = "dark".into();
        s.mini_opacity = 0.2; // should clamp to 0.45
        s.custom_groups = vec!["all".into(), "新能源".into(), "新能源".into(), "高股息".into()];
        let saved1 = storage.save_settings(s).unwrap();
        assert_eq!(saved1.theme, "dark");
        assert!((saved1.mini_opacity - 0.45).abs() < 1e-4);
        assert_eq!(saved1.custom_groups, vec!["新能源", "高股息"]);

        let mut masked = saved1.masked();
        assert_eq!(masked.webhook.token, "********");
        masked.boss_key = " ".into();
        let saved2 = storage.save_settings(masked).unwrap();
        assert_eq!(saved2.webhook.token, "secret-tok");
        assert_eq!(saved2.boss_key, "Alt+H");
    }
}
