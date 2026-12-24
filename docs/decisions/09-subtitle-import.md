# 09 字幕导入与从字幕生成工程（import-subs / from-subs）

- 状态：已采纳（第二阶段补齐）
- 日期：2026-12-24
- 相关：决策 04（工程 JSON 与资源路径）、07（CLI/Schema 契约）、`src/cli/subtitles.ts`、`src/cli/subtitle-commands.ts`、`src/core/validate.ts`、`src/core/init.ts`

## 背景

渲染链路只认 `.pomchat` 的 `content[]`；`assPath` / `subtitleFormat` 只是上游元数据，CLI 没有字幕解析器。用户
只给 `.ass` / `.srt` / `.lrc`（以及可选音频）时，agent 只能凭空手写整个工程 JSON：字段多、时间格式易错、说话人
映射繁琐。本决策补齐「字幕文件 → content[] → 可渲染工程」的零依赖路径：

```text
pomchat import-subs <project.pomchat> <subtitle.ass|.srt|.lrc> [options]
pomchat from-subs <subtitle.ass|.srt|.lrc> [-o <dir-or-file>] [options]
```

**依赖决定**：不新增 npm 依赖，不引入 `ass-compiler` 等包；ASS/SRT/LRC 解析器手写在 `src/cli/subtitles.ts`。
音频时长探测复用现有 `src/core/binaries.ts` 的 `resolveFfprobeBinary` + `getFfmpegProbeJson`（只调用导出 API，
不改渲染管线）。没有下载任何外部资源。

## 命令 1：`pomchat import-subs`

```text
pomchat import-subs <project.pomchat> <subtitle.ass|.srt|.lrc>
  [--replace] [--speaker <name>] [--offset <sec>] [--tail <sec>] [--json]
```

- 解析字幕并写入工程的 `content[]`（每项 `{start, end, speaker, type:"text", text, visible:true, clearBubblesBefore:false}`，
  按 `start,end` 升序），同时把新说话人合并进 `speakers`；**其他工程字段保持原样**（不改 `exportRange`、`assPath`、
  `subtitleFormat`、已有 speaker 样式）。
- 工程已有非空 `content[]` 时默认拒绝：`CLI_CONTENT_EXISTS`（退出 1），文件不变；`--replace` 才覆盖 `content[]`
  （`speakers` 仍做合并，不删除已有说话人）。`content` 缺失/空数组允许直接导入。
- `--speaker <name>`：SRT/LRC 指定单一说话人名（缺省 `Speaker A`）；ASS 强制所有行使用该说话人（忽略 Name/Style）。
- `--offset <sec>`：秒数（可负），整体平移所有时间；非法/空值 → `CLI_USAGE`（退出 2）。
- `--tail <sec>`：LRC 最后一条持续时长（默认 3s，必须 > 0；ASS/SRT 忽略）。
- `--json` 输出（成功退出 0，即使写入后 `valid:false`，校验问题在 `errors`/`valid` 中）：

```jsonc
{
  "ok": true, "command": "import-subs",
  "project": "D:\\...\\project.pomchat", "subtitle": "D:\\...\\subs.ass", "format": "ass",
  "imported": 4,                       // 写入的 content 条数
  "speakers": ["Alice", "CommentStyle"], // 本次 content 引用到的 speaker id（首次出现顺序）
  "speakersAdded": ["Alice", "CommentStyle"], // 新增到工程 speakers 的 id
  "durationSeconds": 3.9,              // 导入内容最大 end（毫秒精度）
  "replaced": true,                    // 是否覆盖了原有非空 content
  "exportRange": { "start": 0, "end": 6 }, // 原工程 exportRange（无法解析时为 null）
  "warnings": [{ "code": "SUBS_CONTENT_BEYOND_EXPORT_RANGE", "path": "exportRange", "message": "..." }],
  "valid": true, "errors": [], "summary": { /* validate summary，含 errorCount/warningCount/时长 */ }
}
```

- `warnings` = 字幕解析警告 + 若导入内容超出原 `exportRange.end` 的
  `SUBS_CONTENT_BEYOND_EXPORT_RANGE`（`path: "exportRange"`）+ 写入后 `validate` 的 warnings。
- 人类可读模式打印导入条数、说话人、时长、校验状态与警告/错误。

## 命令 2：`pomchat from-subs`

