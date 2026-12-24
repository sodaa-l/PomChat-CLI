# 07 Agent 命令面与 Project Schema（第二阶段）

- 状态：已采纳（第二阶段）
- 日期：2026-12-24

## 背景

第一阶段只有 `doctor` / `still` / `render`。产品定位是给 AI agent 出片：agent 在写工程前需要可读的格式说明
（JSON Schema），写完后需要**不启动浏览器/不渲染**的静态校验与摘要，能从一个合法模板起步，并能按精确帧号
检查画面。导出管线（并行分段、透明导出、取消 API）由核心模块与决策 08 覆盖；本决策覆盖命令面、Schema、
静态校验与 CLI 取消接线（SIGINT/SIGTERM → 退出码 130）。

## 决定：命令与退出码

新增四条命令并扩展 `still`（全部支持 `--json`，非 JSON 输出人类可读摘要）：

```text
pomchat init [<dir-or-file>] [--name <title>] [--audio <path>] [--force] [--json]
pomchat validate <project.pomchat> [--json]
pomchat info <project.pomchat> [--json]
pomchat schema [--json] [--out <file>]
pomchat still <project.pomchat> -o <out.png> [--time <sec> | --frame <n>] [--json] [--range s-e]
```

| 情况 | 退出码 | 说明 |
| --- | --- | --- |
| 成功 / `validate` 无 error（可带 warning） | 0 | `info` 只要 JSON 可解析成对象即 0（即使 `valid:false`，错误在 `errors` 中） |
| 运行失败 / `validate` 有 error / `init` 冲突 | 1 | 文件不存在、JSON 非法、校验失败、`CLI_TARGET_EXISTS`、`CLI_INVALID_OPTION`（init 空白 `--name`/目标是目录）、`--frame`/`--time` 越界等 |
| 用法错误（`CLI_USAGE`） | 2 | 未知命令/选项、缺参数、参数取值非法（负数/空串/小数 `--time`、`--frame`、`--concurrency`、`--time` 与 `--frame` 同用、子命令内出现 `--version`） |
| 导出被取消（`EXPORT_CANCELLED`） | 130 | `render`/`still` 运行中收到 SIGINT/SIGTERM（见「取消与信号」） |

通用约定沿用决策 06：`--json` 时 stdout **只有一个** JSON 文档；用法/运行错误用统一错误信封
`{ok:false,command,error:{code,message}}`。例外：`validate` 自身失败时输出完整校验报告（`ok:false, valid:false,
errors:[...]`），不套通用信封；`init` 的 `CLI_TARGET_EXISTS` 等运行错误仍走通用信封。

- `--json` 可放在子命令前、后或中间（如 `pomchat --json info missing`）。错误信封的 `command` 取解析后的真实子命令
  （无法确定时为 `null`），不再是选项名 `--json`/`--bogus`。
- `--help --json`、`pomchat help --json` 与裸 `--json` 输出单个 JSON help 信封
  `{ok:true,command:"help",help:"<HELP_TEXT>"}`；非 JSON 模式仍打印纯文本 help。
- `--version` / `-V`（以及 `version` 子命令）只在顶层位置生效：`pomchat --version` 打印裸版本号，
  `pomchat --version --json` 输出 `{ok:true,version}`；出现在子命令参数里（如 `validate x --version`）按用法错误
  `CLI_USAGE`（退出码 2）处理，不再短路执行。`--help` 仍可在任意位置请求帮助。
- `--time`、`--frame`、`--concurrency` 的取值会先 `trim`：空字符串/纯空白/负数/非法数字都报清晰的 `CLI_USAGE`
  （退出码 2），支持 `--time=-1` 与 `--time -1` 两种写法（CLI 在 `parseArgs` 前合并负数值，避免 Node 的
  “argument is ambiguous” 报错）。`--time`/`--frame` 合法但超出可渲染范围仍是运行错误 `CLI_TIME_OUT_OF_RANGE`
  （退出码 1，与既有行为一致）。
