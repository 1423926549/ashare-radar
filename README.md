# A-Share Radar (`ashare-radar`)

个人中国股市盘中盯盘与四维异动告警工作台（**晨雾流体玻璃 `prism`** 视觉风格）。

## 技术栈与工程结构

- **后端 (`Rust` Workspace)**：
  - `crates/core`：多源行情（东方财富主源 + 腾讯/新浪自动降级）、A 股交易时段与节假日判定、内存环形滑动窗口、四维告警规则引擎（价位/量价/持仓风控/资金盘口）、SQLite WAL 存储、SMTP 邮件通知。
  - `crates/server`：Axum HTTP + WebSocket 实时推流服务，并直接托管 `web/dist` 前端静态资源。
  - `crates/desktop`：Tauri v2 原生 Windows 桌面客户端（复用 `crates/core` 与 `crates/server`），支持系统托盘常驻、Windows 原生告警通知、窗口置顶与迷你悬浮盯盘条。
- **前端 (`React + TypeScript + Vite`)**：
  - `web/`：晨雾流体玻璃风格看板，支持 WebSocket 实时推送、分时图（含 VWAP 均价线）、五档盘口与压单/拖单识别、主力资金流、轻量持仓与移动止盈及隐私脱敏。

## 快速启动（Windows）

### 1. 构建前端资源
```powershell
cd D:\antigravityProjects\ashare-radar\web
npm.cmd install
npm.cmd run build
```

### 2. 启动本地后端服务（同时托管前端页面）
```powershell
cd D:\antigravityProjects\ashare-radar
cargo run -p ashare-server
```
启动后浏览器访问：`http://127.0.0.1:8765`

### 3. 启动桌面客户端（Tauri v2，需先完成第 1 步构建前端）
```powershell
cd D:\antigravityProjects\ashare-radar
cargo run -p ashare-desktop
```
发布构建：`cargo build -p ashare-desktop --release`（产物位于 `target\release\ashare-desktop.exe`）。

### 4. 前后端分离开发模式
- 终端 1：`cargo run -p ashare-server`
- 终端 2：`cd web && npm.cmd run dev`（访问 `http://127.0.0.1:5173`，已配置 `/api` 与 `/ws` 代理）