```text
pomchat from-subs <subtitle.ass|.srt|.lrc>
  [-o <dir-or-file>] [--audio <path>] [--title <name>] [--name <name>]
  [--speaker <name>] [--offset <sec>] [--tail <sec>] [--force|--replace] [--json]
```

- **目标/标题**：复用 `init` 的目标解析（`resolveInitTarget`）。省略 `-o` → `./pomchat-project/project.pomchat`；
  非 `.pomchat`/`.json` 结尾 → 目录模式 `<dir>/project.pomchat`；`.pomchat`/`.json` 结尾 → 文件模式。
  `--title`（`--name` 为别名）设 `projectTitle`；缺省取目标目录名或文件名（去扩展名）。
- **模板**：复用 `init` 的模板骨架（`buildProjectTemplate`）：30fps / 1280x720、默认 `chatLayout`、空背景、
  `exportFormat: mp4`、`exportQuality: balance`、`exportHardware: auto`、`exportParallelSegments: false` 等全部
  导出字段；`subtitleFormat` 写入实际格式（`ass|srt|lrc`），`assPath` 留空串；`speakers`/`content` 由字幕生成
  （不保留 init 的占位 A/B）。
- **音频**：`--audio <path>` 复用 `init` 的 `installAudioAsset`：源不存在 → `PROJECT_NOT_FOUND`（退出 1，不写
  工程）；复制到 `<projectDir>/assets/<basename>` 并写 `audioPath: "assets/<basename>"`；同名资产已存在且无
  `--force` → `CLI_TARGET_EXISTS`（不写工程）。不传 `--audio` → `audioPath: ""`，`nextSteps` 提示补音频。
- **防覆盖**：目标工程文件已存在且无 `--force`/`--replace` → `CLI_TARGET_EXISTS`（退出 1，文件不变）；目标路径
  是目录 → `CLI_INVALID_OPTION`（退出 1）。`--replace` 是 `--force` 的别名。
- **exportRange 算法**（毫秒精度，避免 ULP）：

  ```text
  subtitleEnd = max(content[].end)
  end = ceilMs( max(subtitleEnd + 0.2, audioDuration ?? 0) )
  exportRange = { start: 0, end }
  ceilMs(x) = Math.ceil(x * 1000 - 1e-6) / 1000   // 2.4+0.2 的浮点噪声不会进位到 2.601
  ```

  即字幕末尾留 0.2s 小余量；若探测到音频更长则以音频时长为准（向上取整到毫秒）。音频时长探测顺序：
  `format.duration` → audio stream 的 `duration` 最大值 → 任意 stream `duration` 最大值；ffprobe 不可用或探测
  失败时记 warning `SUBS_AUDIO_DURATION_UNKNOWN`（`path: "audioPath"`）并退回 `subtitleEnd + 0.2`，不阻断生成。
- 生成后自动执行 `validate`；正常必为 `valid:true`。`--json` 输出：

```jsonc
{
  "ok": true, "command": "from-subs",
  "project": "D:\\...\\project.pomchat", "projectPath": "D:\\...\\project.pomchat", // 同值，兼容两种命名
  "title": "my-video", "subtitle": "D:\\...\\short.srt", "format": "srt",
  "audio": { "path": "assets/voice.m4a", "source": "D:\\...\\voice.m4a", "copied": true }, // 或 null
  "created": ["D:\\...\\project.pomchat", "D:\\...\\assets\\voice.m4a"],
  "imported": 1, "speakers": ["A"], "speakersAdded": ["A"],
  "durationSeconds": 0.6,                 // 字幕内容最大 end
  "exportRange": { "start": 0, "end": 0.8 },
  "valid": true, "errors": [],
  "warnings": [{ "code": "SUBS_AUDIO_DURATION_UNKNOWN", "path": "audioPath", "message": "..." }],
  "summary": { /* validate summary：durationInFrames/durationSeconds 为 exportRange 对应值 */ },
  "nextSteps": ["Validate: node bin/pomchat.mjs validate ...", "Inspect: ...", "Preview a frame: ...", "Render: ..."]
}
```

- 人类可读模式打印创建路径、标题/字幕、导入条数、exportRange、说话人、音频、校验状态、警告与下一步。
- 退出码：成功且 `valid` → 0；`valid:false` → 1；字幕/工程/目标运行错误 → 1；用法错误（不支持扩展名、空
  `--title`/`--speaker`/`--offset`/`--tail`/`-o` 等）→ 2 `CLI_USAGE`。