- 退出码与错误码映射：`CLI_USAGE` → 2；`EXPORT_CANCELLED` → 130；其余 CLI/`PROJECT_*` 运行错误
  （`CLI_INVALID_OPTION`、`CLI_TIME_OUT_OF_RANGE`、`CLI_TARGET_EXISTS`、`CLI_OUTPUT_WRITE_FAILED`、
  `CLI_MISSING_OUTPUT`、`PROJECT_*`、兜底 `RENDER_FAILED`/`PROJECT_ERROR`）→ 1。
  `CLI_MISSING_OUTPUT` 只在直接调用 `exportVideo`/`renderStill` API 时出现；CLI 缺 `-o` 报 `CLI_USAGE`（退出 2）。

## JSON 契约

### `validate`

```jsonc
{
  "ok": true,                    // == valid（无 error）
  "command": "validate",
  "project": "D:\\...\\demo.pomchat", // path.resolve 后的绝对路径
  "valid": true,
  "errors":   [{ "code": "PROJECT_INVALID_RANGE", "path": "content[2].end", "message": "..." }],
  "warnings": [{ "code": "PROJECT_MISSING_ASSET", "path": "speakers.A.avatar", "message": "..." }],
  "summary": {
    "errorCount": 0, "warningCount": 0,
    "contentCount": 6, "speakerCount": 3, "slideCount": 2,
    "layers": { "total": 2, "image": 0, "text": 1, "audioViz": 1 },
    "durationInFrames": 240, "durationSeconds": 8
  }
}
```

- **纯静态**：只读文件 + `fs.existsSync` 检查本地资源；不启动浏览器、不 bundle、不渲染、不联网（远程 URL
  不做网络探测，也不下载头像）。
- **一次收集全部问题**：除不可读 / 非法 JSON / 顶层不是对象（报告只含这一条 `errors[0]`）外，不中途抛错。
- `path` 用点/下标定位：`fps`、`dimensions.width`、`exportRange.end`、`content[0].speaker`、
  `background.slides[1].audioVizBars`、`speakers.A.style.opacity`、`fontPresets.f1.filePath`。

### `info`

```jsonc
{
  "ok": true, "command": "info", "project": "...", "valid": true,
  "projectId": "pomchat-cli-demo", "title": "PomChat CLI Demo",
  "fps": 30, "width": 1280, "height": 720, "dimensions": { "width": 1280, "height": 720 },
  "exportRange": { "start": 0, "end": 8 },
  "durationInFrames": 240, "durationSeconds": 8,   // 与 composition getDurationInFrames 同规则
  "contentCount": 6,
  "speakers": { "count": 3, "list": [{ "id": "A", "name": "小艾", "type": "speaker" }] },
  "layers": { "total": 2, "image": 0, "text": 1, "audioViz": 1 },
  "background": { "type": "image", "image": "assets/background.png", "slideCount": 2 },
  "hasAudio": true, "audioPath": "assets/demo-audio.m4a", "hasAudioViz": true,
  "subtitleFormat": "ass",
  "export": {
    "format": "mp4", "quality": "balance", "hardware": "auto",
    "rangeCustomized": false, "parallelSegments": false, "concurrency": null, "logEnabled": false
  },
  "errors": [], "warnings": []
}
```

- `fps` / `dimensions` 缺失或非法时按 `loadProject` 默认值（60 / 1920x1080）摘要；`export.*` 按 `loadProject`
  的归一化规则回退 `mp4 / balance / auto`；`layers` 的 slide 类型缺省按 `image` 统计；`background.type` 按扩展名
  判定 `none | image | gif | video`（`.gif` / `.mp4|.webm|.mov|.mkv`）。
- 文件不可读/JSON 非法/顶层非对象：抛既有 `PROJECT_*` 错误（退出码 1，通用错误信封），不输出半成品摘要。
- 存在字段级校验错误时仍返回摘要与 `valid:false / errors`，退出码 0。

