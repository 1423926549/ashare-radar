import { useEffect, useState } from "react";
import { api, invokeDesktop, isDesktopApp } from "../api";
import type { AlertSeverity, AppSettings, IndexItem, WatchlistItem } from "../types";

const PRESET_INDICES: IndexItem[] = [
  { symbol: "sh000001", name: "上证指数" },
  { symbol: "sz399001", name: "深证成指" },
  { symbol: "sz399006", name: "创业板指" },
  { symbol: "sh000300", name: "沪深300" },
  { symbol: "sh000688", name: "科创50" },
  { symbol: "sh000016", name: "上证50" },
  { symbol: "sh000905", name: "中证500" },
  { symbol: "sh000852", name: "中证1000" },
  { symbol: "sh000510", name: "中证A500" },
  { symbol: "bj899050", name: "北证50" },
];

const DEFAULT_INDICES: IndexItem[] = PRESET_INDICES.slice(0, 4);

function normalizeIndexSymbolClient(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s.includes(".")) {
    const [code, suffix] = s.split(".");
    if (["sh", "sz", "bj"].includes(suffix) && /^\d{6}$/.test(code)) {
      s = `${suffix}${code}`;
    }
  }
  if (/^(sh|sz|bj)\d{6}$/.test(s)) return s;
  if (/^\d{6}$/.test(s)) {
    if (s.startsWith("399")) return `sz${s}`;
    if (s.startsWith("899")) return `bj${s}`;
    return `sh${s}`;
  }
  return null;
}

interface SettingsModalProps {
  settings: AppSettings;
  watchlist: WatchlistItem[];
  onClose: () => void;
  onSave: (next: AppSettings) => Promise<void>;
  onRestored: () => Promise<void>;
  onCheckUpdate?: (
    customEndpoint: string,
    fallbackEndpoints: string[]
  ) => Promise<{ available: boolean; message: string }>;
}