## 解析规则

通用：文件按 UTF-8 读取（去 BOM）；时间统一为秒并四舍五入到 3 位小数（毫秒精度）；输出 `content[]` 保持
`start,end` 升序；文本去除首尾空白但保留内部换行与 Markdown 语法（`**bold**` 等原样保留）；所有被丢弃的条目
都产生结构化 warning（`{code,path,message}`，`path` 形如 `ass line 12`、`srt block 3`、`lrc line 5`）。

### ASS / SSA（`.ass`）

- 必须有 `[Events]` 段和段内 `Format:` 行（至少含 `Start`、`End`、`Text` 列），否则 `SUBS_INVALID_FORMAT`。
  `Format:` 按列名索引（`Style`/`Name` 可选）；`Dialogue:` 按 Format 列数拆逗号，最后一段 Text 可含逗号。
- 忽略 `Comment:`、`;` 注释行及其他段；时间格式 `H:MM:SS.cc`（或 `.mmm`/无小数），分钟/秒须 <60。
- 文本清理：去掉 `{...}` 覆盖标签（含 `\b`/`\i`/`\an` 等）；`\N` 与 `\n` → 换行，`\h` → 空格；保留 Markdown。
- 说话人标签：优先 `Name`；但 `Name` 为空、`Default`/`Default Speaker`（忽略大小写）或纯数字时视为不可用，
  退回 `Style`（含 `Default`）；`Style` 也为空则 `Speaker A`。同一标签映射到同一 speaker；`--speaker` 强制覆盖。
- 单条格式坏/时间非法 → warning `SUBS_SKIPPED_INVALID_CUE` 并跳过；`end <= start` → `SUBS_SKIPPED_INVALID_TIME`。

### SRT（`.srt`）

- 空行分块；块内包含 `-->` 的行是时间行（其前可有序号，其后为正文行），正文多行以 `\n` 合并。
- 时间 `hh:mm:ss,mmm --> hh:mm:ss,mmm`，秒/分钟须 <60；毫秒分隔符 `,` 或 `.` 均接受；行尾位置参数忽略。
- 文本清理：去掉 ASS 覆盖块 `{...}`；`<br>` → 换行；去掉 `<i>/<b>/<u>/<s>/<font ...>` 标签；保留 Markdown。
- 无说话人概念：全部归属单一说话人（默认标签 `Speaker A`，`--speaker <name>` 覆盖）。块内无 `-->` 时 warning
  `SUBS_SKIPPED_INVALID_CUE` 跳过；整个文件没有任何 `-->` 或无可解析时间 → `SUBS_INVALID_FORMAT`；解析到
  时间但全部被丢弃/空文本 → `SUBS_EMPTY`。

### LRC（`.lrc`）

- 行首时间标签 `[mm:ss]`、`[mm:ss.xx]`、`[mm:ss.xxx]`（也接受 `:` 作小数分隔符），可连续多个标签；同一行多个
  标签展开为多条同文本 cue。`[ti:]`/`[ar:]`/`[al:]`/`[by:]`/`[offset:]` 等元数据行忽略。增强 LRC 词标签
  `<mm:ss.xx>` 从文本中去除。无时间标签的非元数据行 warning 跳过。
- 无结束时间：按 `start` 升序的**唯一开始时间**作为区间边界；每条 end = 下一个不同 start；最后一条
  end = 最后 start + `--tail`（默认 3s）。同一 start 的多行（如原文+译文）合并为一条，文本以 `\n` 连接并去除
  重复行；因此不会产生零长度区间。
- 无任何时间标签时：仅元数据 → `SUBS_EMPTY`；其它 → `SUBS_INVALID_FORMAT`。说话人同 SRT（`--speaker` / 默认
  `Speaker A`）。

### 时间平移与异常条目

- `--offset` 对所有 `start,end` 同时平移后取毫秒：`end <= 0` 丢弃（`SUBS_SKIPPED_INVALID_TIME`）；
  `start < 0` 夹到 0 并 warning `SUBS_TIME_CLAMPED`；`end <= start` 丢弃（`SUBS_SKIPPED_INVALID_TIME`）；清理后
  文本为空丢弃（`SUBS_SKIPPED_EMPTY_TEXT`）。若最终无任何可用条目 → `SUBS_EMPTY`（退出 1）。

