import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  getStoredPasscode,
  getWsUrl,
  invokeDesktop,
  isDesktopApp,
  listenDesktopEvent,
  setStoredPasscode,
  UnauthorizedError,
} from "./api";
import { AddStockModal } from "./components/AddStockModal";
import { AlertStream } from "./components/AlertStream";
import { type ChartMode, DetailPanel } from "./components/DetailPanel";
import { IndexStrip } from "./components/IndexStrip";
import { MiniTicker } from "./components/MiniTicker";
import { RuleModal } from "./components/RuleModal";
import { SettingsModal } from "./components/SettingsModal";
import { TopBar } from "./components/TopBar";
import { UpdateModal } from "./components/UpdateModal";
import { WatchlistPanel } from "./components/WatchlistPanel";
import type {
  AlertEvent,
  AlertRule,
  AppSettings,
  FiveDayPoint,
  Holding,
  IntradayPoint,
  KlinePoint,
  MarketBreadth,
  MarketSessionStatus,
  StockQuote,
  UpdateInfo,
  WatchlistItem,
  WsFrame,
} from "./types";
import { playTieredChime, SEVERITY_LABELS, speakAlertTts } from "./utils";

interface ToastItem {
  id: string;
  event: AlertEvent;
}

const DEFAULT_SESSION: MarketSessionStatus = {
  phase: "pre_market",
  label: "初始化中",
  is_trading: false,
  active_source: "连接中",
  latency_ms: 0,
  server_time: "--:--:--",
};

export function App() {
  const isMiniMode =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("mode") === "mini";

  if (isMiniMode) {
    return <MiniTicker />;
  }

  return <MainWorkbench />;
}

export default App;

