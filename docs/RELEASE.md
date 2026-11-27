# 在线升级与 GitHub Releases 发版指南

本项目已集成 `tauri-plugin-updater`（Ed25519 签名校验 + 应用内下载进度与自动重启安装），采用 **GitHub Releases** 免费托管更新包。

> **隐私提示**：如果你不想公开项目源码，可以只新建一个**空的公开 GitHub 仓库**（例如 `yourname/ashare-radar-releases`）专门用来发 Release 上传安装包与 `latest.json`，源码继续保留在本地或私有仓库。

---

## 一、首次配置你的 GitHub 仓库地址

1. 打开 [tauri.conf.json](file:///D:/antigravityProjects/ashare-radar/crates/desktop/tauri.conf.json)，将 `plugins.updater.endpoints` 中的地址改成你自己的仓库：
   ```json
   "endpoints": [
     "https://github.com/你的用户名/你的仓库名/releases/latest/download/latest.json"
   ]
   ```
   > 签名公钥 `pubkey` 已经为你生成并写入该文件；对应的私钥保存在本地 [updater.key](file:///D:/antigravityProjects/ashare-radar/keys/updater.key)（已在 `.gitignore` 中排除，**切勿泄露或丢失**）。
2. 如果你暂时不想重新编译，也可以直接在客户端 **「⚙ 设置 → 应用版本与在线升级」** 中填写自定义 `latest.json` 地址（留空则使用安装包内置地址）。

---

## 二、每次发布新版本（本地一键打包脚本）

1. 提高版本号：同时修改以下 3 处版本号（例如从 `0.1.0` 升到 `0.2.0`）：
   - [tauri.conf.json](file:///D:/antigravityProjects/ashare-radar/crates/desktop/tauri.conf.json) 的 `"version"`
   - [crates/desktop/Cargo.toml](file:///D:/antigravityProjects/ashare-radar/crates/desktop/Cargo.toml) 的 `version`
   - [web/package.json](file:///D:/antigravityProjects/ashare-radar/web/package.json) 的 `"version"`
2. 在 PowerShell 运行一键打包与签名脚本：
   ```powershell
   cd D:\antigravityProjects\ashare-radar
   powershell -ExecutionPolicy Bypass -File .\scripts\build-release.ps1 -GithubRepo "你的用户名/你的仓库名" -Notes "新增xxx功能，修复xxx问题"
   ```
3. 脚本执行完后会在 `target\release\bundle\nsis\` 下输出两个文件：
   - `A-Share Radar_0.2.0_x64-setup.exe`（Windows 安装包，给首次安装的朋友用）
   - `latest.json`（更新清单，内含 Ed25519 签名与下载地址）
4. 打开你的 GitHub 仓库 → **Releases** → **Draft a new release**（Tag 填 `v0.2.0`），把上述 **2 个文件**拖入附件并点击 **Publish release** 即可。

之后，已经安装旧版本的朋友在启动软件（或右键托盘 →「检查更新」/ 设置页点「检查更新」）时，就会自动收到升级弹窗并一键完成更新。