### `schema`

- `pomchat schema`：stdout 直接打印纯 JSON Schema（2 空格缩进，可直接重定向/管道给 `JSON.parse`）。
- `--json`：`{ "ok": true, "command": "schema", "schema": { ... } }`（同时给 `--out` 时输出仍是这个形状，
  文件也写入）。
- `--out <file>`：写文件（自动建父目录，末尾换行）；非 JSON 模式 stdout 打印 `Wrote project schema to <path>`；
  写失败为 `CLI_OUTPUT_WRITE_FAILED`（退出码 1）。
- Schema 为 **JSON Schema draft 2020-12**，`$id: urn:pomchat:schema:project:0.2.0`，自包含：`$ref` 只指向
  `#/$defs/*`，无外部引用/网络。覆盖 `PodchatExportInput` + 上游工程扩展字段（`subtitleFormat`、`assPath`、
  `exportFormat`、`exportQuality`、`exportHardware`、`exportRangeCustomized`、`exportParallelSegments`、
  `exportConcurrency`、`exportLogEnabled`、`filenameTemplate`、`customFilename`、`ui.fontPresets` 等），
  每个字段带类型、`default`、枚举与范围（音频可视化范围直接取 `audioVizGrid.ts` / `audioVizLayout.ts` 常量）。
- 非空字符串（`content[].speaker`、`fontPresets[*].filePath`）同时带 `minLength: 1` 与 `pattern: "\\S"`，
  与 validate 的 `trim()` 非空语义一致：纯空白字符串两者都拒绝。
- 颜色字段（`color()`）的 `pattern` 与 validate 共用 `COLOR_PATTERN`：hex（3/4/6/8 位）、数值参数的
  `rgb()/rgba()/hsl()/hsla()`、或小写常见 CSS 命名色白名单（`black`、`white`、`red`、`green`、`blue`、
  `transparent` 等 35 个，见 `src/schema/constants.ts`）；`notacolor`、`brandBlue`、`rgb(a)` 等都会被两者拒绝。
- 顶层 `additionalProperties: true`：未知/上游字段（如 `ui`、`filenameTemplate`）保留，`loadProject` 忽略它们。

### `init`

- 目标解析：省略或非 `.pomchat`/`.json` 结尾 → 目录模式，工程文件为 `<dir>/project.pomchat`；省略参数时默认
  目录 `./pomchat-project`，即 `./pomchat-project/project.pomchat`。以 `.pomchat`/`.json` 结尾 → 文件模式。
- `--name <title>`：`projectTitle`；缺省取目录名或文件名（去扩展名）。空字符串为 `CLI_INVALID_OPTION`。
- 生成最小但完整工程：30fps / 1280x720 / `exportRange 0-6s`、默认 `chatLayout`、空背景与 slides、
  两个说话人 `A`（左）/ `B`（右）及完整默认气泡样式、两条占位字幕、全部导出字段（`mp4 / balance / auto`、
  `exportParallelSegments:false`、`exportConcurrency:null` 等）、`speakers/content/exportRange` 齐全，
  `validate` 必过。
- 音频：`--audio <path>` 校验源文件存在（否则 `PROJECT_NOT_FOUND`），复制到 `<projectDir>/assets/<basename>` 并
  把 `audioPath` 写成 `assets/<basename>`；不传则 `audioPath` 为空串，`nextSteps` 明确提示用 `--audio` 重跑或
  手动设置。**不自动探测/要求必有音频**（无音频工程可合法校验与渲染静音视频）。
- 不覆盖：工程文件（或 `--audio` 目标资产）已存在且无 `--force` → `CLI_TARGET_EXISTS`（退出码 1），不写任何文件；
  `--force` 覆盖。目标路径是目录 → `CLI_INVALID_OPTION`。
- JSON：`{ok:true, command:"init", project, title, created:[...], audio:{path,source,copied}|null, valid, errors,
  warnings, summary, nextSteps:[...]}`；非 JSON 打印创建路径、标题、音频、校验结果与下一步。