## 说话人映射与默认值

1. 输入标签按 `trim()` 后比较；同一文件内相同标签（忽略大小写）共用一个 speaker。
2. 与工程已有 `speakers` 合并时复用顺序：精确 `id` → 精确 `name` → 忽略大小写 `name` → 忽略大小写 `id`；命中
   则复用已有 `id`，不改动已有说话人的任何字段/样式。
3. 新说话人 `id` 分配：标签匹配 `^[A-Za-z][A-Za-z0-9_-]{0,23}$` 且未占用 → 直接用标签；`Speaker X` 形式且 `X`
   未占用 → `X`（如 `Speaker A` → `A`）；否则依次找未占用的 `S1`、`S2`…
4. 新说话人对象只写 `{ name, side, type:"speaker", showAvatar:true }`，**不写 style**——渲染时由组合/上游
   `DEFAULT_BUBBLE_STYLE` 兜底，避免把一份过时样式固化进工程。`side` 按新增顺序交替：第 1 个新说话人
   `left`、第 2 个 `right`、第 3 个 `left`…（与已有说话人数量无关）。
5. 默认值：`from-subs` 使用 init 模板默认 30fps / 1280x720（不提供尺寸/fps 覆盖）；新建工程 `projectId`
   `pomchat-project`；`speakers` 键顺序保持已有在前、新增按首次出现追加。

## validate 的引导

在不破坏既有「空 content 合法」兼容（QA 验收依赖）的前提下：

| 条件 | 级别/码 | 行为 |
| --- | --- | --- |
| `content[]` 为空且 `assPath` 非空 | error `PROJECT_SUBTITLES_NOT_IMPORTED`（`path:"content"`） | 退出 1；消息给出 `pomchat import-subs <project.pomchat> <subtitle>` 与 `pomchat from-subs <subtitle>` 命令 |
| `content` 字段缺失且 `assPath` 非空或存在字幕文件 | error `PROJECT_MISSING_FIELD`（`path:"content"`） | 原错误消息后追加同样的 import-subs/from-subs 引导 |
| `content[]` 为空、`assPath` 为空，但工程目录顶层存在 `.ass/.srt/.lrc` 文件 | warning `PROJECT_SUBTITLE_FILE_PRESENT`（`path:"content"`） | 退出 0（valid 仍为 true）；消息列出前 3 个字幕文件名并引导导入 |
| `content[]` 为空且既无 `assPath` 也无字幕文件 | 不报 | 保持既有行为（valid，0 error/warning） |

- 只知道 `projectDir`（不要求 `.pomchat` 文件名），扫描仅限工程目录顶层普通文件、不递归、不读内容。
- 字幕非空（导入/生成后）时不触发任何引导；`validate` 仍不检查 content 时间是否落在 `exportRange` 内。

## 错误 / 警告码与退出码

| 码 | 级别 / 退出码 | 含义 |
| --- | --- | --- |
| `CLI_USAGE` | usage / 2 | 不支持的扩展名（`.ass`/`.srt`/`.lrc` 以外）、缺参数、空/非法 `--speaker`/`--offset`/`--tail`/`-o`/`--title`/`--audio` |
| `SUBS_NOT_FOUND` | error / 1 | 字幕文件不存在/不可读 |
| `SUBS_EMPTY` | error / 1 | 空文件、无可用 cue（全部被丢弃/无正文/仅 LRC 元数据） |
| `SUBS_INVALID_FORMAT` | error / 1 | 格式错误：ASS 缺 `[Events]`/`Format`、SRT 无 `-->` 或无合法时间、LRC 无时间标签（且非纯元数据） |
| `CLI_CONTENT_EXISTS` | error / 1 | `import-subs` 目标工程已有非空 `content[]` 且未传 `--replace` |
| `CLI_TARGET_EXISTS` | error / 1 | `from-subs` 目标工程文件或同名音频资产已存在且未 `--force`/`--replace` |
| `CLI_INVALID_OPTION` | error / 1 | `from-subs` 目标路径是目录等运行期目标错误（与 init 一致） |
| `PROJECT_NOT_FOUND` / `PROJECT_INVALID_JSON` / `PROJECT_INVALID_SHAPE` | error / 1 | 工程文件问题或 `--audio` 源文件不存在 |
| `PROJECT_INVALID_TYPE` | error / 1 | 已有工程 `content`/`speakers` 类型不是数组/对象，无法导入 |
| `PROJECT_SUBTITLES_NOT_IMPORTED` | error / 1 | 见上表（validate） |
| `SUBS_CONTENT_BEYOND_EXPORT_RANGE` | warning | `import-subs` 导入内容 end 超出原 `exportRange.end` |
| `SUBS_AUDIO_DURATION_UNKNOWN` | warning | `from-subs --audio` 探测时长失败，回退字幕 end + 0.2s |
| `SUBS_SKIPPED_INVALID_CUE` | warning | 单条格式/时间/块无效被跳过 |
| `SUBS_SKIPPED_INVALID_TIME` | warning | `end <= start` 或平移后 `end <= 0` 被跳过 |
| `SUBS_SKIPPED_EMPTY_TEXT` | warning | 清理后文本为空被跳过 |
| `SUBS_TIME_CLAMPED` | warning | `--offset` 后 `start < 0` 夹到 0 |
| `PROJECT_SUBTITLE_FILE_PRESENT` | warning | 见上表（validate） |

