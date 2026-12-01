import { useEffect, useState } from "react";
import { invokeDesktop, listenDesktopEvent } from "../api";
import type { UpdateInfo, UpdateProgress } from "../types";

interface UpdateModalProps {
  info: UpdateInfo;
  customEndpoint: string;
  fallbackEndpoints: string[];
  readyMode?: boolean;
  onClose: () => void;
}

export function UpdateModal({
  info,
  customEndpoint,
  fallbackEndpoints,
  readyMode = false,
  onClose,
}: UpdateModalProps) {
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [errMsg, setErrMsg] = useState("");

  useEffect(() => {
    let unlisten = () => {};
    void listenDesktopEvent<UpdateProgress>("update-progress", (p) => {
      setProgress(p);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten();
    };
  }, []);

  const handleInstall = async () => {
    setInstalling(true);
    setErrMsg("");
    try {
      if (readyMode) {
        await invokeDesktop("apply_downloaded_update");
      } else {
        await invokeDesktop("install_update", {
          customEndpoint: customEndpoint.trim() || null,
          fallbackEndpoints: fallbackEndpoints.length > 0 ? fallbackEndpoints : null,
        });
      }
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
      setInstalling(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !installing && onClose()}>
      <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong style={{ fontSize: 15 }}>
            {readyMode ? `新版本 v${info.version} 已准备就绪` : `发现新版本 v${info.version}`}
          </strong>
          {!installing && (
            <button className="btn-ghost" onClick={onClose}>
              关闭
            </button>
          )}
        </div>

        <div className="num muted" style={{ fontSize: 12 }}>
          当前版本 v{info.current_version} → 最新版本 <strong className="up">v{info.version}</strong>
        </div>

        <div className="sub-box" style={{ maxHeight: 180, overflowY: "auto" }}>
          <div className="sub-title">
            <span>更新内容</span>
          </div>
          <div style={{ fontSize: 12.5, whiteSpace: "pre-wrap", lineHeight: 1.55 }}>
            {info.notes?.trim() || "常规性能优化与体验改进。"}
          </div>
        </div>

        {readyMode && !installing && (
          <div style={{ fontSize: 12, color: "var(--down)", fontWeight: 600 }}>
            安装包已于后台下载并通过 Ed25519 数字签名校验，点击下方按钮即可覆盖升级并重启。
          </div>
        )}

        {installing && !readyMode && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }} className="num">
              <span>正在下载并校验数字签名...</span>
              <span>{progress ? `${progress.percent}%` : "准备中"}</span>
            </div>
            <div className="flow-mini-track" style={{ height: 8 }}>
              <div
                style={{
                  height: "100%",
                  width: `${progress?.percent ?? 8}%`,
                  background: "var(--accent)",
                  transition: "width 0.15s ease",
                }}
              />
            </div>
          </div>
        )}

        {errMsg && (
          <div className="up" style={{ fontSize: 12 }}>
            {errMsg}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          {!installing && (
            <button className="btn-ghost" onClick={onClose}>
              稍后提醒
            </button>
          )}
          <button className="btn-primary" disabled={installing} onClick={handleInstall}>
            {installing
              ? "正在安装并重启..."
              : readyMode
              ? "立即安装并重启"
              : "立即下载并重启更新"}
          </button>
        </div>
      </div>
    </div>
  );
}
