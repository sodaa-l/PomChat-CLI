# 01 技术栈与 Node-only 取舍

- 状态：已采纳（第一阶段）
- 日期：2026-12-24

## 背景

上游 PomChat 是 Electron + React + Vite 的桌面编辑器，渲染核本身是纯 Remotion（组合 + `@remotion/bundler` +
`@remotion/renderer`）。本项目只保留「给 AI agent 用的无头渲染后端」：普通 Node CLI 读取 `.pomchat` 输出成片/静帧，
不得依赖 Electron、electron-builder、node-pty 或 biliup。

## 决定

1. **运行时**：Node ≥ 24（本机 v24.22.1 / npm 11.19.1），ESM（`"type": "module"`），TypeScript。
2. **依赖固定精确版本**（不用 `^`）：
   - 运行时：`@remotion/bundler@4.0.550`、`@remotion/renderer@4.0.550`、`@remotion/gif@4.0.550`、
     `remotion@4.0.550`、`react@19.2.4`、`react-dom@19.2.4`。
   - 开发：`typescript@5.9.3`、`esbuild@0.28.1`、`@types/node@24.12.0`、`@types/react@19.2.14`、
     `@types/react-dom@19.2.3`。
   - 不引入 `@remotion/cli`（渲染走 API，减少依赖面），不引入 Electron 系、node-pty、biliup、ass-compiler、
     wavesurfer 等编辑器/预览/投稿依赖。
3. **构建方式**：用 esbuild 把 Node 侧入口打成 `dist/cli.js` 与 `dist/worker.js`（`bundle: true`、
   `platform: node`、`format: esm`、`target: node24`、`packages: external`），保留 npm 依赖 external；
   Remotion 组合（TSX）仍由 `@remotion/bundler` 在渲染时直接打包 `src/remotion/Root.tsx`。`bin/pomchat.mjs`
   是薄启动器：检查 `dist/cli.js` 存在后 `import`。
4. **子进程模型**：沿用上游「父进程编排 + `child_process.fork` worker + IPC」结构。worker 是普通 Node 进程，
   `cwd` 固定为包根 `PACKAGE_ROOT`，通过 `process.send` 回传 `progress` / `result` / `error`，取消走 `cancel` 消息。
5. **类型检查**：`tsconfig.json` 为 `noEmit` + `moduleResolution: bundler`，覆盖 `src/**/*.ts(x)`（含移植的
   Remotion 组合），保证组合侧 import 与类型不漂移。`npm run build` 与 `npm run typecheck` 分开。

## 备选方案与放弃原因

- **直接把上游 `remotion-worker.cjs` 原样拿来用**：它用 `requirePackagedModule` 硬编码 Electron 打包路径
  （`process.resourcesPath`、`app.asar`），还依赖 `APP_ROOT` / `VITE_PUBLIC`；与其加一层兼容层，不如用 TS 重写为
  一等模块并保留函数级可追溯性（见决策 03）。
- **CLI 直接跑 TS（tsx / Node 类型剥离）**：多一个运行时依赖或受限于 Node 对 `.tsx` 的支持；esbuild 是
  `@remotion/bundler` 已带的构建工具，固定为直接 devDependency 更简单、启动更快。
- **保留 Electron 依赖仅用于路径解析**：违反「不依赖 Electron」的硬约束，也带来数百 MB 安装体积。
- **使用 `@remotion/cli` 子命令**：难以复用上游的媒体服务器、音频 post-mux、静态帧复用与诊断逻辑。

## 后果

- 安装体积小（实际安装 174 个包，无 electron 条目，`npm ls electron electron-builder node-pty` 为空）。
- 仍需 `npm run build` 才能运行 CLI（`bin/pomchat.mjs` 会给出明确提示）。
- 依赖版本升级需同步检查 `@remotion/*` 四个包版本一致（Remotion 要求同版本）。
- `src/core/paths.ts` 通过「`package.json` + `src/remotion/Root.tsx` 同时存在」定位包根；npm `files` 字段必须
  包含 `bin`、`dist`、`src/remotion`、`src/components`、`src/fontPresets.ts`、`src/utils`。

## 验证

- `npm run build` 通过（`dist/cli.js` 约 74 KB、`dist/worker.js` 约 61 KB）。
- `npm run typecheck` 零错误。
- `package.json` 与 `package-lock.json` 中无 `electron` / `electron-builder` / `node-pty`。