function MainWorkbench() {
  const desktopMode = isDesktopApp();
  const [session, setSession] = useState<MarketSessionStatus>(DEFAULT_SESSION);
  const [indices, setIndices] = useState<StockQuote[]>([]);
  const [quotes, setQuotes] = useState<StockQuote[]>([]);
  const [breadth, setBreadth] = useState<MarketBreadth | null>(null);
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);

  const [selectedSymbol, setSelectedSymbol] = useState<string>("");
  const [chartMode, setChartMode] = useState<ChartMode>("intraday");
  const [intraday, setIntraday] = useState<IntradayPoint[]>([]);
  const [fiveDay, setFiveDay] = useState<FiveDayPoint[]>([]);
  const [kline, setKline] = useState<KlinePoint[]>([]);

  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [searchText, setSearchText] = useState<string>("");
  const [privacyMask, setPrivacyMask] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [isPinned, setIsPinned] = useState<boolean>(false);

  const [glowSymbols, setGlowSymbols] = useState<Record<string, number>>({});
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [showAddModal, setShowAddModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [ruleModalState, setRuleModalState] = useState<{ symbol: string; editing?: AlertRule | null } | null>(null);
  const [updateModalState, setUpdateModalState] = useState<{ info: UpdateInfo; readyMode: boolean } | null>(null);
  const [readyUpdate, setReadyUpdate] = useState<UpdateInfo | null>(null);

  const [needsPasscode, setNeedsPasscode] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState("");
  const [passcodeErr, setPasscodeErr] = useState("");

  const soundRef = useRef(soundEnabled);
  soundRef.current = soundEnabled;
  const ttsRef = useRef(false);
  ttsRef.current = Boolean(settings?.tts_enabled);

  useEffect(() => {
    const theme = settings?.theme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
  }, [settings?.theme]);

  const pushToast = useCallback((event: AlertEvent) => {
    const tid = `${event.id}-${Date.now()}`;
    setToasts((prev) => [{ id: tid, event }, ...prev].slice(0, 4));
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== tid));
    }, 5000);
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await api.bootstrap();
      setNeedsPasscode(false);
      setSession(data.session);
      setIndices(data.indices);
      setQuotes(data.quotes);
      setBreadth(data.breadth ?? null);
      setWatchlist(data.watchlist);
      setHoldings(data.holdings);
      setRules(data.rules);
      setAlerts(data.alerts);
      setSettings(data.settings);
      setSelectedSymbol((prev) => {
        if (prev && data.watchlist.some((w) => w.symbol === prev)) return prev;
        return data.watchlist[0]?.symbol || "";
      });
    } catch (e) {
      if (e instanceof UnauthorizedError) {
        setNeedsPasscode(true);
      }
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  const saveAndSyncSettings = useCallback(
    async (next: AppSettings) => {
      const saved = await api.saveSettings(next);
      setSettings(saved);
      if (desktopMode) {
        await invokeDesktop("sync_desktop_appearance", {
          theme: saved.theme,
          miniOpacity: saved.mini_opacity,
          miniSymbols: saved.mini_symbols,
        }).catch(() => {});
      }
      return saved;
    },
    [desktopMode]
  );

  const runUpdateCheck = useCallback(
    async (
      customEndpoint: string,
      fallbackEndpoints: string[],
      silent: boolean,
      allowAutoDownload = false
    ): Promise<{ available: boolean; message: string }> => {
      try {
        const info = await invokeDesktop<UpdateInfo>("check_for_update", {
          customEndpoint: customEndpoint.trim() || null,
          fallbackEndpoints: fallbackEndpoints.length > 0 ? fallbackEndpoints : null,
        });
        if (!info) return { available: false, message: "仅桌面端支持检查更新" };
        if (info.available && info.version) {
          if (silent && allowAutoDownload) {
            try {
              const dl = await invokeDesktop<UpdateInfo>("download_update", {
                customEndpoint: customEndpoint.trim() || null,
                fallbackEndpoints: fallbackEndpoints.length > 0 ? fallbackEndpoints : null,
              });
              if (dl?.available && dl.version) {
                setReadyUpdate(dl);
                return { available: true, message: `新版本 v${dl.version} 已在后台下载就绪` };
              }
            } catch {
              // fallback to manual modal
            }
          }
          setUpdateModalState({ info, readyMode: false });
          return { available: true, message: `发现新版本 v${info.version}` };
        }
        return { available: false, message: `当前已是最新版本 (v${info.current_version})` };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!silent) throw new Error(msg);
        return { available: false, message: msg };
      }
    },
    []
  );

  const autoCheckedRef = useRef(false);
  useEffect(() => {
    if (!desktopMode || !settings || autoCheckedRef.current) return;
    autoCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      void runUpdateCheck(
        settings.update_endpoint || "",
        settings.update_fallback_endpoints || [],
        true,
        Boolean(settings.auto_download_update)
      );
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [desktopMode, settings, runUpdateCheck]);

  useEffect(() => {
    if (!desktopMode) return;
    let unlistenUpdate = () => {};
    let unlistenSelect = () => {};
    void listenDesktopEvent("open-update-check", () => {
      setShowSettingsModal(true);
      void runUpdateCheck(
        settings?.update_endpoint || "",
        settings?.update_fallback_endpoints || [],
        true,
        false
      );
    }).then((fn) => {
      unlistenUpdate = fn;
    });
    void listenDesktopEvent<string>("select-symbol", (sym) => {
      if (sym) setSelectedSymbol(sym);
    }).then((fn) => {
      unlistenSelect = fn;
    });
    return () => {
      unlistenUpdate();
      unlistenSelect();
    };
  }, [desktopMode, settings?.update_endpoint, settings?.update_fallback_endpoints, runUpdateCheck]);

  const hasOpenModal =
    showAddModal ||
    showSettingsModal ||
    Boolean(ruleModalState) ||
    Boolean(updateModalState) ||
    needsPasscode;
  useEffect(() => {
    if (!hasOpenModal) return;
    const prevOverflow = document.body.style.overflow;
    const prevPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }
    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.style.paddingRight = prevPaddingRight;
    };
  }, [hasOpenModal]);

  // Fetch intraday series on symbol change, plus clean 12s refresh
  useEffect(() => {
    setFiveDay([]);
    setKline([]);
    if (!selectedSymbol) {
      setIntraday([]);
      return;
    }
    let active = true;
    const loadIntraday = () => {
      api
        .intraday(selectedSymbol)
        .then((pts) => {
          if (active) setIntraday(pts);
        })
        .catch(() => {});
    };
    loadIntraday();
    const timer = window.setInterval(loadIntraday, 12000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedSymbol]);

  // Lazy-fetch 5-day intraday or daily K-line when switched
  useEffect(() => {
    if (!selectedSymbol) return;
    let active = true;
    if (chartMode === "5d" && fiveDay.length === 0) {
      api
        .intraday5d(selectedSymbol)
        .then((pts) => {
          if (active) setFiveDay(pts);
        })
        .catch(() => {});
    } else if (chartMode === "kline" && kline.length === 0) {
      api
        .kline(selectedSymbol)
        .then((bars) => {
          if (active) setKline(bars);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [selectedSymbol, chartMode, fiveDay.length, kline.length]);

  // WebSocket real-time connection
  useEffect(() => {
    if (needsPasscode) return;
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | undefined;

    const connect = () => {
      const passcode = getStoredPasscode();
      ws = new WebSocket(getWsUrl(passcode));

      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) {
          retryTimer = window.setTimeout(connect, 2500);
        }
      };
      ws.onmessage = (evt) => {
        try {
          const frame = JSON.parse(evt.data) as WsFrame;
          if (frame.type === "quote_snapshot") {
            setSession(frame.payload.session);
            setIndices(frame.payload.indices);
            setQuotes(frame.payload.quotes);
            if (frame.payload.breadth !== undefined) {
              setBreadth(frame.payload.breadth ?? null);
            }
          } else if (frame.type === "alert_triggered") {
            const ev = frame.payload;
            setAlerts((prev) => [ev, ...prev.filter((x) => x.id !== ev.id)].slice(0, 100));
            setGlowSymbols((prev) => ({ ...prev, [ev.symbol]: Date.now() + 7000 }));
            playTieredChime(ev.severity, soundRef.current);
            speakAlertTts(ev, ttsRef.current);
            pushToast(ev);
            if (!desktopMode && "Notification" in window && Notification.permission === "granted") {
              new Notification(`${SEVERITY_LABELS[ev.severity]} · ${ev.stock_name}`, {
                body: `${ev.title} — ${ev.description}`,
              });
            }
          } else if (frame.type === "session_update") {
            setSession(frame.payload);
          }
        } catch {
          // ignore malformed frame
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      ws?.close();
    };
  }, [needsPasscode, pushToast, desktopMode]);

  const handleToggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    if (next && "Notification" in window && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
  };

  const handleVerifyPasscode = async () => {
    setPasscodeErr("");
    try {
      await api.verifyPasscode(passcodeInput);
      setStoredPasscode(passcodeInput);
      await loadBootstrap();
    } catch {
      setPasscodeErr("口令不正确");
    }
  };

  const quoteMap = new Map(quotes.map((q) => [q.symbol, q]));
  let totalHoldingValue = 0;
  holdings.forEach((h) => {
    const q = quoteMap.get(h.symbol);
    if (q && q.price > 0) totalHoldingValue += q.price * h.shares;
  });

  const selectedQuote = quotes.find((q) => q.symbol === selectedSymbol);
  const selectedWatchlistItem = watchlist.find((w) => w.symbol === selectedSymbol);
  const selectedHolding = holdings.find((h) => h.symbol === selectedSymbol);
  const selectedRules = rules.filter((r) => r.symbol === selectedSymbol);
  const customGroups = settings?.custom_groups || [];

  return (
    <>
      <main className="app-shell">
        <TopBar
          session={session}
          wsConnected={wsConnected}
          privacyMask={privacyMask}
          soundEnabled={soundEnabled}
          ttsEnabled={Boolean(settings?.tts_enabled)}
          theme={settings?.theme === "dark" ? "dark" : "light"}
          readyUpdate={readyUpdate}
          isDesktop={desktopMode}
          isPinned={isPinned}
          onTogglePrivacy={() => setPrivacyMask((v) => !v)}
          onToggleSound={handleToggleSound}
          onToggleTts={() => {
            if (!settings) return;
            void saveAndSyncSettings({ ...settings, tts_enabled: !settings.tts_enabled });
          }}
          onToggleTheme={() => {
            if (!settings) return;
            void saveAndSyncSettings({
              ...settings,
              theme: settings.theme === "dark" ? "light" : "dark",
            });
          }}
          onOpenReadyUpdate={() => {
            if (readyUpdate) setUpdateModalState({ info: readyUpdate, readyMode: true });
          }}
          onTogglePin={async () => {
            const pinned = await invokeDesktop<boolean>("toggle_always_on_top");
            if (typeof pinned === "boolean") setIsPinned(pinned);
          }}
          onToggleMiniBar={() => {
            void invokeDesktop("toggle_mini_bar");
          }}
          onOpenAddStock={() => setShowAddModal(true)}
          onOpenSettings={() => setShowSettingsModal(true)}
        />

        <IndexStrip indices={indices} breadth={breadth} />

        <section className="main-grid">
          <WatchlistPanel
            watchlist={watchlist}
            quotes={quotes}
            holdings={holdings}
            selectedSymbol={selectedSymbol}
            groupFilter={groupFilter}
            customGroups={customGroups}
            searchText={searchText}
            privacyMask={privacyMask}
            glowSymbols={glowSymbols}
            onChangeGroup={setGroupFilter}
            onChangeSearch={setSearchText}
            onSelectSymbol={setSelectedSymbol}
            onRemoveSymbol={async (sym) => {
              await api.deleteWatchlist(sym);
              await loadBootstrap();
            }}
            onReorder={async (symbols) => {
              await api.reorderWatchlist(symbols);
              await loadBootstrap();
            }}
            onAddCustomGroup={async (name) => {
              if (!settings) return;
              const nextGroups = Array.from(new Set([...customGroups, name.trim()])).filter(Boolean);
              await saveAndSyncSettings({ ...settings, custom_groups: nextGroups });
            }}
            onDeleteCustomGroup={async (name) => {
              if (!settings) return;
              const nextGroups = customGroups.filter((g) => g !== name);
              await saveAndSyncSettings({ ...settings, custom_groups: nextGroups });
              if (groupFilter === name) setGroupFilter("all");
            }}
          />

          <DetailPanel
            quote={selectedQuote}
            watchlistItem={selectedWatchlistItem}
            customGroups={customGroups}
            intraday={intraday}
            fiveDay={fiveDay}
            kline={kline}
            chartMode={chartMode}
            holding={selectedHolding}
            totalHoldingValue={totalHoldingValue}
            rules={selectedRules}
            privacyMask={privacyMask}
            onChangeChartMode={setChartMode}
            onChangeStockGroup={async (sym, grp) => {
              await api.updateWatchlistGroup(sym, grp);
              await loadBootstrap();
            }}
            onSaveHolding={async (sym, cost, shares, stop) => {
              await api.upsertHolding(sym, cost, shares, stop);
              await loadBootstrap();
            }}
            onDeleteHolding={async (sym) => {
              await api.deleteHolding(sym);
              await loadBootstrap();
            }}
            onToggleRule={async (id) => {
              const res = await api.toggleRule(id);
              setRules((prev) => prev.map((r) => (r.id === id ? { ...r, enabled: res.enabled } : r)));
            }}
            onDeleteRule={async (id) => {
              await api.deleteRule(id);
              setRules((prev) => prev.filter((r) => r.id !== id));
            }}
            onOpenNewRule={(sym) => setRuleModalState({ symbol: sym, editing: null })}
            onEditRule={(rule) => setRuleModalState({ symbol: rule.symbol, editing: rule })}
          />

          <AlertStream
            alerts={alerts}
            onSelectSymbol={setSelectedSymbol}
            onMarkRead={async (id) => {
              await api.markAlertRead(id);
              setAlerts((prev) => prev.map((a) => (a.id === id ? { ...a, read: true } : a)));
            }}
            onMarkAllRead={async () => {
              await api.markAllAlertsRead();
              setAlerts((prev) => prev.map((a) => ({ ...a, read: true })));
            }}
          />
        </section>
      </main>

      {/* Floating Toasts */}
      <div className="toast-stack">
        {toasts.map(({ id, event }) => (
          <div className={`toast ${event.severity}`} key={id}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11 }}>
              <strong className={event.severity === "urgent" ? "up" : event.severity === "important" ? "warn" : ""}>
                {SEVERITY_LABELS[event.severity]} · {event.stock_name} ({event.symbol})
              </strong>
              <span className="num muted">{event.triggered_at.slice(11)}</span>
            </div>
            <div style={{ fontWeight: 700, fontSize: 12.5 }}>{event.title}</div>
            <div className="muted" style={{ fontSize: 11 }}>{event.description}</div>
          </div>
        ))}
      </div>

      {showAddModal && (
        <AddStockModal
          customGroups={customGroups}
          onClose={() => setShowAddModal(false)}
          onAddSingle={async (sym, name, grp) => {
            const added = await api.addWatchlist(sym, name, grp);
            setSelectedSymbol(added.symbol);
            await loadBootstrap();
          }}
          onBatchImport={async (codes, grp) => {
            const res = await api.batchWatchlist(codes, grp);
            await loadBootstrap();
            return { addedCount: res.added.length, invalid: res.invalid };
          }}
        />
      )}

      {ruleModalState && (
        <RuleModal
          symbol={ruleModalState.symbol}
          stockName={selectedQuote?.name || ruleModalState.symbol}
          editingRule={ruleModalState.editing}
          onClose={() => setRuleModalState(null)}
          onSave={async (payload, existingId) => {
            if (existingId) {
              await api.updateRule({
                ...payload,
                id: existingId,
                created_at: ruleModalState.editing?.created_at || "",
              });
            } else {
              await api.createRule(payload);
            }
            await loadBootstrap();
          }}
        />
      )}

      {showSettingsModal && settings && (
        <SettingsModal
          settings={settings}
          watchlist={watchlist}
          onClose={() => setShowSettingsModal(false)}
          onSave={async (next) => {
            await saveAndSyncSettings(next);
            await loadBootstrap();
          }}
          onRestored={loadBootstrap}
          onCheckUpdate={(ep, fallbacks) => runUpdateCheck(ep, fallbacks, false, false)}
        />
      )}

      {updateModalState && (
        <UpdateModal
          info={updateModalState.info}
          customEndpoint={settings?.update_endpoint || ""}
          fallbackEndpoints={settings?.update_fallback_endpoints || []}
          readyMode={updateModalState.readyMode}
          onClose={() => setUpdateModalState(null)}
        />
      )}

      {needsPasscode && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ maxWidth: 380 }}>
            <div className="modal-head">
              <strong>局域网访问验证</strong>
            </div>
            <div className="field">
              <label>请输入访问口令</label>
              <input
                type="password"
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleVerifyPasscode()}
                autoFocus
              />
            </div>
            {passcodeErr && <div className="up" style={{ fontSize: 12 }}>{passcodeErr}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button className="btn-primary" onClick={handleVerifyPasscode}>验证进入</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
