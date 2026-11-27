import { useCallback, useEffect, useRef, useState } from "react";
import {
  UnauthorizedError,
  api,
  getStoredPasscode,
  getWsUrl,
  invokeDesktop,
  isDesktopApp,
  listenDesktopEvent,
  setStoredPasscode,
} from "./api";
import { AddStockModal } from "./components/AddStockModal";
import { AlertStream } from "./components/AlertStream";
import { DetailPanel } from "./components/DetailPanel";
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
  Holding,
  IntradayPoint,
  MarketSessionStatus,
  StockQuote,
  UpdateInfo,
  WatchlistItem,
  WsFrame,
} from "./types";
import { SEVERITY_LABELS, playTieredChime } from "./utils";

interface ToastItem {
  id: string;
  event: AlertEvent;
}

const DEFAULT_SESSION: MarketSessionStatus = {
  phase: "pre_market",
  label: "连接中",
  is_trading: false,
  active_source: "初始化",
  latency_ms: 0,
  server_time: "--:--:--",
};

export default function App() {
  const isMiniMode = new URLSearchParams(window.location.search).get("mode") === "mini";
  if (isMiniMode) {
    return <MiniTicker />;
  }
  return <MainWorkbench />;
}

function MainWorkbench() {
  const desktopMode = isDesktopApp();
  const [session, setSession] = useState<MarketSessionStatus>(DEFAULT_SESSION);
  const [indices, setIndices] = useState<StockQuote[]>([]);
  const [quotes, setQuotes] = useState<StockQuote[]>([]);
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);

  const [selectedSymbol, setSelectedSymbol] = useState<string>("");
  const [intraday, setIntraday] = useState<IntradayPoint[]>([]);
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
  const [updateModalInfo, setUpdateModalInfo] = useState<UpdateInfo | null>(null);

  const [needsPasscode, setNeedsPasscode] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState("");
  const [passcodeErr, setPasscodeErr] = useState("");

  const soundRef = useRef(soundEnabled);
  soundRef.current = soundEnabled;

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

  const runUpdateCheck = useCallback(
    async (customEndpoint: string, silent: boolean): Promise<{ available: boolean; message: string }> => {
      try {
        const info = await invokeDesktop<UpdateInfo>("check_for_update", {
          customEndpoint: customEndpoint.trim() || null,
        });
        if (!info) return { available: false, message: "仅桌面端支持检查更新" };
        if (info.available && info.version) {
          setUpdateModalInfo(info);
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
      void runUpdateCheck(settings.update_endpoint || "", true);
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [desktopMode, settings, runUpdateCheck]);

  useEffect(() => {
    if (!desktopMode) return;
    let unlisten = () => {};
    void listenDesktopEvent("open-update-check", () => {
      setShowSettingsModal(true);
      void runUpdateCheck(settings?.update_endpoint || "", true);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten();
  }, [desktopMode, settings?.update_endpoint, runUpdateCheck]);

  const hasOpenModal =
    showAddModal ||
    showSettingsModal ||
    Boolean(ruleModalState) ||
    Boolean(updateModalInfo) ||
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
          } else if (frame.type === "alert_triggered") {
            const ev = frame.payload;
            setAlerts((prev) => [ev, ...prev.filter((x) => x.id !== ev.id)].slice(0, 100));
            setGlowSymbols((prev) => ({ ...prev, [ev.symbol]: Date.now() + 7000 }));
            playTieredChime(ev.severity, soundRef.current);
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
  }, [needsPasscode, pushToast]);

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

  const selectedQuote = quotes.find((q) => q.symbol === selectedSymbol);
  const selectedHolding = holdings.find((h) => h.symbol === selectedSymbol);
  const selectedRules = rules.filter((r) => r.symbol === selectedSymbol);

  return (
    <>
      <main className="app-shell">
        <TopBar
          session={session}
          wsConnected={wsConnected}
          privacyMask={privacyMask}
          soundEnabled={soundEnabled}
          isDesktop={desktopMode}
          isPinned={isPinned}
          onTogglePrivacy={() => setPrivacyMask((v) => !v)}
          onToggleSound={handleToggleSound}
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

        <IndexStrip indices={indices} />

        <section className="main-grid">
          <WatchlistPanel
            watchlist={watchlist}
            quotes={quotes}
            holdings={holdings}
            selectedSymbol={selectedSymbol}
            groupFilter={groupFilter}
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
          />

          <DetailPanel
            quote={selectedQuote}
            intraday={intraday}
            holding={selectedHolding}
            rules={selectedRules}
            privacyMask={privacyMask}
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
          onClose={() => setShowSettingsModal(false)}
          onSave={async (next) => {
            const saved = await api.saveSettings(next);
            setSettings(saved);
            await loadBootstrap();
          }}
          onRestored={loadBootstrap}
          onCheckUpdate={(ep) => runUpdateCheck(ep, false)}
        />
      )}

      {updateModalInfo && (
        <UpdateModal
          info={updateModalInfo}
          customEndpoint={settings?.update_endpoint || ""}
          onClose={() => setUpdateModalInfo(null)}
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
