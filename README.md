# Wallpaper Engine Sync (`wpe-video-bg`)

将 **Wallpaper Engine** 动态壁纸实时同步导入 **Google Antigravity** 内部背景层的零依赖 Native Sidecar 插件。

A zero-dependency Google Antigravity Native Sidecar plugin that syncs your active **Wallpaper Engine** wallpaper (4K 60fps video, web, or scene) directly into Antigravity's internal background layer — **100% solid window, zero desktop icons, single native desktop audio source**.

---

## 核心特性 / Features

- **实时跟随桌面切换（Real-time `config.json` Sync）**：监听 Wallpaper Engine 的 `config.json`，桌面端切壁纸后 Antigravity 内部背景自动双缓冲淡入淡出同步，无需手动再选一遍；支持递归解析 `dependency` 预设壁纸。
- **100% 实心窗口 · 0 桌面图标**：不修改 `WS_EX_LAYERED`、不镜像桌面 `Progman`，文字锐利清晰，完全不会透出桌面图标。
- **单源原生桌面音效**：Antigravity 内部所有 `<video>` / `<audio>` / `AudioContext` 均强制静音，音频始终由 Wallpaper Engine 桌面端输出，无回声、无重复音源。
- **全类型原生高清解析**：
  - **`video`**：通过本机 `127.0.0.1` HTTP `Range` (`206 Partial Content`) 零拷贝直推原画 4K/2K 60fps MP4/WebM；遇到 HEVC 等不兼容编码时后台自动用 `ffmpeg` 转码缓存为 H.264。
  - **`web`**：使用静音沙箱 `<iframe>` 渲染，自动注入静音脚本拦截 `<audio>` / `<video>` / `AudioContext`。
  - **`scene`**：内置纯 JS `scene.pkg` (`PKGV`) 与 `.tex` (`TEXB0001..0004`) 解析器，拒绝拉伸 320px 工坊缩略图：
    - 场景内嵌 4K MP4：按字节切片零拷贝 HTTP `Range 206` 直接串流播放（`SCENE 4K MP4`）。
    - 场景内置 PNG / JPG / WebP 母片：智能评分挑选主背景图并用 `ffmpeg` Lanczos 输出高清 JPEG（最高 `2560px` 宽）。
    - 场景内置 LZ4 + DXT1/DXT3/DXT5 压缩纹理：纯 JS 解压与解码后输出高清画面。
- **与 `agy-beautify` 和谐共存**：背景舞台 `#wpe-bg-stage` 精准锚定在 `#agy-beautify-wallpaper-layer` 之后、`#root` 之前，保留液态玻璃折射效果；内置「清晰阅读背景（`clearChatBackdrop`）」开关，减弱聊天正文区重度高斯模糊。
- **零 npm 依赖**：纯 Node.js ESM 实现，自带 Antigravity 侧边栏控制面板与本地控制页。

---

## 环境要求 / Requirements

- Windows 10 / 11
- [Google Antigravity](https://antigravity.google)（支持插件与 Sidecar）
- [Wallpaper Engine](https://store.steampowered.com/app/431960/Wallpaper_Engine/)（Steam 版）
- Node.js 22+（推荐 24）
- `ffmpeg` 与 `ffprobe` 已加入系统 `PATH`（用于高清缩放、HEVC 转码与 DXT/RAW 编码）

---

## 一键安装 / Installation

在 PowerShell 中执行（自动确保插件目录存在）：

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.gemini\config\plugins" | Out-Null
git clone https://github.com/baixiaohuo413-eng/wpe-video-bg.git "$env:USERPROFILE\.gemini\config\plugins\wpe-video-bg"
```

> 如尚未安装 `ffmpeg` / `ffprobe`，可执行 `winget install Gyan.FFmpeg` 后重启终端。

> 插件会自动探测多盘符 Steam 库中的 Wallpaper Engine 路径（读取 `libraryfolders.vdf` 并扫描常见 `C/D/E/F/G` 盘符安装目录），无需手动修改配置文件。

后续更新：

```powershell
git -C "$env:USERPROFILE\.gemini\config\plugins\wpe-video-bg" pull
```

安装完成后：
1. 重启 Antigravity（或在 **Customizations / Plugins** 中找到 **Wallpaper Engine Sync** 并确保已启用）。
2. 打开侧边栏入口 `sidecar://wpe-video-bg/wpe_bg/` 即可实时调节参数与快捷切换工坊壁纸。

---

## 保留桌面原声音效（推荐设置一次）

Wallpaper Engine 默认在窗口最大化或全屏时会暂停播放。若希望使用 Antigravity 时桌面声音持续输出：

1. 打开 **Wallpaper Engine → 设置 → 性能 → 应用程序规则 → 添加**
2. 选择 `Antigravity.exe`
3. 将条件设为 **「保持运行」** 并保存

---

## 控制面板功能

- 实时显示当前壁纸标题、ID、依赖链、类型、分辨率与 CDP 连接状态
- 一键启用/停用内部背景层与强制同步
- 实时调节：**遮罩保护 (`0%–85%`)**、**亮度**、**饱和度**、**背景模糊**、**填充方式 (`cover` / `contain`)**
- 开关：**静态场景轻呼吸动态**、**清晰阅读背景**、**网页壁纸静音内嵌**、**窗口隐藏时暂停视频**
- 工坊壁纸快捷列表：直接调用 `wallpaper64.exe -control openWallpaper` 同步切换桌面与 Antigravity

> 运行时配置文件（`settings.json`、`runtime.json`、`cdp-port-cache.json`）与高清缓存（`cache/`）统一保存在 `~/.gemini/config/wpe-video-bg/`，不会污染插件目录。

---

## 目录结构 / Structure

```text
wpe-video-bg/
├── plugin.json                      # Antigravity 插件清单
├── assets/logo.svg                  # 插件图标
├── skills/wpe-video-bg/SKILL.md     # 技能说明
└── sidecars/wpe_bg/
    ├── sidecar.json                 # Sidecar 清单
    ├── server.mjs                   # 单实例协调、媒体/API 服务与 Sidecar 入口
    ├── wpe_watcher.mjs              # Wallpaper Engine config.json 监听与依赖解析
    ├── pkg_extractor.mjs            # 纯 JS scene.pkg / .tex / LZ4 / DXT1-3-5 解析器
    ├── media_pipeline.mjs           # ffprobe 探测、HTTP Range 206 流与静音脚本
    ├── page_runtime.mjs             # 渲染层双缓冲舞台与 agy-beautify 共存样式
    ├── cdp_injector.mjs             # 直连 127.0.0.1 的 CDP 自动重连注入器
    ├── settings.mjs                 # 配置与缓存路径管理
    └── ui_html.mjs                  # 侧边栏与本地控制面板前端
```

---

## License

[MIT](./LICENSE) © 2026 [airship](https://github.com/baixiaohuo413-eng)
