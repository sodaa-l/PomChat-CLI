# 04 项目 JSON 形状与上游 `.pomchat` 兼容性

- 状态：已采纳（第一阶段）
- 日期：2026-12-24

> 后续更新：`exportParallelSegments` 已改为尊重工程 JSON（第一阶段强制 `false` 的规则已移除，见
> [`08-parallel-segments.md`](08-parallel-segments.md)）；Schema、静态校验与错误码规则见
> [`07-agent-cli-schema.md`](07-agent-cli-schema.md)。

## 背景

上游 `.pomchat` 就是 JSON：桌面端把 `getProjectConfig()` 的结果 `JSON.stringify(..., null, 2)` 写入文件
（见 `src/App.tsx` 保存逻辑）。工程内资源通常以相对工程目录的路径保存（如 `assets/audio.m4a`，
由 `toProjectRelativePath` 写入）。CLI 必须能直接读桌面端保存的工程，无需用户手工改路径。

## 决定：接受的工程形状

```jsonc
{
  "projectId": "pomchat-project",
  "projectTitle": "PomChat Project",
  "fps": 30,
  "dimensions": { "width": 1280, "height": 720 },
  "chatLayout": { /* 上游 DEFAULT_CHAT_LAYOUT + 覆盖项 */ },
  "background": {
    "image": "assets/background.png",      // 本地相对/绝对路径、file://、http(s)、data:
    "blur": 0, "brightness": 1, "fit": "cover", "position": "center",
    "slides": [ /* image | text | audio-viz 图层，字段同 src/remotion/types.ts */ ]
  },
  "audioPath": "assets/audio.m4a",         // 可空；本地不存在会直接报错
  "assPath": "", "subtitleFormat": "ass",  // 上游兼容字段，CLI 渲染不使用 assPath
  "exportRange": { "start": 0, "end": 8 },
  "exportRangeCustomized": false,
  "exportQuality": "balance",              // fast | balance | high
  "exportHardware": "auto",                // auto | gpu | cpu
  "exportFormat": "mp4",                   // mp4 | mov-alpha | webm-alpha
  "exportParallelSegments": false,
  "exportConcurrency": null,
  "content": [
    { "start": 0.5, "end": 2.3, "speaker": "A", "type": "text", "text": "**Markdown**", "visible": true, "clearBubblesBefore": false }
  ],
  "speakers": {
    "A": { "name": "…", "avatar": "assets/avatar-a.png", "side": "left", "type": "speaker", "showAvatar": true, "style": { /* SpeakerStyle */ } },
    "ANNOTATION": { "type": "annotation", "style": { /* annotation 相关字段 */ } }
  },
  "fontPresets": { /* 可选，见下 */ }
}
```

### 归一化规则（`src/core/project.ts`）

1. **默认值与清洗**：移植上游 `sanitizeProjectConfig` 中与渲染相关的部分：
   - `chatLayout` 合并 `DEFAULT_CHAT_LAYOUT`（与上游一致，含 `bubbleScale: 1.5`、`animationStyle: 'rise'`、
     `maxVisibleBubbles: 15` 等）；`paddingLeft/Right` 兼容旧字段 `paddingX`。
   - `speakers[*].style` 合并 `DEFAULT_BUBBLE_STYLE`；`showAvatar !== false`；有非注释说话人而缺 `ANNOTATION` 时
     补上游默认注释说话人。
   - `content` 每项规范为 `{start,end,speaker,type:'text',text,visible:item.visible!==false,clearBubblesBefore:item.clearBubblesBefore===true}`，
     并按 `start`、`end` 升序排序（对应上游 `getProjectConfig()` 的导出排序）。
   - `background.slides` 字段与取值范围按上游清洗（类型默认 `image`、`id` 缺省 `slide-N`、音频可视化参数夹取范围）。
   - 缺失字段给出对 CLI 友好的默认：`fps=60`、`dimensions=1920x1080`、`background={image:'',blur:0,brightness:1,fit:'cover',position:'center',slides:[]}`
     （**不**注入上游 UI 默认的 Unsplash 远程背景，避免无网环境失败）。