### `still --frame <n>`

- `n` 必须是整数且 `>= 0`（空串/空白/负数/小数等非法取值都是用法错误退出码 2：`CLI_USAGE`）；与 `--time` 互斥
  （退出码 2）；`render` 不接受 `--frame`（退出码 2）。
- 帧号按 composition 帧对齐（0 起）。越界（`n >= durationInFrames`，`durationInFrames` 用与 composition 相同的
  `computeDurationInFrames`）报 `CLI_TIME_OUT_OF_RANGE`（退出码 1），不写输出文件。
- `--time` 取值必须先是非负有限数字（空串/纯空白/负数 → `CLI_USAGE` 退出 2）；超出范围（`time > durationSeconds + 1e-6`）
  报 `CLI_TIME_OUT_OF_RANGE`（退出码 1）；恰好等于时长时按既有规则 clamp 到末帧（不报错）。
- 实现上 CLI 用 `timeSeconds = n / fps` 复用现有 `renderStill`（`round(time*fps)` 精确回到 `n`）；JSON 在原有
  `still` 字段（含 `frame`、`fps`、`durationInFrames`、`compositionTimeSeconds`）基础上增加 `requestedFrame`
  （仅 `--frame` 模式）。`compositionTimeSeconds` 仍是 `exportRange.start + frame / fps`。

### 取消与信号（SIGINT / SIGTERM）

- `render` / `still` 在运行期间监听 `SIGINT` 与 `SIGTERM`：收到信号后调用 `AbortController.abort()`，把
  `signal` 传给核心 `exportVideo` / `renderStill`。核心向 worker 发 `{type:'cancel'}`、8s 宽限后 kill 兜底，并清理
  临时 `.part` 文件、并行临时目录与音频网格。
- 取消完成后 CLI 输出：
  - `--json`：单个错误信封 `{ok:false, command:"render"|"still", error:{code:"EXPORT_CANCELLED", message:"Export cancelled"}}`，
    退出码 **130**；
  - 非 JSON：stderr 输出 `pomchat: Export cancelled`，退出码 130。
- 重复信号（取消过程中再次 SIGINT/SIGTERM）被忽略，不崩溃、不重复输出；信号监听在渲染结束/抛错后始终移除。
- 不产生最终输出文件，也不残留 `.part` 临时文件。取消只覆盖 `render`/`still`（其他命令是毫秒级同步操作）；
  `still --transparent` 仍未实现。

## 校验规则与 Schema 的关系

- 两者共享 `src/schema/constants.ts` 的枚举/范围/默认值；`src/schema/project-schema.ts` 生成 Schema，
  `src/core/validate.ts` 实现手写校验器（无新依赖，逐个字段收集错误）。Schema 描述“合法长什么样”，validate
  额外执行 Schema 无法表达或需要文件系统的规则：`end > start`、`exportRange.end > start`、content.speaker
  必须存在于 `speakers`（或隐式 `ANNOTATION`）、本地资源存在性、跨字段 warn。
- 必填项：`fps`、`dimensions`（`width`/`height`）、`exportRange`（`start`/`end`）、`speakers`、`content`；
  `content[]` 必填 `start/end/speaker/text`；`background.slides[]` 必填 `start/end`；`fontPresets[*]` 必填
  `filePath`。其余字段可省略，按 `loadProject`/组合默认值处理。
- 范围/枚举以组合与 `loadProject` 实际使用为准：`fps > 0`；`dimensions` 整数 `>= 16`；`exportRange.start >= 0`
  且 `end > start`；content/slide `start >= 0` 且 `end > start`；`opacity/borderOpacity` 0–1；
  `bubbleMaxWidthPercent` 15–95（组合 clamp 区间）；`audioVizBars` 8–96、`gain` 0.5–12、`smoothing` 0–0.18、
  `audioVizColors` 2–5 个；颜色接受 hex（3/4/6/8 位）、带数值参数的 `rgb()/rgba()/hsl()/hsla()`、或小写常见
  CSS 命名色白名单（`COLOR_NAMED`，35 个，含 `transparent`）；`notacolor`/`brandBlue`/`rgb(a)` 均拒绝。
