# examples/parity

上游渲染能力回归样例（最小工程，960x540 @ 24fps，2.5s）。所有素材均为本仓库合成/生成，不含第三方图片或音频。
每个工程单独覆盖一项上游能力，由 `scripts/smoke-parity.mjs` 真实渲染并断言。

| 工程 | 覆盖能力 | 关键点 |
| --- | --- | --- |
| `font.pomchat` | 字体预设 | 顶层 `fontPresets` 注入 `@font-face`（JetBrains Mono，OFL 1.1）；A 气泡使用 `"PomChat_Font_JetBrainsMono", sans-serif`，B 气泡使用默认系统字体 |
| `background-video.pomchat` | 背景视频 | `background.image = assets/bg-video.mp4`（ffmpeg `testsrc2` 生成），带 `duration: 2.5` 走 `OffthreadVideo + Loop` |
| `gif.pomchat` | GIF 头像 + 气泡内联 GIF | `speakers.A.avatar = assets/anim.gif`（worker 转码为 mp4 缓存后播放）；B 气泡 Markdown `![anim](assets/anim.gif)` 走 `@remotion/gif` |
| `multitrack.pomchat` | 多轨布局 | `chatLayout.independentTracksEnabled=true`、`trackCount=2`，A/B 分别 `style.trackIndex=1/2` |
| `markdown-image.pomchat` | Markdown 本地图片 | 气泡文本 `![logo](assets/logo.png)`，相对路径按 `.pomchat` 所在目录解析；纯 JS 生成 `logo.png` |

`font.pomchat` 同时被 `scripts/smoke-parity.mjs` 复用做 `mov-alpha` / `webm-alpha` 透明导出检查（`-o *.mov` / `*.webm`）。

## 素材来源

- `assets/background.png`、`assets/avatar-a.png`、`assets/avatar-b.png`、`assets/audio.m4a`：复制自
  `examples/demo/assets/`（由 `scripts/make-example.mjs` 纯 JS/ffmpeg 合成）。
- `assets/logo.png`：纯 JS（zlib PNG）生成。
- `assets/bg-video.mp4`、`assets/anim.gif`：由 `generate.mjs` 调用 ffmpeg lavfi `testsrc2` 合成。
- `fonts/JetBrainsMono.ttf` + `fonts/OFL.txt`：JetBrains Mono（SIL Open Font License 1.1），下载自 Google Fonts
  官方仓库 `google/fonts` 的 `ofl/jetbrainsmono`；来源与 SHA-256 见 [`fonts/SOURCE.md`](fonts/SOURCE.md)。
  仓库不分发任何受限字体。

## 重新生成

```bash
node examples/parity/generate.mjs   # 需系统 ffmpeg（或 POMCHAT_FFMPEG）重新合成 bg-video.mp4 / anim.gif
```

生成产物已入库，正常渲染与 `node scripts/smoke-parity.mjs` 不需要重新生成，也不依赖系统 ffmpeg。
