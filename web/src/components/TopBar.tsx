import type { MarketSessionStatus, UpdateInfo } from "../types";

interface TopBarProps {
  session: MarketSessionStatus;
  wsConnected: boolean;
  privacyMask: boolean;
  soundEnabled: boolean;
  ttsEnabled: boolean;
  theme: "light" | "dark";
  readyUpdate?: UpdateInfo | null;
  isDesktop?: boolean;
  isPinned?: boolean;
  onTogglePrivacy: () => void;
  onToggleSound: () => void;
  onToggleTts: () => void;
  onToggleTheme: () => void;
  onOpenReadyUpdate?: () => void;
  onTogglePin?: () => void;
  onToggleMiniBar?: () => void;
  onOpenAddStock: () => void;
  onOpenSettings: () => void;
}

export function TopBar(props: TopBarProps) {
  const {
    session,
    wsConnected,
    privacyMask,
    soundEnabled,
    ttsEnabled,
    theme,
    readyUpdate,
    isDesktop,
    isPinned,
    onTogglePrivacy,
    onToggleSound,
    onToggleTts,
    onToggleTheme,
    onOpenReadyUpdate,
    onTogglePin,
    onToggleMiniBar,
    onOpenAddStock,
    onOpenSettings,
  } = props;

  return (
    <header className="workbench-bar glass-surface">
      <div className="brand-group">
        <div className="brand-title">
          <span className={`led-dot ${session.is_trading ? "live" : ""}`} />
          <span>A-SHARE RADAR</span>
        </div>
        <div className="feed-badge num">
          <span>
            {session.label} · {session.active_source} {session.latency_ms}ms
          </span>
          <span>·</span>
          <span>{session.server_time}</span>
          <span>·</span>
          <span className={wsConnected ? "down" : "warn"}>{wsConnected ? "WS实时" : "重连中"}</span>
        </div>
      </div>

      <div className="controls-group">
        {readyUpdate?.version && (
          <button className="ctrl-btn update-ready-btn" onClick={onOpenReadyUpdate}>
            <span>⬆ v{readyUpdate.version} 已就绪</span>
          </button>
        )}
        <button className="ctrl-btn" onClick={onToggleTheme} title="切换浅色/深色玻璃主题">
          <span>{theme === "dark" ? "🌙 暗夜" : "☀ 浅色"}</span>
        </button>
        <button className={`ctrl-btn ${privacyMask ? "active" : ""}`} onClick={onTogglePrivacy}>
          <span>{privacyMask ? "🙈 隐私脱敏: 开" : "👁 隐私脱敏: 关"}</span>
        </button>
        <button className={`ctrl-btn ${soundEnabled ? "active" : ""}`} onClick={onToggleSound}>
          <span>{soundEnabled ? "🔔 提示音: 开" : "🔕 提示音: 关"}</span>
        </button>
        <button className={`ctrl-btn ${ttsEnabled ? "active" : ""}`} onClick={onToggleTts} title="触发预警时系统语音朗读">
          <span>{ttsEnabled ? "🔊 语音播报: 开" : "🔇 语音播报: 关"}</span>
        </button>
        {isDesktop && (
          <>
            <button className={`ctrl-btn ${isPinned ? "active" : ""}`} onClick={onTogglePin}>
              <span>{isPinned ? "📌 已置顶" : "📌 置顶"}</span>
            </button>
            <button className="ctrl-btn" onClick={onToggleMiniBar}>
              <span>🗔 悬浮条</span>
            </button>
          </>
        )}
        <button className="ctrl-btn" onClick={onOpenAddStock}>
          ＋ 添加自选
        </button>
        <button className="ctrl-btn" onClick={onOpenSettings}>
          ⚙ 设置
        </button>
      </div>
    </header>
  );
}
