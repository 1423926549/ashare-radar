import { useEffect, useState } from "react";
import { api } from "../api";
import type { SearchCandidate } from "../types";

interface AddStockModalProps {
  customGroups: string[];
  onClose: () => void;
  onAddSingle: (symbol: string, name: string, groupName: string) => Promise<void>;
  onBatchImport: (codes: string, groupName: string) => Promise<{ addedCount: number; invalid: string[] }>;
}

export function AddStockModal({ customGroups, onClose, onAddSingle, onBatchImport }: AddStockModalProps) {
  const [tab, setTab] = useState<"search" | "batch">("search");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchCandidate[]>([]);
  const [groupName, setGroupName] = useState("watch");
  const [batchText, setBatchText] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const list = await api.search(query);
        if (active) setResults(list);
      } catch {
        // ignore
      }
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query]);

  const handleBatch = async () => {
    if (!batchText.trim()) return;
    setBusy(true);
    setStatusMsg("");
    try {
      const res = await onBatchImport(batchText, groupName);
      setStatusMsg(
        `成功导入 ${res.addedCount} 只标的` +
          (res.invalid.length > 0 ? `；未识别代码: ${res.invalid.join(", ")}` : "")
      );
      if (res.invalid.length === 0) {
        setTimeout(onClose, 700);
      }
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : "导入失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong style={{ fontSize: 15 }}>添加自选 / 批量导入</strong>
          <button className="btn-ghost" onClick={onClose}>关闭</button>
        </div>

        <div className="pill-tabs">
          <button className={`tab-btn ${tab === "search" ? "active" : ""}`} onClick={() => setTab("search")}>
            搜索添加
          </button>
          <button className={`tab-btn ${tab === "batch" ? "active" : ""}`} onClick={() => setTab("batch")}>
            批量导入代码
          </button>
        </div>

        <div className="field">
          <label>目标分组</label>
          <select value={groupName} onChange={(e) => setGroupName(e.target.value)}>
            <option value="watch">自选观察</option>
            <option value="holding">持仓</option>
            <option value="etf">ETF</option>
            {customGroups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>

        {tab === "search" ? (
          <>
            <div className="field">
              <label>输入代码或名称（支持 A 股主板 / 创业板 / 科创板 / 北交所 / ETF）</label>
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="例如: 600519、宁德时代、159915..."
                autoFocus
              />
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 280, overflowY: "auto" }}>
              {results.map((c) => (
                <div className="rule-item" key={c.symbol}>
                  <div>
                    <strong>{c.name}</strong>{" "}
                    <span className="num muted">{c.code}</span>{" "}
                    <span className="board-tag">{c.board}</span>
                  </div>
                  <button
                    className="btn-primary"
                    onClick={async () => {
                      await onAddSingle(c.symbol, c.name, groupName);
                      onClose();
                    }}
                  >
                    添加
                  </button>
                </div>
              ))}
              {results.length === 0 && (
                <div className="muted" style={{ textAlign: "center", padding: 16 }}>
                  暂无匹配标的
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="field">
              <label>粘贴股票或 ETF 代码（支持空格、逗号、换行分隔）</label>
              <textarea
                rows={4}
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                placeholder={"600519, 000858\n300750 510300\n688256.SH"}
              />
            </div>
            {statusMsg && <div style={{ fontSize: 12, color: "var(--accent)" }}>{statusMsg}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="btn-ghost" onClick={onClose}>取消</button>
              <button className="btn-primary" disabled={busy} onClick={handleBatch}>
                {busy ? "导入中..." : "立即批量导入"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
