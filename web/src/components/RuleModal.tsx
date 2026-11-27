import { useState } from "react";
import type { AlertRule, AlertSeverity, RuleKind, TriggerMode } from "../types";
import { DIMENSION_LABELS, RULE_KIND_META, SEVERITY_LABELS, TRIGGER_MODE_LABELS } from "../utils";

interface RuleModalProps {
  symbol: string;
  stockName: string;
  editingRule?: AlertRule | null;
  onClose: () => void;
  onSave: (rule: Omit<AlertRule, "id" | "created_at">, existingId?: string) => Promise<void>;
}

const RULE_KINDS = Object.keys(RULE_KIND_META) as RuleKind[];

export function RuleModal({ symbol, stockName, editingRule, onClose, onSave }: RuleModalProps) {
  const initialKind: RuleKind = editingRule?.kind || "price_above";
  const [kind, setKind] = useState<RuleKind>(initialKind);
  const [name, setName] = useState(editingRule?.name || RULE_KIND_META[initialKind].label);
  const [threshold, setThreshold] = useState(
    String(editingRule?.threshold ?? RULE_KIND_META[initialKind].defaultThreshold)
  );
  const [windowMinutes, setWindowMinutes] = useState(String(editingRule?.window_minutes ?? 3));
  const [triggerMode, setTriggerMode] = useState<TriggerMode>(editingRule?.trigger_mode || "once_per_day");
  const [cooldownMinutes, setCooldownMinutes] = useState(String(editingRule?.cooldown_minutes ?? 5));
  const [severity, setSeverity] = useState<AlertSeverity>(editingRule?.severity || "important");
  const [saving, setSaving] = useState(false);

  const meta = RULE_KIND_META[kind];

  const handleKindChange = (next: RuleKind) => {
    setKind(next);
    const nextMeta = RULE_KIND_META[next];
    if (!editingRule) {
      setName(`${nextMeta.label} ${nextMeta.defaultThreshold}${nextMeta.unit === "自动" ? "" : nextMeta.unit}`);
      setThreshold(String(nextMeta.defaultThreshold));
    }
  };

  const handleSubmit = async () => {
    setSaving(true);
    try {
      await onSave(
        {
          symbol,
          name: name.trim() || meta.label,
          dimension: meta.dimension,
          kind,
          threshold: Number(threshold) || 0,
          window_minutes: meta.needsWindow ? Math.max(1, Number(windowMinutes) || 3) : null,
          trigger_mode: triggerMode,
          cooldown_minutes: Math.max(1, Number(cooldownMinutes) || 5),
          severity,
          enabled: editingRule ? editingRule.enabled : true,
        },
        editingRule?.id
      );
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong style={{ fontSize: 15 }}>
            {editingRule ? "编辑告警规则" : "新建告警规则"} · {stockName} ({symbol})
          </strong>
          <button className="btn-ghost" onClick={onClose}>关闭</button>
        </div>

        <div className="form-grid">
          <div className="field full">
            <label>监控规则类型（归属维度：{DIMENSION_LABELS[meta.dimension]}）</label>
            <select value={kind} onChange={(e) => handleKindChange(e.target.value as RuleKind)}>
              {RULE_KINDS.map((k) => (
                <option key={k} value={k}>
                  [{DIMENSION_LABELS[RULE_KIND_META[k].dimension]}] {RULE_KIND_META[k].label}
                </option>
              ))}
            </select>
          </div>

          <div className="field full">
            <label>规则展示名称</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="field">
            <label>触发阈值 ({meta.unit})</label>
            <input
              type="number"
              step="0.01"
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
            />
          </div>

          {meta.needsWindow && (
            <div className="field">
              <label>时间窗口 (分钟)</label>
              <input
                type="number"
                min="1"
                max="30"
                value={windowMinutes}
                onChange={(e) => setWindowMinutes(e.target.value)}
              />
            </div>
          )}

          <div className="field">
            <label>防刷屏触发模式</label>
            <select value={triggerMode} onChange={(e) => setTriggerMode(e.target.value as TriggerMode)}>
              {(Object.keys(TRIGGER_MODE_LABELS) as TriggerMode[]).map((m) => (
                <option key={m} value={m}>
                  {TRIGGER_MODE_LABELS[m]}
                </option>
              ))}
            </select>
          </div>

          {triggerMode === "cooldown_minutes" && (
            <div className="field">
              <label>冷却时间 (分钟)</label>
              <input
                type="number"
                min="1"
                value={cooldownMinutes}
                onChange={(e) => setCooldownMinutes(e.target.value)}
              />
            </div>
          )}

          <div className="field">
            <label>告警级别（用于通道分流）</label>
            <select value={severity} onChange={(e) => setSeverity(e.target.value as AlertSeverity)}>
              {(Object.keys(SEVERITY_LABELS) as AlertSeverity[]).map((s) => (
                <option key={s} value={s}>
                  {SEVERITY_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <button className="btn-ghost" onClick={onClose}>取消</button>
          <button className="btn-primary" disabled={saving} onClick={handleSubmit}>
            {saving ? "保存中..." : "保存规则"}
          </button>
        </div>
      </div>
    </div>
  );
}
