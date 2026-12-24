# 06 CLI 契约、第一阶段范围与限制

- 状态：已采纳（第一阶段）
- 日期：2026-12-24

> 后续更新（保留下方第一阶段历史正文）：并行分段、透明导出、取消（SIGINT/SIGTERM → 退出码 130）、
> `still --frame` 与 agent 命令面（`init` / `validate` / `info` / `schema`）均已实现，见
> [`07-agent-cli-schema.md`](07-agent-cli-schema.md) 与 [`08-parallel-segments.md`](08-parallel-segments.md)。
> 仍不包含：导出日志文件、`still --transparent`、桌面端资源导入/迁移，以及 macOS/Linux 实机验证。

## 背景

第一阶段目标是「垂直切片，必须在本机真实跑通」：最小 CLI 能渲染真实 MP4/PNG，`doctor` 能诊断环境，`--json`
可供 agent/脚本消费。后续 lead 会再派 CLI/Schema、文档、QA 以及上游功能补齐（图层、音频可视化、字体、透明导出、
并行分段等）。

## 决定：CLI 契约

### 命令

```text
pomchat doctor [--json] [--ensure-browser]
pomchat render <project.pomchat> -o <out.mp4|.mov|.webm> [--json] [--range s-e] [--quality fast|balance|high]
              [--hardware auto|gpu|cpu] [--concurrency n]
pomchat still  <project.pomchat> -o <out.png> [--time <sec>] [--json] [--range s-e]
pomchat --version | -V
pomchat --help | -h
```

- `render`：按工程 `exportRange`（或 `--range`）导出视频；输出扩展名缺省按 `exportFormat` 推断；父目录自动创建。
- `still`：`--time` 为导出区间内秒数（默认 0），映射到 `frame = clamp(round(time × fps), 0, durationInFrames-1)`；
  输出始终为不透明 PNG（忽略工程的 alpha 导出格式）；超出时长报 `CLI_TIME_OUT_OF_RANGE`。
- `doctor`：报告版本、平台、包根、缓存目录、Remotion/React 版本、ffmpeg/ffprobe 路径/来源/版本、浏览器状态与
  warnings；`--ensure-browser` 触发托管 Chrome Headless Shell 下载。缺少浏览器只记 warning（首次渲染会自动下载），
  ffmpeg/ffprobe 缺失或显式 `--ensure-browser` 失败则 `ok:false`、退出码 1。
- `--version` 输出裸版本号（`--json` 时输出 `{ok:true,version}`）。

### 退出码与输出

| 情况 | 退出码 | stdout | stderr |
| --- | --- | --- | --- |
| 成功 | 0 | `--json`：单个 JSON 对象；否则人类可读摘要 | 非 JSON 模式下进度/warning |
| 用法错误（缺参数、未知命令/选项、非法取值） | 2 | `--json`：`{ok:false,command,error:{code:"CLI_USAGE",message}}` | 非 JSON：`pomchat: ...` + 用法提示 |
| 运行/工程/环境错误 | 1 | `--json`：`{ok:false,command,error:{code,message}}` | 非 JSON：`pomchat: ...` |

- `--json` 模式 stdout 永远只有一个 JSON 文档（不混入进度）；进度/警告通过 stderr 或 JSON 的 `warnings` 字段给出。
- 成功 JSON 形状：
  - `render`：`{command:"render", ok:true, project, success:true, outputPath, elapsedMs, realTimeFactor, message, renderDiagnostics, warnings}`
  - `still`：`{command:"still", ok:true, project, success:true, outputPath, width, height, fps, frame, durationInFrames, requestedTimeSeconds, compositionTimeSeconds, elapsedMs, browserGl, message, warnings}`
  - `doctor`：`{command:"doctor", ok, pomchatCli, node, platform, arch, packageRoot, cacheDir, remotion, react, binaries:{ffmpeg,ffprobe}, browser, warnings}`
- 错误码见 `docs/DEVELOPMENT.md` 第 5 节；`ProjectError.code` / `CliUsageError` 透传到 JSON。

### 环境变量

- `POMCHAT_CACHE_DIR`：缓存根覆盖（测试/CI 建议使用隔离目录）。
- `POMCHAT_BROWSER_EXECUTABLE`：指定浏览器可执行文件。
- `POMCHAT_FFMPEG` / `POMCHAT_FFPROBE`：指定 ffmpeg/ffprobe。

## 第一阶段范围

已交付并本机实测：

- 上游 `.pomchat` 直接加载（相对资源路径解析、默认值、字体预设双来源、markdown 图片解析）；
- 单 worker 无头导出：Remotion bundle 缓存、Chrome Headless Shell 自动下载/复用、NVENC 硬件编码与软件回退、
  `jpeg`/`jpeg-ffconcat` 采集、本地音频 ffmpeg post-mux（copy / PCM）、裁剪范围 PCM、静态帧复用；
- 音频可视化预计算网格（`audio-viz` 图层）；
- `still` PNG 静帧；
- `doctor` 与 `--ensure-browser`；
- 合成样例 `examples/demo`（背景 PNG、两个 PNG 头像、8s 合成 AAC 音频、3 个说话人含注释、6 条字幕含 Markdown、
  文字图层与音频可视化图层）。

## 未实现 / 未验证的限制

1. **并行分段**（双 worker）未移植；工程里的 `exportParallelSegments` 在第一阶段被忽略（强制单 worker）。
2. **取消导出**：CLI 未接 SIGINT/`cancel` 消息转发；worker 侧已保留 cancel 处理。
3. **导出日志文件**：`exportLogEnabled` 不写 `~/.config` 日志，诊断只在返回值中。
4. **透明导出**（`mov-alpha` / `webm-alpha`）代码路径保留但**未实机验证**；`still` 不支持透明 PNG。
5. **字体预设、背景视频/GIF、头像 GIF/视频、markdown 内联图片、多轨布局**：组合与管线代码保留，但样例未覆盖、
   未逐一实机验证。
6. **平台**：仅 Windows x64 实测；macOS compositor 修补与 Linux 按上游代码移植未验证。
7. **远程资源**：头像 URL 会下载缓存；字体/背景/内联图片 URL 直接交给浏览器拉取；离线/受限网络未测试。
8. **`still` 帧取整**：使用四舍五入（`round(time × fps)`），与 `--time` 秒数语义匹配；若后续要精确帧号可加 `--frame`。

## 后续建议（优先级）

1. 补齐并行分段（决策 03 列出的恢复点）并用较长样例对比单双 worker 的帧数/时长/音画一致性。
2. 透明导出实测（mov-alpha / webm-alpha）并校验 alpha 标签；给 `still` 增加 `--transparent`。
3. 增加上游能力验证样例：字体预设（自带开放许可字体文件）、背景视频、GIF 头像/内联 GIF、多轨布局、markdown 图片；
   在 `scripts/smoke.mjs` 中逐步纳入断言。
4. `still --frame` 与 `render --fps/--size` 等覆盖项由 CLI/Schema 同事统一规范；`--json` 可考虑增加
   `--progress=jsonl` 或事件流（当前契约是单 JSON）。
5. 跨平台 CI（Windows/Linux/macOS）跑 `doctor`、`smoke`；Linux 需要准备无沙箱/字体/CJK 字体，macOS 需验证 compositor 修补。
6. 信号处理：CLI 收到 SIGINT 时向 worker 发 `cancel` 并清理临时产物。