- 非空字符串（`content[].speaker`、`fontPresets[*].filePath`）按 `trim()` 判非空，schema 用 `minLength: 1` +
  `pattern: "\\S"` 对齐。
- `content[].type` 只允许 `"text"`（缺省视作 `text`，与 `loadProject` 一致）；`speakers` 条目引用隐式
  `ANNOTATION` 时只要存在非注释说话人就视为合法（与 `loadProject` 注入默认注释说话人一致）。
- 资源：本地 `audioPath` 不存在 = error `PROJECT_MISSING_AUDIO`；`background.image`、image 类型 slide 的
  `image`、`speakers[*].avatar`、`fontPresets[*].filePath`（含 `ui.fontPresets`）、以及 **`content[].text` 中本地
  Markdown 图片**（`![alt](src)`，与 `resolveMarkdownImagePaths` 相同的括号/尖括号/转义解析；warning path 为
  `content[i].text`）本地缺失 = warning `PROJECT_MISSING_ASSET`（与 `loadProject` 缺失资源策略一致，远程
  `http(s)://`、`www.`、`data:`、`blob:` 不探测）。有 `audio-viz` 图层但无 `audioPath` 时每个 audio-viz slide 各记
  一条 warning `PROJECT_AUDIO_VIZ_NO_AUDIO`，path 精确到 `background.slides[i]`（渲染为静音基线）。

## 错误 / 警告码

沿用第一阶段前缀风格：

| 码 | 级别 | 含义 |
| --- | --- | --- |
| `PROJECT_NOT_FOUND` | error | 工程文件不可读 / `init --audio` 源文件不存在 |
| `PROJECT_INVALID_JSON` | error | 不是合法 JSON |
| `PROJECT_INVALID_SHAPE` | error | 顶层不是 JSON 对象 |
| `PROJECT_MISSING_FIELD` | error | 必填字段缺失 |
| `PROJECT_INVALID_TYPE` | error | 字段 JSON 类型错误 |
| `PROJECT_INVALID_VALUE` | error | 枚举/数值范围/颜色/非空等取值非法 |
| `PROJECT_INVALID_RANGE` | error | `exportRange` 或 content/slide 时间起止非法（`end <= start`） |
| `PROJECT_UNKNOWN_SPEAKER` | error | `content[].speaker` 不在 `speakers` 中（隐式 `ANNOTATION` 除外） |
| `PROJECT_MISSING_AUDIO` | error | 本地 `audioPath` 文件不存在 |
| `PROJECT_MISSING_ASSET` | warning | 背景/slide 图片/头像/字体/`content[].text` 本地 Markdown 图片缺失 |
| `PROJECT_AUDIO_VIZ_NO_AUDIO` | warning | 有 `audio-viz` 图层但未配置音频；path 为 `background.slides[i]` |
| `CLI_TARGET_EXISTS` | error | `init` 目标工程文件/资产已存在且未 `--force`（退出 1） |
| `CLI_OUTPUT_WRITE_FAILED` | error | `schema --out` 写文件失败（退出 1） |
| `CLI_INVALID_OPTION` | error | `init` 运行期非法目标：空白 `--name`、目标路径是目录、`--force` 等语义冲突（退出 1） |
| `CLI_USAGE` | error | 用法错误（退出 2）：未知命令/选项、缺参数、非法/负数/空数值选项、子命令内 `--version` |
| `CLI_TIME_OUT_OF_RANGE` | error | `still --frame` / `--time` 超出可渲染范围（退出 1） |
| `CLI_MISSING_OUTPUT` | error | 仅在直接调用 `exportVideo`/`renderStill` API 时出现（退出 1）；CLI 缺 `-o` 为 `CLI_USAGE`（退出 2） |
| `EXPORT_CANCELLED` | error | `render`/`still` 收到 SIGINT/SIGTERM 被取消（退出 130，`message` 固定 `"Export cancelled"`） |
| `RENDER_FAILED` / `PROJECT_ERROR` | error | 无具体 code 的兜底运行错误（退出 1） |

