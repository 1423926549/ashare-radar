import { useEffect, useState } from "react";
import { api, invokeDesktop, isDesktopApp } from "../api";
import type { AlertSeverity, AppSettings, IndexItem } from "../types";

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
  onClose: () => void;
  onSave: (next: AppSettings) => Promise<void>;
  onRestored: () => Promise<void>;
  onCheckUpdate?: (customEndpoint: string) => Promise<{ available: boolean; message: string }>;
}

export function SettingsModal({ settings, onClose, onSave, onRestored, onCheckUpdate }: SettingsModalProps) {
  const [form, setForm] = useState<AppSettings>(() => JSON.parse(JSON.stringify(settings)));
  const [idxCodeInput, setIdxCodeInput] = useState("");
  const [idxNameInput, setIdxNameInput] = useState("");
  const [appVersion, setAppVersion] = useState("0.1.0");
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

  const handleSave = async () => {
    setBusy(true);
    setMsg("");
    try {
      await onSave(form);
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
      await onSave(form);
      const res = await api.testEmail();
      setMsg(res.message || "测试邮件发送成功");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "测试邮件发送失败");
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

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong style={{ fontSize: 15 }}>系统设置、大盘指数、邮件通道与备份</strong>
          <button className="btn-ghost" onClick={onClose}>关闭</button>
        </div>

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
              已清空顶部指数（保存后将隐藏顶部指数条），可从下方添加常用或自定义指数。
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
                    <button
                      className="tab-btn"
                      disabled={idx === 0}
                      onClick={() => moveIndex(idx, -1)}
                      title="上移"
                    >
                      ↑
                    </button>
                    <button
                      className="tab-btn"
                      disabled={idx === currentIndices.length - 1}
                      onClick={() => moveIndex(idx, 1)}
                      title="下移"
                    >
                      ↓
                    </button>
                    <button
                      className="tab-btn"
                      style={{ color: "var(--up)" }}
                      onClick={() => removeIndex(item.symbol)}
                    >
                      移除
                    </button>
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
              style={{ flex: 1, padding: "6px 9px", borderRadius: 8, border: "1px solid var(--border-soft)", background: "rgba(255,255,255,0.85)", fontSize: 12 }}
            />
            <input
              type="text"
              value={idxNameInput}
              onChange={(e) => setIdxNameInput(e.target.value)}
              placeholder="显示名称(可选)"
              style={{ flex: 1, padding: "6px 9px", borderRadius: 8, border: "1px solid var(--border-soft)", background: "rgba(255,255,255,0.85)", fontSize: 12 }}
            />
            <button className="btn-ghost" onClick={handleAddCustomIndex}>添加</button>
          </div>
        </div>

        <div className="form-grid">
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
              开启局域网访问 (0.0.0.0，修改重启生效)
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

        {desktopMode && (
          <div className="sub-box">
            <div className="sub-title">
              <span>应用版本与在线升级（GitHub Releases）</span>
              <span className="num muted">当前 v{appVersion}</span>
            </div>
            <div className="field">
              <label>更新清单地址 latest.json（留空则使用内置默认仓库地址）</label>
              <input
                type="url"
                value={form.update_endpoint || ""}
                onChange={(e) => setForm({ ...form, update_endpoint: e.target.value })}
                placeholder="https://github.com/1423926549/ashare-radar/releases/latest/download/latest.json"
              />
            </div>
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
                    const res = await onCheckUpdate(form.update_endpoint || "");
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