## 限制（明确不做）

- **只保留文本、时间、说话人**：ASS 的样式/字号/颜色/定位/特效/动画/绘图/Drawing 模式/karaoke 标签不保留；
  SRT 的富文本标签被剥离；LRC 仅按行时间生成区间，不支持逐字高亮。
- 只支持 `.ass` / `.srt` / `.lrc`（`.ssa` 未单独放行，`.vtt` 等报 `CLI_USAGE`）；仅 UTF-8（不支持 UTF-16 自动转码）。
- ASS 的 `Comment:`、`;` 注释行忽略；多个 `[Events]` 段/多个 `Format:` 取最后出现的 Format；同一 `Dialogue` 缺列
  或时间非法只跳过并 warning。
- 文本不做 HTML 实体解码，Markdown 原文保留；`{\...}` 覆盖块在所有格式中被去掉。
- `from-subs` 固定 init 模板尺寸/帧率（1280x720 / 30fps），不提供 `--fps/--width/--height` 覆盖；需要自定义时
  生成后编辑工程 JSON 再 `validate`。`--audio` 仅复制文件并探测时长，不解码/裁剪音频内容。
- 音频探测失败不阻断生成（warning）；远程 URL 音频不在 `--audio` 支持范围（按本地路径校验存在性）。
- `validate` 的目录字幕提示只看工程目录顶层 `.ass/.srt/.lrc`，不解析字幕内容，也不检查 `assPath` 是否真实存在
  （`assPath` 本身不是渲染数据源）。

## 测试与实测证据

- `fixtures/subs/`：`multi.ass`（Comment 忽略、`{\b}` 标签、`\N`、`\h`、Name 数字/Default 回退 Style、重复
  speaker）、`multiline.srt`（多行、逗号/点毫秒、`<i>` 标签）、`sample.lrc`（元数据、多标签同行、同 start
  双语合并）、`short.srt`（真实渲染用 0.6s）、`inverted.srt`、`bad.srt`、`bad.ass`、`empty.srt`。
- `npm test`（`scripts/test-cli.mjs`）新增 7 项（总 35 项）：ASS 导入/说话人合并/`--replace` 防覆盖、SRT 多行/
  `--speaker`/`--offset`/默认 id `A`、LRC 区间/多标签/同时间合并/`--tail`/中文说话人 `S1`/`--offset` 夹 0、
  错误码与用法错误、`from-subs` 模板/音频复制/时长探测/防覆盖/文件目标/坏音频 warning、validate 引导、以及
  `from-subs → validate → info → still --frame 12 → render --range 0-0.4` 真实出图/出片。
- 独立 QA 验收 `node scripts/qa-acceptance.mjs` 复跑仍为 **41 PASS / 0 FAIL / 0 KNOWN**（空 content 兼容未被破坏）。
- 本机（Windows x64 / Node 24.22.1）实测：`from-subs fixtures/subs/short.srt -o .tmp/... --json` 约 0.4s，
  exportRange `{0,0.8}`、24 帧；`still --frame 12` 约 2–6s；`render --range 0-0.4 --hardware cpu` 约 4–6s。
