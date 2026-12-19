---
name: wpe-video-bg
description: 管理 Wallpaper Engine Sync（路线 B）：将 Wallpaper Engine 的动态壁纸（60fps 视频、网页、场景及依赖预设）实时同步导入 Antigravity 内部背景层，保持窗口 100% 实心、0 桌面图标，并保留 Wallpaper Engine 原生桌面音频作为唯一音源。
---

# Wallpaper Engine Sync（路线 B · 60fps 视频背景层）

## 功能概要

- **自动同步**：实时监听 Wallpaper Engine 的 `config.json`（含 `selectedwallpapers` 与递归 `dependency` 预设解析）。切换桌面壁纸后，Antigravity 内部背景层会在数毫秒至数秒内以淡入淡出方式同步切换。
- **全类型支持**：
  - `video`：通过本机 `127.0.0.1` HTTP `Range` (`206 Partial Content`) 零拷贝直推原画 60fps MP4/WebM；如遇 HEVC 等 Chromium 不支持的编码，后台自动调用 `ffmpeg` 转码并缓存为 H.264。
  - `web`：使用静音沙箱 `<iframe>` 渲染，并自动注入静音脚本拦截 `<audio>`/`<video>`/`AudioContext`。
  - `scene`：内置纯 JS `scene.pkg` (`PKGV`) 与 `.tex` (`TEXB0001..0004`) 解析器，拒绝拉伸低分辨率缩略图：内嵌 4K MP4 按字节切片零拷贝 HTTP `Range 206` 直接串流播放；内置 PNG / JPG / WebP 母片智能挑选并通过 `ffmpeg` 输出高清 JPEG；LZ4 + DXT1/DXT3/DXT5 压缩纹理纯 JS 解码输出。静态场景默认开启「轻呼吸动态 (Living Motion)」柔和漂移。
- **单源音频**：Antigravity 内部所有背景媒体强制静音（`muted=true`, `volume=0`），音效始终由 Wallpaper Engine 桌面端输出。
- **与 `agy-beautify` 和谐共存**：背景舞台 `#wpe-bg-stage` 插入在 `#agy-beautify-wallpaper-layer` 之后、`#root` 之前；若检测到 `agy-beautify` 已启用，保留其液态玻璃样式以直接折射动态壁纸。

## 快捷入口

- **侧边栏控制面板**：[Wallpaper Engine Sync](sidecar://wpe-video-bg/wpe_bg/)
- **插件管理页**：[Wallpaper Engine Sync](customization://wpe-video-bg)

## 常用调整

1. 在侧边栏控制面板可实时开关背景层、调整**遮罩浓度**（`0%–85%`）、**亮度**、**饱和度**、**模糊度**、**缩放方式**、**轻呼吸动态**与**网页壁纸内嵌**。
2. 如需让 Antigravity 聚焦/最大化时 Wallpaper Engine 桌面声音不暂停：
   - 打开 **Wallpaper Engine → 设置 → 性能 → 应用程序规则 → 添加**
   - 选择 `Antigravity.exe`
   - 将条件设为主动/最大化时 **「保持运行」** 并保存。