export function SettingsModal({
  settings,
  watchlist,
  onClose,
  onSave,
  onRestored,
  onCheckUpdate,
}: SettingsModalProps) {
  const [form, setForm] = useState<AppSettings>(() => {
    const cloned = JSON.parse(JSON.stringify(settings)) as AppSettings;
    if (!cloned.webhook) {
      cloned.webhook = {
        enabled: false,
        provider: "wecom",
        url: "",
        token: "",
        severities: ["important", "urgent"],
      };
    }
    cloned.update_fallback_endpoints = cloned.update_fallback_endpoints || [];
    cloned.mini_symbols = cloned.mini_symbols || [];
    return cloned;
  });
  const [fallbackText, setFallbackText] = useState(
    (settings.update_fallback_endpoints || []).join("\n")
  );
  const [idxCodeInput, setIdxCodeInput] = useState("");
  const [idxNameInput, setIdxNameInput] = useState("");
  const [appVersion, setAppVersion] = useState("0.1.1");
  const [autostart, setAutostart] = useState(false);
  const [updateMsg, setUpdateMsg] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const desktopMode = isDesktopApp();

  useEffect(() => {
    if (!desktopMode) return;
    invokeDesktop<string>("get_app_version")
      .then((v) => {
        if (v) setAppVersion(v);
      })
      .catch(() => {});
    invokeDesktop<boolean>("get_autostart")
      .then((v) => {
        if (typeof v === "boolean") setAutostart(v);
      })
      .catch(() => {});
  }, [desktopMode]);

  const currentIndices = form.indices || [];

  const moveIndex = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= currentIndices.length) return;
    const next = [...currentIndices];
    [next[idx], next[target]] = [next[target], next[idx]];
    setForm({ ...form, indices: next });
  };

  const removeIndex = (symbol: string) => {
    setForm({ ...form, indices: currentIndices.filter((x) => x.symbol !== symbol) });
  };

  const addPresetIndex = (item: IndexItem) => {
    if (currentIndices.some((x) => x.symbol === item.symbol)) return;
    setForm({ ...form, indices: [...currentIndices, item] });
  };

  const handleAddCustomIndex = () => {
    const sym = normalizeIndexSymbolClient(idxCodeInput);
    if (!sym) {
      setMsg("请输入有效的 6 位指数代码（如 000688、399006、sh000016）");
      return;
    }
    if (currentIndices.some((x) => x.symbol === sym)) {
      setMsg(`指数 ${sym} 已在列表中`);
      return;
    }
    const presetMatch = PRESET_INDICES.find((p) => p.symbol === sym);
    const name = idxNameInput.trim() || presetMatch?.name || sym.slice(2);
    setForm({ ...form, indices: [...currentIndices, { symbol: sym, name }] });
    setIdxCodeInput("");
    setIdxNameInput("");
    setMsg("");
  };

  const toggleSev = (sev: AlertSeverity) => {
    const exists = form.email_severities.includes(sev);
    setForm({
      ...form,
      email_severities: exists
        ? form.email_severities.filter((s) => s !== sev)
        : [...form.email_severities, sev],
    });
  };

  const toggleWebhookSev = (sev: AlertSeverity) => {
    const exists = form.webhook.severities.includes(sev);
    setForm({
      ...form,
      webhook: {
        ...form.webhook,
        severities: exists
          ? form.webhook.severities.filter((s) => s !== sev)
          : [...form.webhook.severities, sev],
      },
    });
  };

  const toggleMiniSymbol = (symbol: string) => {
    const exists = form.mini_symbols.includes(symbol);
    setForm({
      ...form,
      mini_symbols: exists
        ? form.mini_symbols.filter((s) => s !== symbol)
        : [...form.mini_symbols, symbol],
    });
  };

  const buildPayload = (): AppSettings => {
    const parsedFallbacks = fallbackText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      ...form,
      update_fallback_endpoints: parsedFallbacks,
    };
  };

  const applyDesktopSideEffects = async (payload: AppSettings) => {
    if (!desktopMode) return;
    await invokeDesktop("set_autostart", { enabled: autostart });
    if (payload.boss_key.trim() !== settings.boss_key.trim()) {
      await invokeDesktop("set_boss_key", { shortcut: payload.boss_key.trim() });
    }
    await invokeDesktop("sync_desktop_appearance", {
      theme: payload.theme,
      miniOpacity: payload.mini_opacity,
      miniSymbols: payload.mini_symbols,
    });
  };

  const handleSave = async () => {
    setBusy(true);
    setMsg("");
    try {
      const payload = buildPayload();
      await onSave(payload);
      await applyDesktopSideEffects(payload);
      setMsg("设置已保存");
      setTimeout(onClose, 500);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const handleTestEmail = async () => {
    setBusy(true);
    setMsg("");
    try {
      const payload = buildPayload();
      await onSave(payload);
      const res = await api.testEmail();
      setMsg(res.message || "测试邮件发送成功");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "测试邮件发送失败");
    } finally {
      setBusy(false);
    }
  };

  const handleTestWebhook = async () => {
    setBusy(true);
    setMsg("");
    try {
      const payload = buildPayload();
      await onSave(payload);
      const res = await api.testWebhook();
      setMsg(res.message || "Webhook 测试消息发送成功");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Webhook 测试发送失败");
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async () => {
    const bundle = await api.exportBackup();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ashare-radar-backup.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setMsg("");
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await api.importBackup(parsed);
      await onRestored();
      setMsg("备份已恢复");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "恢复备份失败");
    } finally {
      setBusy(false);
    }
  };

  const miniCandidateItems: { symbol: string; name: string }[] = [
    ...currentIndices.map((i) => ({ symbol: i.symbol, name: i.name })),
    ...watchlist
      .filter((w) => !currentIndices.some((i) => i.symbol === w.symbol))
      .map((w) => ({ symbol: w.symbol, name: w.name })),
  ];

  const webhookPlaceholder =
    form.webhook.provider === "wecom"
      ? "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
      : form.webhook.provider === "dingtalk"
      ? "https://oapi.dingtalk.com/robot/send?access_token=..."
      : form.webhook.provider === "feishu"
      ? "https://open.feishu.cn/open-apis/bot/v2/hook/..."
      : form.webhook.provider === "pushplus"
      ? "留空则默认 https://www.pushplus.plus/send"
      : form.webhook.provider === "serverchan"
      ? "https://sctapi.ftqq.com/你的SendKey.send"
      : "https://your-webhook.example.com/notify";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong style={{ fontSize: 15 }}>系统设置、桌面偏好、推送通道与在线升级</strong>
          <button className="btn-ghost" onClick={onClose}>关闭</button>
        </div>

        {/* Theme, Voice & Polling */}
        <div className="sub-box">
          <div className="sub-title"><span>外观、语音与基础设置</span></div>
          <div className="form-grid">
            <div className="field">
              <label>界面视觉主题</label>
              <select
                value={form.theme}
                onChange={(e) => setForm({ ...form, theme: e.target.value as "light" | "dark" })}
              >
                <option value="light">晨雾流体玻璃（浅色）</option>
                <option value="dark">夜雾暗黑玻璃（深色）</option>
              </select>
            </div>
            <div className="field" style={{ justifyContent: "flex-end" }}>
              <label style={{ fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={form.tts_enabled}
                  onChange={(e) => setForm({ ...form, tts_enabled: e.target.checked })}
                  style={{ marginRight: 6 }}
                />
                触发预警时启用语音播报（中文 TTS）
              </label>
            </div>
            <div className="field">
              <label>盘中轮询间隔 (秒，2–60)</label>
              <input
                type="number"
                min="2"
                max="60"
                value={form.poll_interval_secs}
                onChange={(e) => setForm({ ...form, poll_interval_secs: Number(e.target.value) || 3 })}
              />
            </div>
            <div className="field">
              <label>服务端口（修改重启生效）</label>
              <input
                type="number"
                value={form.port}
                onChange={(e) => setForm({ ...form, port: Number(e.target.value) || 8765 })}
              />
            </div>
            <div className="field">
              <label>
                <input
                  type="checkbox"
                  checked={form.lan_access}
                  onChange={(e) => setForm({ ...form, lan_access: e.target.checked })}
                  style={{ marginRight: 6 }}
                />
                开启局域网访问 (0.0.0.0，重启生效)
              </label>
            </div>
            <div className="field">
              <label>局域网访问口令（可选）</label>
              <input
                type="text"
                value={form.lan_passcode}
                onChange={(e) => setForm({ ...form, lan_passcode: e.target.value })}
                placeholder="留空则免口令"
              />
            </div>
          </div>
        </div>

        {/* Desktop Specific: Autostart, Boss Key & Mini Bar */}
        {desktopMode && (
          <div className="sub-box">
            <div className="sub-title">
              <span>桌面端专属设置（开机自启、老板键与悬浮条）</span>
            </div>
            <div className="form-grid">
              <div className="field">
                <label>
                  <input
                    type="checkbox"
                    checked={autostart}
                    onChange={(e) => setAutostart(e.target.checked)}
                    style={{ marginRight: 6 }}
                  />
                  开机自动启动 A-Share Radar
                </label>
              </div>
              <div className="field">
                <label>
                  <input
                    type="checkbox"
                    checked={form.start_minimized}
                    onChange={(e) => setForm({ ...form, start_minimized: e.target.checked })}
                    style={{ marginRight: 6 }}
                  />
                  启动后静默驻留系统托盘（不弹窗）
                </label>
              </div>
              <div className="field">
                <label>全局老板键（一键隐藏/恢复所有窗口）</label>
                <input
                  type="text"
                  value={form.boss_key}
                  onChange={(e) => setForm({ ...form, boss_key: e.target.value })}
                  placeholder="例如: Alt+H 或 Ctrl+Shift+H"
                />
              </div>
              <div className="field">
                <label>迷你悬浮条不透明度: {Math.round(form.mini_opacity * 100)}%</label>
                <input
                  type="range"
                  min="0.45"
                  max="1"
                  step="0.05"
                  value={form.mini_opacity}
                  onChange={(e) => setForm({ ...form, mini_opacity: Number(e.target.value) })}
                />
              </div>
              <div className="field full">
                <label>悬浮条固定展示标的（不选则默认展示前 2 指数 + 前 4 自选）</label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {miniCandidateItems.map((item) => {
                    const checked = form.mini_symbols.includes(item.symbol);
                    return (
                      <button
                        type="button"
                        key={item.symbol}
                        className={`tab-btn ${checked ? "active" : ""}`}
                        onClick={() => toggleMiniSymbol(item.symbol)}
                        style={{ border: "1px solid var(--border-soft)" }}
                      >
                        {checked ? "✓ " : ""}
                        {item.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Top Indices */}
        <div className="sub-box">
          <div className="sub-title">
            <span>顶部大盘指数配置 ({currentIndices.length})</span>
            <button
              className="tab-btn"
              onClick={() => setForm({ ...form, indices: [...DEFAULT_INDICES] })}
            >
              恢复默认 4 指数
            </button>
          </div>

          {currentIndices.length === 0 ? (
            <div className="muted" style={{ fontSize: 11.5 }}>
              已清空顶部指数（保存后将隐藏顶部指数卡片），可从下方添加常用或自定义指数。
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {currentIndices.map((item, idx) => (
                <div className="rule-item" key={item.symbol} style={{ padding: "6px 10px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <strong style={{ fontSize: 12.5 }}>{item.name}</strong>
                    <span className="num muted" style={{ fontSize: 11 }}>{item.symbol}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <button className="tab-btn" disabled={idx === 0} onClick={() => moveIndex(idx, -1)}>↑</button>
                    <button className="tab-btn" disabled={idx === currentIndices.length - 1} onClick={() => moveIndex(idx, 1)}>↓</button>
                    <button className="tab-btn" style={{ color: "var(--up)" }} onClick={() => removeIndex(item.symbol)}>移除</button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {PRESET_INDICES.some((p) => !currentIndices.some((c) => c.symbol === p.symbol)) && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center", marginTop: 2 }}>
              <span className="muted" style={{ fontSize: 11 }}>常用指数：</span>
              {PRESET_INDICES.filter((p) => !currentIndices.some((c) => c.symbol === p.symbol)).map((p) => (
                <button
                  key={p.symbol}
                  className="ch-badge"
                  style={{ cursor: "pointer" }}
                  onClick={() => addPresetIndex(p)}
                >
                  ＋ {p.name}
                </button>
              ))}
            </div>
          )}

          <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 4 }}>
            <input
              type="text"
              value={idxCodeInput}
              onChange={(e) => setIdxCodeInput(e.target.value)}
              placeholder="代码如 000688 / 399006"
              style={{ flex: 1, padding: "6px 9px", borderRadius: 8, border: "1px solid var(--border-soft)", background: "var(--surface-solid)", fontSize: 12 }}
            />
            <input
              type="text"
              value={idxNameInput}
              onChange={(e) => setIdxNameInput(e.target.value)}
              placeholder="显示名称(可选)"
              style={{ flex: 1, padding: "6px 9px", borderRadius: 8, border: "1px solid var(--border-soft)", background: "var(--surface-solid)", fontSize: 12 }}
            />
            <button className="btn-ghost" onClick={handleAddCustomIndex}>添加</button>
          </div>
        </div>

        {/* Domestic Webhook Push */}
        <div className="sub-box">
          <div className="sub-title">
            <span>国内即时推送（企微 / 钉钉 / 飞书 / PushPlus / Server酱）</span>
            <label style={{ fontSize: 12, fontWeight: 500 }}>
              <input
                type="checkbox"
                checked={form.webhook.enabled}
                onChange={(e) =>
                  setForm({ ...form, webhook: { ...form.webhook, enabled: e.target.checked } })
                }
                style={{ marginRight: 6 }}
              />
              启用 Webhook 推送
            </label>
          </div>

          <div style={{ display: "flex", gap: 14, fontSize: 12, marginBottom: 4 }}>
            <span className="muted">同步推送级别：</span>
            {(
              [
                ["normal", "普通"],
                ["important", "重要"],
                ["urgent", "紧急"],
              ] as [AlertSeverity, string][]
            ).map(([sev, label]) => (
              <label key={sev}>
                <input
                  type="checkbox"
                  checked={form.webhook.severities.includes(sev)}
                  onChange={() => toggleWebhookSev(sev)}
                  style={{ marginRight: 4 }}
                />
                {label}
              </label>
            ))}
          </div>

          <div className="form-grid">
            <div className="field">
              <label>推送渠道类型</label>
              <select
                value={form.webhook.provider}
                onChange={(e) =>
                  setForm({ ...form, webhook: { ...form.webhook, provider: e.target.value } })
                }
              >
                <option value="wecom">企业微信群机器人</option>
                <option value="dingtalk">钉钉群机器人</option>
                <option value="feishu">飞书群机器人</option>
                <option value="pushplus">PushPlus（微信推送）</option>
                <option value="serverchan">Server酱（微信推送）</option>
                <option value="custom">自定义 JSON Webhook</option>
              </select>
            </div>
            <div className="field">
              <label>Token / Bearer 密钥（PushPlus 必填，其它按需）</label>
              <input
                type="password"
                value={form.webhook.token}
                onChange={(e) =>
                  setForm({ ...form, webhook: { ...form.webhook, token: e.target.value } })
                }
                placeholder="PushPlus Token 或自定义 Bearer"
              />
            </div>
            <div className="field full">
              <label>Webhook 请求地址</label>
              <input
                type="url"
                value={form.webhook.url}
                onChange={(e) =>
                  setForm({ ...form, webhook: { ...form.webhook, url: e.target.value } })
                }
                placeholder={webhookPlaceholder}
              />
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button className="btn-ghost" disabled={busy} onClick={handleTestWebhook}>
              发送测试消息
            </button>
          </div>
        </div>

        {/* SMTP Email */}
        <div className="sub-box">
          <div className="sub-title">
            <span>邮件通知（SMTP）</span>
            <label style={{ fontSize: 12, fontWeight: 500 }}>
              <input
                type="checkbox"
                checked={form.smtp.enabled}
                onChange={(e) => setForm({ ...form, smtp: { ...form.smtp, enabled: e.target.checked } })}
                style={{ marginRight: 6 }}
              />
              启用邮件推送
            </label>
          </div>

          <div style={{ display: "flex", gap: 14, fontSize: 12, marginBottom: 4 }}>
            <span className="muted">同步发信级别：</span>
            {(
              [
                ["normal", "普通"],
                ["important", "重要"],
                ["urgent", "紧急"],
              ] as [AlertSeverity, string][]
            ).map(([sev, label]) => (
              <label key={sev}>
                <input
                  type="checkbox"
                  checked={form.email_severities.includes(sev)}
                  onChange={() => toggleSev(sev)}
                  style={{ marginRight: 4 }}
                />
                {label}
              </label>
            ))}
          </div>

          <div className="form-grid">
            <div className="field">
              <label>SMTP 服务器</label>
              <input
                type="text"
                placeholder="smtp.qq.com"
                value={form.smtp.host}
                onChange={(e) => setForm({ ...form, smtp: { ...form.smtp, host: e.target.value } })}
              />
            </div>
            <div className="field">
              <label>端口 (465 SSL / 587 STARTTLS)</label>
              <input
                type="number"
                value={form.smtp.port}
                onChange={(e) => setForm({ ...form, smtp: { ...form.smtp, port: Number(e.target.value) || 465 } })}
              />
            </div>
            <div className="field">
              <label>用户名</label>
              <input
                type="text"
                value={form.smtp.username}
                onChange={(e) => setForm({ ...form, smtp: { ...form.smtp, username: e.target.value } })}
              />
            </div>
            <div className="field">
              <label>授权码 / 密码</label>
              <input
                type="password"
                value={form.smtp.password}
                onChange={(e) => setForm({ ...form, smtp: { ...form.smtp, password: e.target.value } })}
              />
            </div>
            <div className="field">
              <label>发件邮箱</label>
              <input
                type="email"
                value={form.smtp.from_email}
                onChange={(e) => setForm({ ...form, smtp: { ...form.smtp, from_email: e.target.value } })}
              />
            </div>
            <div className="field">
              <label>收件邮箱</label>
              <input
                type="email"
                value={form.smtp.to_email}
                onChange={(e) => setForm({ ...form, smtp: { ...form.smtp, to_email: e.target.value } })}
              />
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
            <label style={{ fontSize: 12 }}>
              <input
                type="checkbox"
                checked={form.smtp.use_tls}
                onChange={(e) => setForm({ ...form, smtp: { ...form.smtp, use_tls: e.target.checked } })}
                style={{ marginRight: 5 }}
              />
              使用 TLS 加密
            </label>
            <button className="btn-ghost" disabled={busy} onClick={handleTestEmail}>
              发送测试邮件
            </button>
          </div>
        </div>

        {/* Auto-Update & Multi-Endpoint Mirror */}
        {desktopMode && (
          <div className="sub-box">
            <div className="sub-title">
              <span>应用版本与在线升级（支持多线路加速）</span>
              <span className="num muted">当前 v{appVersion}</span>
            </div>
            <div className="field">
              <label>主更新清单地址 latest.json（留空则使用内置默认 GitHub Releases）</label>
              <input
                type="url"
                value={form.update_endpoint || ""}
                onChange={(e) => setForm({ ...form, update_endpoint: e.target.value })}
                placeholder="https://github.com/1423926549/ashare-radar/releases/latest/download/latest.json"
              />
            </div>
            <div className="field">
              <label>备用加速更新源（每行一个 latest.json 地址，主地址超时/失败时自动回退）</label>
              <textarea
                rows={2}
                value={fallbackText}
                onChange={(e) => setFallbackText(e.target.value)}
                placeholder="例如: https://你的加速域名/latest.json"
              />
            </div>
            <label style={{ fontSize: 12 }}>
              <input
                type="checkbox"
                checked={form.auto_download_update}
                onChange={(e) => setForm({ ...form, auto_download_update: e.target.checked })}
                style={{ marginRight: 6 }}
              />
              检测到新版本后自动在后台静默下载并验签，就绪后在顶部提示重启
            </label>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span className="muted" style={{ fontSize: 11.5 }}>
                {updateMsg || "启动时自动检查，也可手动触发检查"}
              </span>
              <button
                className="btn-ghost"
                disabled={busy}
                onClick={async () => {
                  if (!onCheckUpdate) return;
                  setBusy(true);
                  setUpdateMsg("正在检查更新...");
                  try {
                    const fallbacks = fallbackText
                      .split(/\r?\n/)
                      .map((s) => s.trim())
                      .filter(Boolean);
                    const res = await onCheckUpdate(form.update_endpoint || "", fallbacks);
                    setUpdateMsg(res.message);
                  } catch (e) {
                    setUpdateMsg(e instanceof Error ? e.message : String(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                检查更新
              </button>
            </div>
          </div>
        )}

        {/* JSON Backup */}
        <div className="sub-box">
          <div className="sub-title"><span>配置与自选备份（JSON）</span></div>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button className="btn-ghost" onClick={handleExport}>导出 JSON 备份</button>
            <label className="btn-ghost" style={{ cursor: "pointer" }}>
              导入 JSON 恢复
              <input
                type="file"
                accept="application/json"
                style={{ display: "none" }}
                onChange={(e) => handleImportFile(e.target.files?.[0])}
              />
            </label>
          </div>
        </div>

        {msg && <div style={{ fontSize: 12, fontWeight: 600, color: "var(--accent)" }}>{msg}</div>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button className="btn-ghost" onClick={onClose}>取消</button>
          <button className="btn-primary" disabled={busy} onClick={handleSave}>保存设置</button>
        </div>
      </div>
    </div>
  );
}