## 测试

- `npm test`（`node --test scripts/test-cli.mjs`，零新增依赖，28 项）覆盖：validate 正常/缺字段/类型与范围/
  时间倒挂/未知 speaker/缺音频 error/缺资产 warning（含 Markdown 内联图片）/audio-viz 无音频 warning（path 含
  slide 下标）/坏文件/颜色白名单与非法色；info 摘要与默认值；schema 可 `JSON.parse`、关键字段、无外部 `$ref`、
  `--out` 文件、空白字符串 `pattern` 对齐；init 目录/文件/默认 cwd/`--name`/`--audio`/不覆盖/`--force`；
  `still --frame` 真实渲染（`fixtures/render/tiny.pomchat`：160x90 / 4fps / 1s=4 帧）与越界/负值/小数/空串/
  互斥/`render --frame`；`--json` 前置/后置/错误信封 `command`；`--help --json`/裸 `--json` JSON help；
  子命令内 `--version` 用法错误；退出码 0/1/2 与 SIGINT 取消退出码 130（真实 spawn still，验证单 JSON 信封、
  重复信号不崩溃、无输出/`.part` 残留；Windows 下在子进程内 `process.emit('SIGINT')` 投递，POSIX 用
  `process.kill(pid,'SIGINT')`）；所有 `--json` stdout 严格单 JSON 对象。
- `node scripts/qa-acceptance.mjs`（`npm run qa`，独立 QA 所有，不修改）：修复后复跑 **41 PASS / 0 FAIL / 0 KNOWN**
  （原 QA-01~04 的 4 个 KNOWN 全部转 PASS）。
- fixtures 位于 `fixtures/`（`valid/`、`invalid/`、`render/`、`assets/`），不改 `examples/demo`。
- 运行测试需先 `npm run build`（测试通过 `bin/pomchat.mjs` 调 `dist/cli.js`）；`still --frame` 测试使用隔离的
  `POMCHAT_CACHE_DIR=.tmp/cli/cache`，浏览器复用 `node_modules/.remotion` 托管 Chrome Headless Shell。

## 后果与未决

- agent 的推荐闭环：`schema` → 写/改 `.pomchat` → `validate --json`（修复到 `valid:true`）→ `info --json` →
  `still --frame` 抽帧目检 → `render`。
- `still --frame` 通过 `timeSeconds` 复用现有接口而非给 `renderStill` 加 `frame` 参数，避免改动核心同事的
  `export.ts`；若后续 `renderStill` 原生支持 `frame` 输入，可改为直接传帧号并保留 `requestedFrame` 字段。
- 校验器是手写实现而非通用 JSON Schema 引擎（不新增依赖）；新增工程字段时需同步更新
  `src/schema/constants.ts`、`project-schema.ts`、`validate.ts` 与 `docs/decisions/04`。
- 目前不校验内容/图层时间是否落在 `exportRange` 内（上游允许时间轴超出裁剪范围），也不检查远端 URL 可达性
  （含 Markdown 内联图片的 http(s) URL）；本地 Markdown 图片缺失只记 warning 不阻断渲染。
- 取消只在 `render`/`still` 生效；`still --transparent` 仍未实现（后续单列）。Windows 下 Node 子进程无法通过
  `child.kill('SIGINT')` 投递真实信号（会无条件终止），自动化测试用子进程内 `process.emit('SIGINT')` 模拟控制台
  Ctrl+C 的事件分发；POSIX 测试走真实 `process.kill(pid, 'SIGINT')`。
