# 02 组合移植范围

- 状态：已采纳（第一阶段）
- 日期：2026-12-24

> 后续更新：下方「验证矩阵」中当时未实机验证的项目（字体预设、背景视频、头像/内联 GIF、多轨布局、
> Markdown 内联图片、`mov-alpha` / `webm-alpha` 透明导出）已在第二阶段用 `examples/parity/` 实测通过，
> 见 [`08-parallel-segments.md`](08-parallel-segments.md) 第 2、4 节。

## 背景

上游渲染能力全部在 `src/remotion/**` 与 `src/components/chat/SharedChatBubbles.tsx`，由 `src/fontPresets.ts`
和 `src/utils/avatarFallback.ts` 辅助。改造目标是 CLI 渲染后端，不应重写气泡/图层/音频可视化样式，否则会和
桌面端出片效果分叉。

## 决定

1. **原样复制上游渲染相关文件**（来自 `AlanWanco/PomChat` commit `6c0fe5e0bf851916520bb36eb3742564678f2af3`），
   保持原目录结构以保持相对 import 不变：
   - `src/remotion/`：`Root.tsx`、`PodchatComposition.tsx`、`AudioEnergyBars.tsx`、`AudioVizAsset.tsx`、
     `audioEnergy.ts`、`audioSpectrum.ts`、`audioVizAnalysis.ts`、`audioVizGrid.ts`、`audioVizLayout.ts`、
     `textAssetLayout.ts`、`types.ts`。
   - `src/components/chat/SharedChatBubbles.tsx`。
   - `src/fontPresets.ts`、`src/utils/avatarFallback.ts`。
2. **逐字节保持与上游一致**（已用 `diff -rq` 验证，仅行尾为上游原始 CRLF）。唯一移植改动在 Node 侧对应的
   `src/core/audio-viz.ts`：把上游 `electron/audioViz.ts` 的 `../src/remotion/...` import 改为 `../remotion/...`，
   其余 214 行一致（`diff --strip-trailing-cr` 无差异）。
3. **保留的能力**（未删减）：
   - 聊天气泡/说话人样式、左右/多轨布局、打断与气泡轮换、头像（图片/GIF/视频/占位符回退）、时间戳/名字显示；
   - 背景图片/视频/GIF、模糊与亮度、fit/position；
   - 背景与叠加图层：图片、文字、音频可视化（energy / spectrum、渐变/纯色、圆角/方角、增益/平滑/柱数）；
   - 注释气泡（top/bottom、对齐、位置）、markdown 气泡文本（粗体/颜色/字号/行内图片等上游解析器）、内联 GIF；
   - 字体预设（`@font-face` 注入 + CJK 回退）；透明导出（mov-alpha / webm-alpha）的组合侧逻辑。
4. **不移植**：编辑器 UI（`App.tsx`、`i18n.ts`、`theme.ts`、`assExport.ts`、`exportProgressStore.ts` 等）、
   Electron 主进程/预加载、biliup 投稿、波形预览组件等。Node 侧包只引用纯 TS 模块
   （`audioVizGrid.ts`、`audioVizAnalysis.ts`、`audioVizLayout.ts`），不把 React/JSX 拉进 `dist/cli.js`。
5. 组合入口 `Root.tsx` 保持 `id="PodchatRender"` 与 `calculateMetadata` 的时长/尺寸计算；CLI 侧
   `computeDurationInFrames` 复制同一取整规则用于 `still` 帧范围校验。

## 验证矩阵

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 气泡、左右布局、头像、时间戳、名字、markdown 粗体/换行 | 已本机实测 | `examples/demo` 1.5s / 4.8s 静帧与成片 |
| 注释气泡（top） | 已本机实测 | 4.8s 静帧可见 |
| 文字图层、音频可视化（spectrum + 渐变） | 已本机实测 | 4.8s 静帧可见，随音频变化 |
| 背景 PNG、静态帧复用 | 已本机实测 | `jpeg-ffconcat` 22/90 帧 + 复用 68 帧 |
| 字体预设、背景视频/GIF、动态头像 GIF、markdown 内联图片、多轨布局 | 代码路径保留，**未逐一实机验证** | 后续补测试样例 |
| mov-alpha / webm-alpha 透明导出 | 代码路径保留（worker 分支+ffmpegOverride），**未实机验证** | 需要后续产出 PROVES 并写决策 |

## 后果与维护

- 上游组合更新时，可以整目录替换 `src/remotion/**` 等文件；替换后跑 `typecheck`、`build`、`smoke` 和静帧目检，
  并更新 `NOTICE.md` 中的 commit。
- 组合依赖的浏览器能力（字体、GIF、WebGL 等）受 Chrome Headless Shell 限制；若新增依赖 DOM API 的上游特性，
  需确认 headless shell 可用。
- 若必须修改上游组合文件（例如修 bug），在 `NOTICE.md` 列出改动并在此文档补充记录。