2. **资源路径解析**（等价上游 `resolveProjectResourcePath` + `getExportConfig`）：
   - `http(s)://`、`data:`、`blob:`、`www.`（补 `https://`）保持/转远程；
   - `file://` → 本地路径；
   - 绝对路径保持；相对路径相对 `.pomchat` 所在目录 `path.resolve`；
   - 应用于 `audioPath`、`background.image`、`background.slides[].image`、`speakers[].avatar`、
     `fontPresets[].filePath`，以及 `content[].text` 中的 markdown 图片链接（移植上游
     `extractMarkdownImageLinks`/`replaceMarkdownImageLinkSrcs` 的括号/尖括号/反斜杠解析）。
3. **字体预设双来源**：`{ ...project.ui?.fontPresets, ...project.fontPresets }`（顶层优先）。原因：上游当前
   `getProjectConfig()` 会过滤 `ui` 节点，所以桌面端保存的 `.pomchat` 通常**不包含**字体预设；而
   `getExportConfig()` 传给渲染器的形状是顶层 `fontPresets`。两种形状都接受，尽量兼容旧工程与手工导出配置。
4. **导出覆盖规则**：
   - `exportRange` 必填且 `end > start`，否则 `PROJECT_INVALID_RANGE`（提示在工程里设置或传 `--range`）。
     上游桌面端会在内容/音频变化时自动维护 `exportRange`，保存的工程通常有效。
   - `--range start-end` 直接替换 `exportRange` 并置 `exportRangeCustomized=true`（与上游「手动选择导出范围」语义一致），
     从而触发「裁剪音频用 `pcm-16` 而非流复制/AAC」规则（`webm-alpha` 除外）。
   - `exportParallelSegments` 第一阶段强制 `false`（见决策 03）。
   - 质量映射同上游 `App.tsx`：`fast → crf 28 / preset fast`、`balance → 20 / veryfast`、`high → 14 / ultrafast`；
     `--quality` 覆盖工程值，`--hardware` 覆盖 `exportHardware`，`--concurrency` 写入 `renderConcurrency`。
5. **缺失资源**：本地 `audioPath` 不存在直接抛 `PROJECT_MISSING_AUDIO`；背景/图层图片、头像、字体文件缺失只记
   `warnings`（仍尝试渲染，由组合侧回退或报错）。远程头像由父进程下载缓存，失败回退 `AVATAR_PLACEHOLDER`。
6. **不修改工程文件**：CLI 只读 `.pomchat`；保留未知顶层字段（如 `filenameTemplate`、`customFilename` 等）但不参与渲染。

## 与上游的已知差异 / 限制

- **只读**：不实现桌面端的资源导入、资源迁移提示、`inspectProjectResources` 与相对路径回写。
- **隔离本地存储**：桌面端新工程的字体预设/UI 偏好部分保存在 localStorage/全局配置而非工程文件，CLI 读不到；
  需要字体的工程应把 `fontPresets` 写进 `.pomchat`（顶层或 `ui.fontPresets`）。
- **ASS 导入**：`.pomchat` 的 `content` 才是渲染数据源；`assPath` 不解析（与桌面端导出行为一致，桌面端导入 ASS
  时已写入 `content`）。
- **播放/预览专属字段**（`ui`、`exportLogEnabled`、`filenameTemplate` 等）不产生渲染效果；`exportLogEnabled`
  不写导出日志文件。
- **blob: 资源**只在浏览器会话内有效，工程里出现会被原样传递，渲染时通常无法加载；不在 CLI 支持范围。
- **非上游来源的工程**：只要满足上述 JSON 形状（或接近 `PodchatExportInput`），CLI 也能渲染；字段缺省按归一化规则补齐。

## 验证

- `examples/demo/demo.pomchat` 采用上游保存形状（相对路径 `assets/*`、完整 speaker/style/slide 字段），
  `still`/`render` 均直接通过。
- 合成样例刻意覆盖了：3 个说话人（含 `ANNOTATION`）、带时间轴 `content`、Markdown 粗体、头像、背景 PNG、
  文字图层 + `audio-viz` 图层、`audioPath` 指向 m4a。
- 静态帧变体测试（去掉 `background.slides`）验证了 `slides=[]` 的兼容路径。
