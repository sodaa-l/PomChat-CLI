# pomchat-cli

PomChat 渲染核的无头 CLI：读取上游 PomChat 的 `.pomchat` 工程（JSON），用普通 Node + Remotion 输出
MP4 / MOV（ProRes 4444 alpha）/ WebM（VP8 alpha）或 PNG 静帧。**不依赖 Electron**。基于
[AlanWanco/PomChat](https://github.com/AlanWanco/PomChat)（MIT），来源与移植说明见
[`NOTICE.md`](./NOTICE.md)，许可见 [`LICENSE`](./LICENSE)。

- 开发/架构/约定/已知坑/决策索引：[`docs/DEVELOPMENT.md`](./docs/DEVELOPMENT.md)
- 面向 AI agent 的浓缩指南：[`docs/AGENT_GUIDE.md`](./docs/AGENT_GUIDE.md)
- 样式字段/默认值/范围/配方参考（自动生成）：[`docs/STYLE_REFERENCE.md`](./docs/STYLE_REFERENCE.md)
- CLI / Schema / 错误码完整契约：[`docs/decisions/07-agent-cli-schema.md`](./docs/decisions/07-agent-cli-schema.md)
- 样式命令与目录契约：[`docs/decisions/10-style-control.md`](./docs/decisions/10-style-control.md)

## 环境与安装

- Node ≥ 24，npm（本机验证：Node v24.22.1 / npm 11.19.1，Windows x64）
- 依赖固定 Remotion `4.0.550` / React `19.2.4`；Chrome Headless Shell 与 FFmpeg/FFprobe 由 Remotion 提供
  （不需要另装）。

```bash
npm install
npm run build
# 可选：注册全局 pomchat 命令
npm link
```

> CLI 运行 `dist/` 而不是 TS；**修改源码后必须 `npm run build`**。以下示例统一用 `node bin/pomchat.mjs`，
> `npm link` 后可直接替换为 `pomchat`。

## 命令总表

| 命令 | 作用 | 是否启动浏览器/渲染 | 主要选项 |
| --- | --- | --- | --- |
| `init [<dir-or-file>]` | 生成最小完整可校验工程 | 否 | `--name` `--audio` `--force` `--json` |
| `import-subs <project> <subtitle>` | 解析 ASS/SRT/LRC 写入工程 `content[]` 并合并 `speakers`；`--ass-styles` 把 ASS 样式映射进 `speaker.style` | 否 | `--replace` `--ass-styles` `--speaker` `--offset` `--tail` `--json` |
| `from-subs <subtitle>` | 从字幕一条命令生成完整可渲染工程（可选复制音频；`--ass-styles` 映射 ASS 样式） | 否（`--audio` 用 ffprobe 探测时长） | `-o` `--audio` `--title` `--ass-styles` `--speaker` `--offset` `--tail` `--force`/`--replace` `--json` |
| `export-ass <project> -o <out.ass>` | 由 `speakers.*.style` + `content[]` 导出上游格式 ASS（Script Info / V4+ Styles / Events） | 否 | `-o` `--range` `--json` |
| `snapshot <project> -o <out.png>` | 渲染选中字幕气泡的竖排长图 PNG（背景 project/transparent/solid/custom-image，两遍 renderStill） | 是（首次自动下载浏览器/构建 snapshot bundle） | `--range` `--limit` `--exclude-annotations` `--background-mode` `--scale` 等（见下） `--json` |
| `validate <project>` | 纯静态校验，一次收集全部 errors/warnings | 否 | `--json` |
| `info <project>` | 工程摘要（时长/帧数/字幕/说话人/图层/导出字段） | 否 | `--json` |
| `schema` | 输出自包含 JSON Schema（draft 2020-12） | 否 | `--out <file>` `--json` |
| `style list [<project>]` | 样式目录（141 字段 + 7 Markdown 语法，含 snapshot 域 `ui.bubbleSnapshot*`）；传工程展开 explicit/value/default/effective/source | 否 | `--domain` `--speaker` `--slide` `--json` |
| `style get <project> <path>` | 查询单个样式字段（默认/显式/生效值） | 否 | `--effective` `--json` |
| `style set <project> <path> <value>` | 安全逐项设置（写前校验、原子替换、保留格式/未知字段） | 否 | `--dry-run` `--json` |
| `style set-batch <project>` | 原子批量设置多字段（路径映射或嵌套 patch） | 否 | `--json-patch` `--dry-run` `--json` |
| `style reset <project> <path>` | 删除显式值回落默认 | 否 | `--json` |
| `style preset list|show <name>|apply` | `list` 列内置（传工程追加 `ui.presets`/`ui.annotationPresets` 项目预设），`show` 仅查看内置，`apply` 应用内置或项目预设（写展开后的具体样式值） | 否 | `--speaker` `--annotation` `--no-lock` `--with-layout` `--json` |
| `style preset save|export|import` | 预设保存到 `ui.presets` / 与桌面 `{speakers,annotations}` 格式互转 | 否 | `-o <file>` `--speaker` `--annotation` `--json` |
| `doctor` | 环境体检（版本、ffmpeg/ffprobe、浏览器） | 仅 `--ensure-browser` 可能下载浏览器 | `--ensure-browser` `--json` |
| `render <project> -o <out>` | 渲染视频（MP4 / MOV alpha / WebM alpha） | 是（首次自动下载浏览器） | `--range` `--quality` `--hardware` `--concurrency` `--json` |
| `still <project> -o <out>` | 渲染单帧 PNG（始终不透明） | 是 | `--time` 或 `--frame`、`--range`、`--json` |
| `help` / `-h` / `--help` | 打印帮助；配合 `--json` 输出单个 JSON help 信封 | 否 | `--json` |
| `version` / `-V` / `--version` | 打印版本号（仅顶层位置生效） | 否 | `--json` |

选项一览：

| 选项 | 适用命令 | 说明 |
| --- | --- | --- |
| `-o, --output <file>` | `render` `still` `from-subs` `export-ass` `snapshot` | 输出文件（父目录自动创建；`render`/`still`/`export-ass`/`snapshot` 同目录 `.part` 原子替换）；`from-subs` 的目标目录或工程文件路径；`snapshot` 必须 `.png`（否则 `SNAPSHOT_INVALID_OUTPUT`） |
| `--time <seconds>` | `still` | 导出区间内的秒数（默认 0）；`frame = clamp(round(time×fps), 0, 末帧)` |
| `--frame <n>` | `still` | 精确 composition 帧号（整数 ≥ 0），与 `--time` 互斥；越界报 `CLI_TIME_OUT_OF_RANGE` |
| `--range <start-end>` | `render` `still` `export-ass` `snapshot` | `render`/`still`：覆盖工程 `exportRange`（秒，如 `1-3.5`，`still` 的 `--time` 相对区间起点）；`export-ass`：只导出与区间重叠的字幕，裁剪并平移到 0；`snapshot`：只选与区间重叠的可见字幕（不重定位时间） |
| `--limit <n>` | `snapshot` | 最多选入的字幕条数（1–100，默认 100）；超上限或选中数超过 limit 报 `SNAPSHOT_TOO_MANY_SUBTITLES` / `SNAPSHOT_INVALID_LIMIT` |
| `--exclude-annotations` | `snapshot` | 跳过 `type:"annotation"` 说话人（默认包含注释字幕，与视频一致） |
| `--background-mode <mode>` | `snapshot` | `project`（默认）`transparent`（透明 PNG）`solid` `custom-image` |
| `--background-color <css>` | `snapshot` | `solid` 模式背景色（默认 `#0F172A`） |
| `--custom-background <path\|url>` | `snapshot` | `custom-image` 模式背景图（相对工程目录；缺失 warning 回退底色） |
| `--background-sizing <mode>` | `snapshot` | `fit-width`（默认，宽度铺满纵向重复）或 `tile`（原尺寸平铺） |
| `--tile-align <align>` | `snapshot` | `tile` 模式水平对齐 `left\|center\|right`（默认 `center`） |
| `--background-blur <0-50>` | `snapshot` | 背景图模糊 px（默认 8，仅图片背景生效） |
| `--background-brightness <0.1-2>` | `snapshot` | 背景图亮度（默认 1，仅图片背景生效） |
| `--side-padding <0-160>` | `snapshot` | 左右留白 px（默认 40） |
| `--bubble-width <30-95>` | `snapshot` | 气泡最大宽度百分比（默认 70） |
| `--scale <0.5-3>` | `snapshot` | 导出缩放倍率（默认 1；输出宽高 = `round(布局尺寸 × scale)`） |
| `--quality fast\|balance\|high` | `render` | 覆盖 `exportQuality`（crf 28/20/14，preset fast/veryfast/ultrafast） |
| `--hardware auto\|gpu\|cpu` | `render` | 覆盖 `exportHardware`；失败按上游策略回退 |
| `--concurrency <n>` | `render` | 正整数，覆盖并发帧渲染数（并行分段时被夹取到每段上限） |
| `--name <title>` | `init`（`from-subs` 为 `--title` 别名） | 设置 `projectTitle`；缺省取目标目录/文件名；`init` 空白报 `CLI_INVALID_OPTION`（退出 1），`from-subs` 空白报 `CLI_USAGE`（退出 2） |
| `--title <title>` | `from-subs` | 设置 `projectTitle`；缺省取目标目录/文件名 |
| `--audio <path>` | `init` `from-subs` | 校验源文件存在并复制到 `<project>/assets/<basename>`，写入相对 `audioPath`；`from-subs` 另用 ffprobe 探测时长扩展 `exportRange` |
| `--force` | `init` `from-subs` | 允许覆盖已有工程文件/同名音频资产（默认报 `CLI_TARGET_EXISTS`，退出 1） |
| `--replace` | `import-subs` `from-subs` | `import-subs`：允许覆盖已有非空 `content[]`（默认 `CLI_CONTENT_EXISTS`，退出 1）；`from-subs`：`--force` 的别名 |
| `--ass-styles` | `import-subs` `from-subs` | 仅 `.ass`（SRT/LRC 报 `CLI_USAGE` 退出 2）：解析 `[V4+ Styles]`/`[V4 Styles]` 并按上游映射写入 `speaker.style`；映射字段覆盖、其余保留；样式名/标签含 `注释` 判为 annotation |
| `--speaker <name>` | `import-subs` `from-subs` | SRT/LRC 单说话人名字（默认 `Speaker A`→id `A`）；ASS 强制所有行使用该说话人 |
| `--offset <sec>` | `import-subs` `from-subs` | 整体平移字幕时间（可负；平移后 start<0 夹到 0 并 warning，end<=0 丢弃） |
| `--tail <sec>` | `import-subs` `from-subs` | LRC 最后一条持续秒数（默认 3，必须 > 0；ASS/SRT 忽略） |
| `--out <file>` | `schema` | 写 Schema 文件（自动建父目录）；失败报 `CLI_OUTPUT_WRITE_FAILED`（退出 1） |
| `--domain <name>` | `style list` | `speaker\|style\|layout\|background\|slide\|font\|snapshot\|markdown\|all`（默认 `all`；`snapshot` 为 10 个 `ui.bubbleSnapshot*` 长图字段） |
| `--slide <index>` | `style list` | 过滤 `background.slides[index]`（0 起；需传工程） |
| `--effective` | `style get` | `value` 返回生效值（默认合并后），另附 `explicitValue` |
| `--dry-run` | `style set` `style set-batch` | 校验并返回 `changed/dryRun/valid/...`，不写文件 |
| `--json-patch <json>` | `style set-batch` | 路径映射 `{"path":value}` 或嵌套片段 `{"chatLayout":{...}}`；全成或全不成 |
| `--annotation` | `style preset apply/save` | 目标为 `speakers.ANNOTATION`（apply 不存在时创建） |
| `--no-lock` | `style preset apply` | 不写 `lockPreset:true`（默认写 true） |
| `--with-layout` | `style preset apply` | 同时应用预设建议的 `chatLayout` 键值（默认不动布局） |
| `--ensure-browser` | `doctor` | 缺失时下载 Remotion 托管 Chrome Headless Shell |
| `--json` | 全部 | stdout 只输出单个 JSON 对象；可放在子命令前、后或中间 |

## 给 AI agent 的 quickstart

推荐闭环：**`schema` → 写/改 `.pomchat`（或 `style list/get` → `style set` / `style preset apply`）→
`validate --json` 修到 `valid:true` → `info --json` → `still --frame` 抽帧 → `render --json`**。更细的字段与排错说明见
[`docs/AGENT_GUIDE.md`](./docs/AGENT_GUIDE.md)，样式字段全集/默认/配方见 [`docs/STYLE_REFERENCE.md`](./docs/STYLE_REFERENCE.md)。

```bash
# 1) 输出格式说明（stdout 是纯 JSON Schema，可直接重定向）
node bin/pomchat.mjs schema > pomchat.schema.json

# 2) 从模板起步（可选带音频；不传 --audio 则生成静音模板并提示如何补音频）
node bin/pomchat.mjs init my-video --name "My Video" --audio examples/demo/assets/demo-audio.m4a --json

# 3) 编辑 my-video/project.pomchat（speakers / content / background / exportRange / audioPath）
#    或直接按 pomchat.schema.json 生成工程 JSON；样式建议用 style 命令安全调整：
node bin/pomchat.mjs style list my-video/project.pomchat --domain style --json
node bin/pomchat.mjs style preset apply my-video/project.pomchat dark-glass --speaker A --with-layout --json
node bin/pomchat.mjs style set my-video/project.pomchat speakers.B.style.bgColor "#f8fafc" --json

# 4) 静态校验（不启动浏览器）；按 errors[].path / message 修到 valid=true
node bin/pomchat.mjs validate my-video/project.pomchat --json

# 5) 确认摘要（时长、帧数、说话人、图层、缺失资源、导出字段）
node bin/pomchat.mjs info my-video/project.pomchat --json

# 6) 抽帧检查画面（精确帧号，无需整片渲染）
node bin/pomchat.mjs still my-video/project.pomchat -o .tmp/check.png --frame 30 --json

# 7) 出片（--range 可只渲染片段做快速验证）
node bin/pomchat.mjs render my-video/project.pomchat -o out.mp4 --json
```

### 从字幕（ASS/SRT/LRC）直接出片

不用手写 `.pomchat`：`from-subs` 一条命令把字幕变成完整工程（30fps / 1280x720、模板默认导出字段，
`exportRange = [0, ceilMs(max(字幕结束+0.2s, 音频时长))]`），再走同一条 `validate → info → still → render`：

```bash
# 1) 只有字幕文件 → 生成 <dir>/project.pomchat（目录模式；也可 -o out.pomchat 指定文件）
node bin/pomchat.mjs from-subs subtitles.srt -o my-video --title "My Video" --json

# 2) 有字幕 + 音频 → 复制音频到 my-video/assets/，探测时长并扩展 exportRange
node bin/pomchat.mjs from-subs subtitles.ass -o my-video --audio voice.m4a --title "My Video" --force --json

# 3) 已有工程只换字幕：把字幕解析进 content[] 并合并 speakers（已有非空 content 需 --replace）
node bin/pomchat.mjs import-subs my-video/project.pomchat subtitles.srt --replace --json
node bin/pomchat.mjs import-subs my-video/project.pomchat captions.lrc --speaker Narrator --tail 2.5 --json

# 3b) 带 ASS 样式的字幕：--ass-styles 把 [V4+ Styles] 映射进 speaker.style（仅 .ass）
node bin/pomchat.mjs from-subs styled.ass --ass-styles -o styled-video --title "Styled" --json
node bin/pomchat.mjs style list styled-video/project.pomchat --domain style --json
node bin/pomchat.mjs still styled-video/project.pomchat -o .tmp/styled-frame.png --frame 45 --json

# 3c) 反向导出 ASS（上游格式；-o 必填；--range 只导出区间内字幕并平移到 0）
node bin/pomchat.mjs export-ass my-video/project.pomchat -o out.ass --json
node bin/pomchat.mjs export-ass my-video/project.pomchat -o clip.ass --range 1-2.5 --json

# 4) 之后照常校验/抽帧/出片
node bin/pomchat.mjs validate my-video/project.pomchat --json
node bin/pomchat.mjs info my-video/project.pomchat --json
node bin/pomchat.mjs still my-video/project.pomchat -o .tmp/check.png --frame 30 --json
node bin/pomchat.mjs render my-video/project.pomchat -o out.mp4 --json
```

- 支持 `.ass`（`[Events]` 的 `Format`/`Dialogue`；忽略 `Comment:`；去掉 `{\...}` 标签；`\N/\n`→换行、`\h`→空格；
  说话人优先 Name，空/`Default`/纯数字回退 Style）、`.srt`（多行、`,`/`.` 毫秒、剥离 `<i>/<b>/<font>` 标签）、
  `.lrc`（`[mm:ss.xx]`/`.xxx` 多标签展开、忽略元数据、同起点多行合并、最后一条用 `--tail`）。
- 说话人自动合并：已有 speaker 按 id/name 复用；新说话人 id 取 ASCII 标签或 `Speaker A`→`A`、否则 `S1/S2…`，
  不写 style 由组合默认样式兜底，`side` 按新增顺序 left/right 交替。
- **`--ass-styles`**（仅 `.ass`）：解析 `[V4+ Styles]`/`[V4 Styles]` 并按上游 `AssImportModal` 规则映射：
  `OutlineColour.hex`→`bgColor`（缺省 `#2563eb`/注释 `#111827`）、`PrimaryColour.hex`→`textColor`/`nameColor`、
  `OutlineColour.hex`→`avatarBorderColor`/`nameStrokeColor`、`Outline`→`nameStrokeWidth`/`borderWidth`
  （四舍五入，>0）、`BackColour.hex`/透明度→`borderColor`/`borderOpacity`、`OutlineColour` 透明度（ASS alpha
  反转，缺省 0.9）→`opacity`、`Fontname`→`fontFamily`；样式名或说话人标签含 `注释` 判为 annotation
  （新建 id `ANNOTATION`）。已有 speaker 的 style 浅合并（映射字段覆盖、其余保留）；新 speaker 只写映射字段；
  多学样取最频繁（warning `SUBS_MULTIPLE_ASS_STYLES`），引用未知样式回退默认并 warning `SUBS_UNKNOWN_ASS_STYLE`，
  无样式表报 `SUBS_NO_STYLES`（退出 1）。`Fontsize/Bold/Shadow/Alignment/Margins` 会被解析但不映射（上游行为）。
  JSON 追加 `stylesMapped`、`assStylesParsed`、`styleMappings`（仅带该选项时）。
- 扩展名不支持/缺参数/非法 `--speaker`/`--offset`/`--tail`/空 `--title`/空 `-o` 报 `CLI_USAGE`（退出 2）；
  字幕缺失 `SUBS_NOT_FOUND`、空字幕 `SUBS_EMPTY`、格式错 `SUBS_INVALID_FORMAT`、已有 content 未 `--replace`
  `CLI_CONTENT_EXISTS`、目标已存在未 `--force` `CLI_TARGET_EXISTS`（均退出 1）。完整规则见
  [`docs/decisions/09-subtitle-import.md`](./docs/decisions/09-subtitle-import.md)。

### 气泡长图（snapshot，PNG 长图，不是视频抽帧）

`still` 是视频某一帧的截图；`snapshot` 把选中的字幕气泡按时间顺序竖排成一张长图（可含背景、头像、注释、
Markdown/内联图片），并用两遍渲染（先测高、再按 `--scale` 画布出图）。样式来自工程 `ui.bubbleSnapshot*`
（可用 `style get/set` 持久化，也可用命令行选项临时覆盖，覆盖不写回工程）：

```bash
# 默认 project 背景（工程背景图/底色，视频背景忽略），全部可见字幕（最多 100 条），约 1280x568
node bin/pomchat.mjs snapshot examples/demo/demo.pomchat -o .tmp/snap.png --json

# 透明 PNG（RGBA，角像素 alpha=0）+ 导出缩放
node bin/pomchat.mjs snapshot examples/demo/demo.pomchat -o .tmp/snap-transparent.png --background-mode transparent --scale 1.5 --json

# 只取 0-2s、最多 20 条、跳过注释、纯色背景（命令行覆盖，不写工程）
node bin/pomchat.mjs snapshot my-video/project.pomchat -o .tmp/snap-solid.png \
  --range 0-2 --limit 20 --exclude-annotations \
  --background-mode solid --background-color "#112233" --json

# 持久化长图样式（10 个字段都可被 style list/get/set/set-batch/reset 读写）
node bin/pomchat.mjs style list my-video/project.pomchat --domain snapshot --json
node bin/pomchat.mjs style set my-video/project.pomchat ui.bubbleSnapshotBackgroundMode transparent --json
node bin/pomchat.mjs style set my-video/project.pomchat ui.bubbleSnapshotExportScale 2 --json
```

- 背景模式：`project`（工程背景图/默认深色底 `#0f172a`，`ui.isDarkMode:false` 时浅色 `#f8fafc`）、`transparent`
  （透明 PNG）、`solid`（`--background-color`）、`custom-image`（`--custom-background` 或
  `ui.bubbleSnapshotCustomBackgroundImage`，`fit-width`/`tile` + `tile-align` + blur/brightness）。
- 字幕选择：`content` 中 `visible !== false` 且 speaker 存在；`--range` 按区间重叠筛选；默认包含注释，
  `--exclude-annotations` 只留普通气泡；`--limit` 为上限（最多 100 条）。
- 限额：输出任一边 ≤ 16384px、总像素 ≤ 64,000,000（约 256MB RGBA），超限报 `SNAPSHOT_TOO_LARGE`；无字幕可选报
  `SNAPSHOT_EMPTY`。错误码：`SNAPSHOT_INVALID_OUTPUT` / `SNAPSHOT_EMPTY` / `SNAPSHOT_INVALID_RANGE` /
  `SNAPSHOT_INVALID_LIMIT` / `SNAPSHOT_TOO_MANY_SUBTITLES` / `SNAPSHOT_INVALID_STYLE` / `SNAPSHOT_TOO_LARGE` /
  `SNAPSHOT_HEIGHT_MEASURE_FAILED` / `SNAPSHOT_RENDER_FAILED`（退出 1）；用法错误 `CLI_USAGE`（退出 2）；
  `--json` 失败信封 `{ok:false,command:"snapshot",error:{code,message,path?,value?,selectedCount?,limit?,maxLimit?}}`。
- 与视频渲染差异：只导出 PNG（不支持视频/HTML），GIF/视频头像在静态长图中只取单帧，视频头像定位最多约
  1/30s 偏差；头像加载失败回退占位 SVG、内联图片失败替换透明像素；不需要音频（缺失音频不阻塞 snapshot）。
- 详细规则与限制见 [`docs/decisions/12-bubble-snapshot.md`](./docs/decisions/12-bubble-snapshot.md)。

### 最短可跑示例

不依赖 `init` 模板，30 行以内的最小合法工程（10fps / 320x180 / 2s / 1 个说话人 / 1 条字幕，无音频）：

```bash
cat > minimal.pomchat <<'EOF'
{
  "projectTitle": "Minimal",
  "fps": 10,
  "dimensions": { "width": 320, "height": 180 },
  "exportRange": { "start": 0, "end": 2 },
  "speakers": {
    "A": { "name": "Speaker A", "side": "left" }
  },
  "content": [
    { "start": 0.2, "end": 1.8, "speaker": "A", "text": "Hello from **pomchat-cli**" }
  ]
}
EOF

node bin/pomchat.mjs validate minimal.pomchat --json          # valid:true，退出 0
node bin/pomchat.mjs info minimal.pomchat --json              # 320x180 / 10fps / 20 帧 / 2s
node bin/pomchat.mjs still minimal.pomchat -o minimal.png --frame 10 --json
node bin/pomchat.mjs render minimal.pomchat -o minimal.mp4 --quality fast --hardware cpu --concurrency 2 --json
```

省略的可选字段按 `loadProject` 默认值处理（`background`、`audioPath`、`exportFormat: mp4`、气泡样式等）；
`fps`、`dimensions`、`exportRange`、`speakers`、`content` 在 `validate` 中是必填项。

### 给 AI agent 的约定摘要

- **`--json` 单 JSON 信封**：stdout 只有一个 JSON 文档，进度/警告走 stderr 或 JSON 的 `warnings` 字段。
  成功为 `{ok:true, command, ...}`；失败为 `{ok:false, command, error:{code, message}}`，`command` 是真实
  子命令（无法确定时为 `null`）。例外：`validate` 失败仍输出完整校验报告
  `{ok:false, command:"validate", valid:false, errors:[...]}`；`--help --json`、`help --json`、裸 `--json`
  输出 `{ok:true, command:"help", help:"..."}`。
- **退出码**：

  | 退出码 | 含义 |
  | --- | --- |
  | 0 | 成功；`validate` 无 error（可带 warning）；`info` 只要文件可解析为 JSON 对象即 0（`valid:false` 在 JSON 中） |
  | 1 | 运行/校验/工程错误：文件不可读、JSON 非法、`validate` 有 error、缺失资源、渲染失败、`CLI_TIME_OUT_OF_RANGE`、`CLI_TARGET_EXISTS`、`CLI_OUTPUT_WRITE_FAILED`、`CLI_INVALID_OPTION` |
  | 2 | 用法错误 `CLI_USAGE`：未知命令/选项、缺参数、缺 `-o`、非法/负数/空/小数选项值、`--time` 与 `--frame` 同用、`render --frame`、子命令内 `--version` |
  | 130 | `render`/`still` 被 SIGINT/SIGTERM 取消（`EXPORT_CANCELLED`） |

- **常用错误码**：`PROJECT_NOT_FOUND` / `PROJECT_INVALID_JSON` / `PROJECT_INVALID_SHAPE` /
  `PROJECT_MISSING_FIELD` / `PROJECT_INVALID_TYPE` / `PROJECT_INVALID_VALUE` / `PROJECT_INVALID_RANGE` /
  `PROJECT_UNKNOWN_SPEAKER` / `PROJECT_MISSING_AUDIO`（error，退出 1）；`PROJECT_MISSING_ASSET`（背景/slide
  图片、头像、字体、`content[].text` 本地 Markdown 图片缺失，warning）；`PROJECT_AUDIO_VIZ_NO_AUDIO`
  （有 `audio-viz` 图层但无音频，warning，path 精确到 `background.slides[i]`）。CLI 侧：
  `CLI_USAGE`（2）、`EXPORT_CANCELLED`（130）、`CLI_INVALID_OPTION` 是退出 1 特例（`init` 空白 `--name`/
  目标为目录等；其余非法选项值走 `CLI_USAGE` 退出 2）、`CLI_MISSING_OUTPUT` 仅在直接调用核心 API 时出现
  （CLI 缺 `-o` 是 `CLI_USAGE` 退出 2）。字幕相关：`SUBS_NOT_FOUND` / `SUBS_INVALID_FORMAT` / `SUBS_EMPTY` /
  `CLI_CONTENT_EXISTS`（`import-subs` 未 `--replace`）、`PROJECT_SUBTITLE_FILE_PRESENT`（warning）、
  `SUBS_NO_STYLES`（`--ass-styles` 但 ASS 无样式表，退出 1）、`SUBS_CONTENT_BEYOND_EXPORT_RANGE` /
  `SUBS_AUDIO_DURATION_UNKNOWN` / `SUBS_MULTIPLE_ASS_STYLES` / `SUBS_UNKNOWN_ASS_STYLE` / `SUBS_SKIPPED_*` /
  `SUBS_TIME_CLAMPED` / `EXPORT_ASS_SKIPPED_CONTENT`（warning）。snapshot 相关：`SNAPSHOT_INVALID_OUTPUT` /
  `SNAPSHOT_EMPTY` / `SNAPSHOT_INVALID_RANGE` / `SNAPSHOT_INVALID_LIMIT` / `SNAPSHOT_TOO_MANY_SUBTITLES` /
  `SNAPSHOT_INVALID_STYLE` / `SNAPSHOT_TOO_LARGE` / `SNAPSHOT_HEIGHT_MEASURE_FAILED` / `SNAPSHOT_RENDER_FAILED`
  （均退出 1；`SNAPSHOT_FAILED` 为兜底）；`EXPORT_CANCELLED` 退出 130。样式相关：`STYLE_UNKNOWN_FIELD`（附 `error.didYouMean`）/ `STYLE_INVALID_PATH` /
  `STYLE_UNKNOWN_PRESET` / `STYLE_PRESET_SCOPE` / `STYLE_INVALID_TARGET` / `STYLE_PRESET_FILE_INVALID` /
  `STYLE_INVALID_PRESET_NAME`（exit 1）；warning `PROJECT_UNKNOWN_STYLE_FIELD`（已知样式命名空间未知键 +
  didYouMean）、`PROJECT_FONT_FAMILY_MISSING`、`PROJECT_STYLE_FIELD_NO_EFFECT`、
  `PROJECT_STYLE_FIELD_LIMITED_SCOPE`、`PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS`、`PROJECT_UI_ONLY_FIELD`。
- **资源路径**：`audioPath`、`background.image`、`background.slides[].image`、`speakers.*.avatar`、
  `fontPresets.*.filePath` 以及 `content[].text` 中的 Markdown 图片相对路径，一律相对 `.pomchat` 所在目录
  解析；也接受绝对路径、`file://`、`http(s)://`、`data:`（`blob:` 不支持）。**移动工程要连同资源一起移动**。
- **工作流纪律**：`validate` 有 error 时先修复再渲染；`validate` 通过不保证渲染成功（网络/字体/编码器仍可能
  失败），但能挡住绝大多数格式错误。`still` 始终输出不透明 PNG；精确帧号用 `--frame`，秒数用 `--time`
  （恰好等于时长会 clamp 到末帧，超出报 `CLI_TIME_OUT_OF_RANGE`）。
- **取消**：`render`/`still` 运行中收到 `SIGINT`/`SIGTERM` 会取消导出、清理临时文件；`--json` 输出
  `{ok:false, command:"render"|"still", error:{code:"EXPORT_CANCELLED", message:"Export cancelled"}}`，
  退出码 130；重复信号忽略。
- **注意**：`--version`/`-V` 只在顶层位置生效，出现在子命令参数里是 `CLI_USAGE`（退出 2）；`--help` 可在
  任意位置请求帮助。

## 命令行为细节

- **`init [<dir-or-file>]`**：生成 30fps / 1280x720 / 6s 的最小完整工程。省略目标 →
  `./pomchat-project/project.pomchat`；目录模式（不以 `.pomchat`/`.json` 结尾）→ `<dir>/project.pomchat`；
  `.pomchat`/`.json` 结尾 → 文件模式。`--audio <path>` 复制音频到 `<project>/assets/<basename>` 并写入
  相对 `audioPath`（源不存在报 `PROJECT_NOT_FOUND`）；不传则 `audioPath` 为空串，`nextSteps` 提示补音频。
  已存在工程文件或同名资产且未传 `--force` → `CLI_TARGET_EXISTS`（退出 1），不写任何文件。写入后自动
  执行校验，JSON 字段：`project`、`title`、`created`、`audio:{path,source,copied}|null`、`valid`、`errors`、
  `warnings`、`summary`、`nextSteps`。
- **`import-subs <project> <subtitle.ass|.srt|.lrc>`**：解析字幕为 `content[]`（每项
  `{start,end,speaker,type:"text",text,visible:true,clearBubblesBefore:false}`，按 `start,end` 排序）并合并
  `speakers`；**只改 content 与 speakers**，不改 `exportRange`/`assPath`/已有 speaker 样式。已有非空 content
  默认报 `CLI_CONTENT_EXISTS`（退出 1，文件不变），`--replace` 才覆盖；空 content/缺失可直接导入。JSON：
  `{ok:true, command:"import-subs", project, subtitle, format, imported, speakers, speakersAdded, durationSeconds,
  replaced, exportRange, warnings, valid, errors, summary}`（`warnings` 含解析警告、超出 exportRange 警告与写入后
  validate warnings）。异常条目丢弃并 warning（`SUBS_SKIPPED_INVALID_CUE`/`SUBS_SKIPPED_INVALID_TIME`/
  `SUBS_SKIPPED_EMPTY_TEXT`/`SUBS_TIME_CLAMPED`），无可用条目报 `SUBS_EMPTY`（退出 1）；文件缺失
  `SUBS_NOT_FOUND`、格式错 `SUBS_INVALID_FORMAT`（均退出 1）；扩展名不是 `.ass/.srt/.lrc` 报 `CLI_USAGE`（退出 2）。
- **`from-subs <subtitle.ass|.srt|.lrc>`**：用 init 模板（30fps / 1280x720 / 默认导出字段）生成完整工程；
  `-o` 目标解析与 `init` 相同（省略 → `./pomchat-project/project.pomchat`；非 `.pomchat`/`.json` 结尾为目录模式
  `<dir>/project.pomchat`；文件模式按路径写入）。`--title`（`--name` 别名）缺省取目标名；`--audio` 复制到
  `<project>/assets/<basename>` 并写入 `audioPath`；`exportRange.end = ceilMs(max(字幕最大 end + 0.2s, 音频时长))`
  （音频用 ffprobe `format.duration`→audio stream→任意 stream 顺序探测；失败 warning
  `SUBS_AUDIO_DURATION_UNKNOWN` 并回退字幕 end+0.2s）。`subtitleFormat` 写实际格式，`assPath` 为空。写入后
  自动 validate。防覆盖：目标工程/同名音频已存在且无 `--force`（`--replace` 别名）→ `CLI_TARGET_EXISTS`（退出 1）；
  `--audio` 源缺失 → `PROJECT_NOT_FOUND`。JSON 含 `project`、`projectPath`、`title`、`subtitle`、`format`、
  `audio:{path,source,copied}|null`、`created`、`imported`、`speakers`、`speakersAdded`、`durationSeconds`、
  `exportRange`、`valid`、`errors`、`warnings`、`summary`、`nextSteps`。
- **`style ...`**：样式目录/查询/原子修改/重置/预设命令，契约见决策 10 与 `STYLE_REFERENCE.md`。目录 141 字段
  （speaker 8、speaker.style 35、chatLayout 27、background 7、slides 48、fontPresets 6、snapshot 10 个
  `ui.bubbleSnapshot*`）+ 7 条 Markdown 内联语法；`--domain snapshot` 可单独查看长图样式。
  `style set/set-batch` 写前按 validate 规则校验，失败不写；原子替换并保留格式/未知字段/BOM（**读取工程/预设时剥离
  前导 UTF-8 BOM 再解析，写回保留原 BOM**；`validate`/`info`/`still`/`render` 同样可读 BOM 工程）；支持字符串裸值与
  非字符串 JSON 字面量、负数位置参数；未知字段给 `STYLE_UNKNOWN_FIELD` + `didYouMean`，父对象不存在给
  `STYLE_INVALID_PATH`（不凭空创建 speaker/slide/fontPreset）。无效果/限作用域字段写入时返回 warning 但允许写；
  `PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS` 仅由 `validate` 对已有正整数（疑似毫秒）工程值发出，`style set ... 40`
  直接报 `PROJECT_INVALID_VALUE` 且不写。
  内置预设 6 套：`default` / `default-light` / `dark-glass` / `neon` / `minimal-mono` / `top-annotation`；
  `preset list` 不带工程列内置、带 `<project>` 追加项目 `ui.presets`/`ui.annotationPresets`（`source:"project"`），
  `preset show <name>` **仅解析内置预设**（无工程参数；项目预设定阅用 `list <project>`，应用用 `apply`）；
  `apply` 写展开后的具体样式键值（含 `bubbleShadow/textShadow/nameFontWeight/nameFontFamily` 等默认键）+ `preset`/`lockPreset`
  （`--no-lock` 关闭），`--with-layout` 才应用建议布局；
  `save/export/import` 兼容桌面 `{speakers,annotations}` 与 `ui.presets`/`ui.annotationPresets` 格式（重名加 ` (2)`）。
  气泡长图 snapshot 已支持（`ui.bubbleSnapshot*` 10 字段 + `pomchat snapshot`），ASS 样式映射/反向导出已支持
  （`--ass-styles` / `export-ass`）；剩余不在 `style` 命令范围的是桌面 UI 交互与 `still --transparent`。
- **`export-ass <project> -o <out.ass>`**：由 `speakers.*.style` + `content[]` 导出上游格式 ASS（UTF-8 BOM +
  CRLF；`[Script Info]` / 固定 23 列 `[V4+ Styles]` / 固定 11 列 `[Events]`）。样式映射：`Fontname`←`fontFamily`
  首字体（缺省 Arial）、`Fontsize`←`fontSize`、`PrimaryColour/SecondaryColour`←`textColor`、
  `OutlineColour`←`bgColor`+`opacity`、`BackColour`←`borderColor`+`borderOpacity`、`Bold`←`fontWeight`、
  `Outline`←`borderWidth`、`Shadow`←`shadowSize`、`Alignment`←普通 `side`（left1/center2/right3）或注释
  `annotationAlign`（顶部注释 +6）、`MarginL/R`←`margin`、`MarginV`←`paddingY`。同名不同样式追加 `_2`；
  相同样式共享；`content` 按 `start,end` 排序、空文本跳过、`visible:false` 输出 `Comment:`；时间百分秒；
  Markdown 按上游原样保留（只把换行转 `\N`）。`--range s-e` 只导出重叠字幕，裁剪并平移到 0。`-o` 必填；
  原子写（无 `.part` 残留）；父目录自动创建；写失败 `CLI_OUTPUT_WRITE_FAILED`（退出 1）。JSON：
  `{ok:true, command:"export-ass", project, outputPath, title, dimensions, range, styles, styleNames, dialogues,
  comments, events, bytes, warnings}`；`content` 坏条目跳过并 warning `EXPORT_ASS_SKIPPED_CONTENT`。
- **`snapshot <project> -o <out.png>`**：自包含 handler（`src/cli/snapshot-commands.ts`）在通用 parseArgs 之前早退；
  `--json` 可前置/后置，`--help --json` 输出单 JSON help 信封 `{ok:true,command:"help",help:SNAPSHOT_HELP_TEXT}`，
  未知选项/缺 `-o`/缺项目为 `CLI_USAGE`（退出 2），`--help`/`-h` 打印 `SNAPSHOT_HELP_TEXT` 退出 0。渲染细节：
  两遍 `renderStill`（测高 `POMCHAT_SNAPSHOT_HEIGHT` + 终稿 `scale` 画布）、`ui.bubbleSnapshot*` + 命令行覆盖、
  背景模式/透明 RGBA、`--range`/`--limit`/`--exclude-annotations`、上限 16384px/64MP/100 条、原子写与 `.part` 清理、
  失败错误码 `SNAPSHOT_*`、`EXPORT_CANCELLED`（核心 API 支持 signal；CLI 暂未接 SIGINT 转发）；
  JSON 成功摘要：`{ok:true,command:"snapshot",project,success,outputPath,width,height,snapshotWidth,snapshotHeight,
  exportScale,contentWidth,canvasWidth,subtitleCount,subtitles:[{index,start,end,speaker,isAnnotation}],range,limit,
  style,backgroundImageSrc,elapsedMs,workerElapsedMs,browserGl,message,warnings}`。非 JSON 进度写 stderr，摘要写
  stdout。不要求音频（`loadProject(..., { requireAudio:false })`）；缺失音频不阻塞长图。
- **`validate <project>`**：纯静态（不启动浏览器、不 bundle、不渲染、不联网、不下载头像）。校验必填字段/
  类型/枚举/数值范围/时间倒挂（`end <= start`，含 `exportRange`、content、slides）/未知 speaker（隐式
  `ANNOTATION` 除外）/颜色/本地资源存在性；一次收集全部问题。还检查样式命名空间未知键 warning（带
  didYouMean）、字体 `family` 缺失 warning（`PROJECT_FONT_FAMILY_MISSING`，本地字体也缺失时只报缺失资源）、
  no-op/限作用域字段 warning、`ui.themeColor` 等 UI-only warning、`ui.presets`/`ui.annotationPresets` 结构。
  输出
  `{ok,command:"validate",project,valid,errors:[{code,path,message}],warnings,summary}`；无 error（可带
  warning）退出 0，有 error 退出 1，用法错误退出 2。坏文件/非法 JSON/顶层非对象也是该报告形状（`errors[0]`
  为 `PROJECT_*` 码）。
  - 颜色接受 hex（3/4/6/8 位）、带数值参数的 `rgb()/rgba()/hsl()/hsla()`、35 个常见小写 CSS 命名色
    （`white`、`black`、`red`、`transparent` 等）；`notacolor`、`brandBlue`、`rgb(a)` 会被拒绝。
  - 资源：本地 `audioPath` 不存在 = **error**（`PROJECT_MISSING_AUDIO`）；背景/slide 图片、头像、字体、
    `content[].text` 内本地 Markdown 图片缺失 = **warning**（`PROJECT_MISSING_ASSET`）；远程 URL 不探测。
    有 `audio-viz` 图层但无 `audioPath` 时每个 audio-viz slide 各记一条 `PROJECT_AUDIO_VIZ_NO_AUDIO`
    （path 为 `background.slides[i]`）。
  - 不检查 content/slide 时间是否落在 `exportRange` 内（上游允许时间轴超出裁剪区间）；不探测远程 URL
    可达性（含 Markdown 内联图片 `http(s)` 地址）。
  - **字幕引导**：`content[]` 为空且 `assPath` 非空 → error `PROJECT_SUBTITLES_NOT_IMPORTED`（`path:"content"`，
    退出 1），消息指向 `pomchat import-subs` / `pomchat from-subs`；`content` 缺失时在 `PROJECT_MISSING_FIELD`
    消息后追加同样引导；`content[]` 为空、无 `assPath` 但工程目录顶层有 `.ass/.srt/.lrc` 文件 → warning
    `PROJECT_SUBTITLE_FILE_PRESENT`（退出 0）。既无 `assPath` 也无字幕文件时空 content 仍合法（兼容既有工程）。
- **`info <project>`**：不渲染的工程摘要：标题、分辨率、fps、`exportRange`、时长/帧数（与 composition 同
  规则）、字幕条数、说话人名单、图层统计（image/text/audioViz）、背景类型（none/image/gif/video）、音频与
  audio-viz、导出归一化字段、errors/warnings。字段非法但 JSON 可解析为对象时仍输出摘要、`valid:false`、
  退出 0（缺省按 `loadProject` 规则回退）；文件不可读/非法 JSON/顶层非对象走通用错误信封、退出 1。
- **`schema`**：输出 draft 2020-12 自包含工程 JSON Schema（`$id: urn:pomchat:schema:project:0.2.0`，24 个
  顶层属性、11 个 `$defs`，`$ref` 全部本地）。默认 stdout 打印纯 schema JSON；`--json` 输出
  `{ok:true,command:"schema",schema}`；`--out <file>` 写文件（非 JSON 时 stdout 打印写入路径）。非空字符串
  字段同时带 `minLength:1` 与 `pattern:"\\S"`，与 validate 的 `trim()` 语义一致；顶层
  `additionalProperties:true` 兼容未知/上游字段。
- **`doctor`**：报告版本、平台、包根、缓存目录、Remotion/React 版本、ffmpeg/ffprobe 路径/来源/版本、浏览器
  状态与 warnings；`--ensure-browser` 会下载缺失的托管 Chrome Headless Shell。缺浏览器只记 warning
  （首次渲染会自动下载）；ffmpeg/ffprobe 缺失或 `--ensure-browser` 失败 → `ok:false`、退出 1。
- **`render <project> -o <out>`**：按工程 `exportRange`（或 `--range`）导出；同名临时 `.part` 写完后原子
  替换，失败清理临时产物。输出扩展名决定透明格式：`-o *.mov` → `mov-alpha`（ProRes 4444 + `yuva444p*`），
  `-o *.webm` → `webm-alpha`（VP8 + `tag:alpha_mode=1`，音频 Opus），其他扩展名沿用工程 `exportFormat`
  （`mp4` / `mov-alpha` / `webm-alpha`）。本地音频走 ffmpeg post-mux（能 `-c copy` 则保留源音轨，否则回退
  PCM；用 `--range` 或 `exportRangeCustomized:true` 时非 `webm-alpha` 强制 `pcm-16` 无损裁剪，剪辑尾部无
  AAC padding；不裁剪的 AAC copy 可能比视频长约 1 帧）。纯静态场景走 `renderFrames` + ffconcat 静态帧复用。
  并行分段只在工程设置 `exportParallelSegments:true` 且输出非 alpha 时启用（默认 `false`，CLI 无强制开关；
  每段并发上限 `min(4, floor(cpu/2))`，`--concurrency` 只能下调不能突破；`still` 强制关闭；本机 16s 对比
  双 worker 未提速，详见决策 08）。JSON 字段含 `outputPath`、`elapsedMs`、`realTimeFactor`、`message`、
  `renderDiagnostics`（编码器、captureMode、audioPipeline/audioMuxMode、outputMedia 等）、`warnings`。
- **`still <project> -o <out>`**：渲染单帧不透明 PNG（忽略工程 alpha 格式；`still --transparent` 尚未
  实现）。`--time <seconds>` 相对导出区间起点，`frame = clamp(round(time×fps), 0, durationInFrames-1)`；
  `--frame <n>`（整数 ≥ 0，与 `--time` 互斥）按 composition 帧号精确对齐，越界报
  `CLI_TIME_OUT_OF_RANGE`（退出 1）；`--time` 恰好等于时长时 clamp 到末帧，超出才报错；负数/空串/小数等
  非法取值统一 `CLI_USAGE`（退出 2）。`--range` 可覆盖区间并影响帧号映射。JSON 含 `frame`、`fps`、
  `width`、`height`、`durationInFrames`、`requestedTimeSeconds`、`compositionTimeSeconds`、`elapsedMs`、
  `browserGl`、`warnings`，`--frame` 模式额外带 `requestedFrame`。

## 样例与验证

- **`examples/demo/demo.pomchat`**：纯合成样例（1280x720 / 30fps / 8s）：背景 PNG、两个 PNG 头像、ffmpeg
  合成的 AAC 音频、三个说话人（左侧/右侧/顶部注释气泡）、带 Markdown 的字幕、标题文字图层与频谱音频
  可视化图层。重新生成：`node scripts/make-example.mjs`（需系统 ffmpeg）。
- **`examples/parity/`**：上游能力回归样例（960x540 / 24fps / 2.5s），每个工程覆盖一项能力：字体预设
  （`font.pomchat`，使用 OFL 1.1 的 JetBrains Mono，同时复用于透明导出检查）、背景视频、GIF 头像 + 气泡
  内联 GIF、多轨布局、Markdown 本地图片。来源与许可见 [`examples/parity/README.md`](./examples/parity/README.md)
  与 `examples/parity/fonts/SOURCE.md`。

验证脚本（耗时为本机 Windows x64 / Node 24.22.1 参考值，随 CPU 与缓存变化；多数脚本含真实渲染）：

```bash
npm test              # CLI/样式/ASS/snapshot 契约测试（test-cli 35 + test-style 22 + test-ass 10 + test-snapshot 5 = 72；先 npm run build）
npm run test:ass      # ASS 样式映射与 export-ass 单测（scripts/test-ass.mjs，10 项）
npm run test:snapshot # 气泡长图 snapshot 单测（scripts/test-snapshot.mjs，真实小 PNG 渲染，约 38s）
npm run test:style    # 仅样式控制测试（目录↔schema↔validate、style 命令、预设、修复点）
npm run smoke         # e2e：doctor → still → render → ffprobe 断言，产物在 .tmp/smoke/
npm run smoke:style   # 样式帧差证据：域 style set + still md5、注释默认、renderStartsAtZero、短 render（约 45s）
npm run smoke:snapshot # 气泡长图端到端：project/transparent/solid+custom-image PNG 与错误路径（约 18s，产物 .tmp/snapshot-smoke/）
npm run smoke:parity  # 上游能力回归（5 个样例 + mov-alpha/webm-alpha + 单/双段一致性，约 50s）
npm run smoke:cancel  # 核心取消 API（预取消/渲染中/静帧/并行/取消后再渲染）
npm run qa            # 独立 QA 验收脚本（scripts/qa-acceptance.mjs，约 46s，清空重建 .tmp/qa/acceptance）
npm run qa:style      # 独立样式验收（node scripts/qa-style-acceptance.mjs，141 字段 + snapshot 域；约 81s，47 PASS / 0 FAIL / 0 KNOWN）
npm run qa:snapshot   # 独立 snapshot 验收（node scripts/qa-snapshot-acceptance.mjs，约 62s，11 PASS / 0 FAIL）
npm run docs:style    # 从目录重新生成 docs/STYLE_REFERENCE.md（先 build；输出 141 字段含 snapshot）
```

> 现有实测记录（2026-12-25 最终验收，功能 commit `733ed34`）：`npm test` **72/72 通过**（35 CLI + 22 style + 10 ASS + 5 snapshot，
> 约 44s）；`npm run smoke` 约 18s、`npm run smoke:style` 约 49s、`npm run smoke:snapshot` 约 25s 全部退出 0；
> `npm run qa` 41 PASS / 0 FAIL / 0 KNOWN（约 61s）。`node scripts/qa-style-acceptance.mjs`（`npm run qa:style`）
> **47 PASS / 0 FAIL / 0 KNOWN**（约 81s，141 字段 + snapshot 域已更新）；`node scripts/qa-snapshot-acceptance.mjs`
> （`npm run qa:snapshot`）**11 PASS / 0 FAIL**（约 62s）。`npm run smoke:parity` 5 个样例 + alpha + 单双段一致性
> 全部通过（既有记录）；`render` 耗时引用实测：demo 8s 约 6s，2.4s/320x180 CPU 片段约 4s。

## 环境变量与缓存

| 变量 | 说明 |
| --- | --- |
| `POMCHAT_CACHE_DIR` | 缓存根覆盖（测试/CI 建议指向隔离临时目录） |
| `POMCHAT_BROWSER_EXECUTABLE` | 指定 Chrome/Chromium 可执行文件，跳过托管浏览器下载 |
| `POMCHAT_FFMPEG` / `POMCHAT_FFPROBE` | 指定 ffmpeg / ffprobe 二进制（必须存在） |
| `POMCHAT_ROOT` | 覆盖包根探测（测试/以其他目录调用核心 API 时使用；一般不需要） |

默认缓存根为 `~/.config/pomchat-cli/cache/`（Remotion bundle、GIF/背景视频转码、远端头像缓存、macOS
修补 compositor）；托管浏览器位于 `<包根>/node_modules/.remotion/chrome-headless-shell/`。首次渲染会自动
下载浏览器并构建 Remotion bundle（较慢），之后复用缓存；离线环境请先在有网时运行
`doctor --ensure-browser`，或设置 `POMCHAT_BROWSER_EXECUTABLE`。

## 平台与已知限制

- **平台**：仅 Windows x64 + Node 24.22.1 实机验证。macOS compositor 修补与 Linux 路径按上游代码移植但未
  实机验证；Linux 下 Remotion 4.0.550 已无条件传入 `--no-sandbox`（代码核查，未实机跑）。
- **`still --transparent` 未实现**：视频静帧（`still`）始终不透明；透明 PNG 请用
  `snapshot --background-mode transparent`，透明视频请用 `render -o out.mov` / `-o out.webm`。
- **snapshot 限制**：仅 PNG 长图（≤100 条字幕；输出任一边 ≤16384px、总像素 ≤64,000,000；超限
  `SNAPSHOT_TOO_LARGE`）；GIF/视频头像在静态长图中只取单帧，视频头像最多约 1/30s 偏差；头像失败回退占位 SVG、
  内联图片失败替换透明像素；只按 `--range`/`visible` 自动选字幕，无桌面交互选择/排序；桌面保存 `.pomchat`
  会剥离 `ui`（含 `ui.bubbleSnapshot*`）。
- **导出日志文件未移植**：`exportLogEnabled` 不写 `~/.config` 日志，诊断只在返回值/JSON 中。
- **桌面端功能不在范围**：编辑/预览 UI、资源导入/迁移、biliup 投稿等。`assPath` 仍不直接解析（`content` 才是
  渲染数据源），但 ASS/SRT/LRC 可用 `import-subs` / `from-subs` 转成 `content[]`；`--ass-styles` 可按上游
  `AssImportModal` 映射 ASS 颜色/透明度/描边/字体到 `speaker.style`，`export-ass` 可从工程导回 ASS。只保留
  文本、时间、说话人与上述映射字段；ASS 字号/粗体/阴影/对齐/边距导入不映射、定位/特效/绘图不保留，SRT 标签
  剥离，LRC 按行时间生成区间（不支持逐字高亮）；仅 UTF-8。Markdown 导出按上游原样保留，不转 ASS 覆盖标签。
- **并行分段**：仅工程显式 `exportParallelSegments:true` 且非 alpha 时启用，默认关闭；现有 16s 对比
  双 worker 略慢于单 worker，性能收益强依赖负载；分段 B 与单段存在有损编码级差异（SSIM ≥ 0.9977）。
- **校验边界**：`validate` 不检查 content/slide 时间是否在 `exportRange` 内，不探测远程 URL，不保证渲染
  一定成功；`blob:` 资源无法在渲染时加载；`exportRange` 必须 `end > start`。
- **取消范围**：仅 `render`/`still` 支持 `SIGINT`/`SIGTERM` 取消（退出 130）；其他命令是同步短操作。

## 目录结构

```
bin/pomchat.mjs         CLI 启动器（检查 dist/cli.js 后 import）
src/cli/                参数解析、命令分发、进度/摘要/JSON 输出、SIGINT/SIGTERM → AbortSignal 接线
                        + errors.ts（共享 CliUsageError）、style-commands.ts（style 子命令路由/选项校验/可读输出）
                        + subtitles.ts（ASS/SRT/LRC 零依赖解析器）、subtitle-commands.ts（import-subs/from-subs）
                        + ass-styles.ts（ASS 样式解析/映射，--ass-styles）、ass-export.ts（export-ass 上游移植）
                        + snapshot-commands.ts（runSnapshotCli 自包含参数解析/JSON/退出码）
src/core/               Node 侧导出管线：
                        project / export / parallel / worker / media-prep / media-server /
                        static-frames / audio-viz / remote-assets / binaries / paths / doctor
                        + 静态命令：validate / info / init
                        + style.ts（样式 list/get/set/set-batch/reset、预设 list/show/apply/save/export/import、原子写）
                        + snapshot.ts（renderSnapshot 两遍渲染/选择/样式解析/尺寸上限/原子写/取消）
src/snapshot/           气泡长图 Remotion 组合（Root.tsx / BubbleSnapshotComposition.tsx / types.ts）
src/schema/             工程 JSON Schema 与共享枚举/范围/默认值（constants / project-schema）
                        + style-catalog.ts（样式唯一元数据源：141 字段 + 7 Markdown + 注释默认，含 snapshot 域 10 字段）
                        + style-presets.ts（6 套内置样式预设）
src/remotion/           上游 Remotion 组合（原样移植）
src/components/chat/    上游气泡组件 SharedChatBubbles.tsx
src/fontPresets.ts      上游字体预设工具
src/utils/              头像占位符
examples/demo/          合成样例工程与素材
examples/parity/        上游能力回归样例（字体/背景视频/GIF/多轨/Markdown 图片）
fixtures/               测试用工程与资源（valid / invalid / render / assets / subs / ass / snapshot）
scripts/                build / smoke / make-example / test-cli / test-style / test-ass / test-snapshot /
                        qa-acceptance / qa-style-acceptance / qa-snapshot-acceptance /
                        smoke-parity / smoke-cancel / smoke-style / smoke-snapshot /
                        generate-style-reference（docs:style）
docs/                   DEVELOPMENT.md、AGENT_GUIDE.md、STYLE_REFERENCE.md 与 decisions/NN-*.md（含 10/11/12）
```
