# ADR-0004：构建形态：host 与 shared 逐模块不压缩 + client 单 bundle + 懒加载 chunk

- 状态：Accepted（2026-10-18，迁移自现有实现）
- 相关：`build.mjs`、`tsconfig.build.json`、`src/shared/`、`src/client/mermaid-chunk.ts`
- 后续：ADR-0025 按同一形态加了第二个懒加载 chunk（编辑器 `lib/client.editor.js`）

## Context

两半的运行环境不同，对产物的要求也相反。

host 跑在 DSH 进程里，经 typert 暴露 RPC。**typert 靠方法参数名做参数校验**：它读取函数签名的形参名来校验入参，任何重命名都会静默破坏 wire 契约。所以 host 产物不能压缩、不能改名、不能 bundle 成一块——否则堆栈也会落在一个巨大的匿名文件里。

client 跑在浏览器里，由 loader 按 `window.__ModuleLoader__.load({ id, factory })` 装载，平台模块（react / react-dom / `@deepseek-ai/*`）由宿主提供。这里体积和加载速度重要，压缩与打包是正收益。

`src/shared/` 放 host 与 client 都要用的纯模块（无 Node、platform 或任一半的依赖）。它不是第三半，只是被两半各自引入的共享代码，因此沿用 host 的逐模块形态，以可解析的 ESM 文件随包发布。

另有一个特例：mermaid 是唯一非平台运行时依赖（宿主不提供，平台组件也没有 mermaid 钩子），它体积巨大，绝大多数会话根本用不到。

## Decision

- host 与 shared：`tsc -p tsconfig.build.json` 出 `lib/host/*.d.ts` 与 `lib/shared/*.d.ts`；esbuild 把 `src/host/*.ts` 与纯 `src/shared/*.ts` **逐文件**转译成 `lib/host/*.js`、`lib/shared/*.js`（`bundle: false`，与 `src/host/`、`src/shared/` 一一对应），`minify: false`、`sourcemap: false`。平台包保持裸 import，由安装端解析。
- client：esbuild 把 `src/client/index.ts` 打成单个 `lib/client.js`（cjs，包进 `__ModuleLoader__.load({ id, factory })`），平台模块 external，**可 minify**。
- 懒加载 chunk：`src/client/mermaid-chunk.ts` 单独打成 `lib/client.mermaid.js`，注册 `chunk: "client.mermaid.js"`，由 `/plugins` 路由按需下发。**主 bundle 里只允许一个引用点**（`MermaidFigure.tsx` 的 `require.async('./client.mermaid.js')`），mermaid 绝不进主 bundle；文件名必须匹配平台的 `client.<name>.js` 规则，且随 `lib/` 提交。
- 类型声明覆盖 host 与 shared 纯模块：client 是 bundle，不对外暴露类型面。

## Consequences

- host 与 shared 的堆栈直接落在出问题的模块上，审查可以逐文件对照 `src/host/`、`src/shared/`；typert 的参数名校验不受构建影响。
- 代价：host 与 shared 产物文件数 = 对应源文件数（`lib/host`、`lib/shared` 各一对 js + d.ts），`lib/` 的 diff 噪声大；新增源码层或子目录时需同步 `build.mjs`、`tsconfig.build.json` 与 `package.json.files` 的白名单，否则不会产出或不会打包。
- mermaid chunk 让主 bundle 保持轻量，但把 5.3 MB 放进版本库与 npm 包（安装包从 133 KB 涨到 1.6 MB）；首次渲染图表时才有一次额外请求，失败回退代码块。
- client 无 sourcemap，线上堆栈不可读——这是当前已知的运维缺口。

> 2026-12-29 注：DSH 官方要求客户端插件不导入任何 Harness Client 包（`@deepseek-ai/*`）。本 ADR 的「平台模块（react / react-dom / `@deepseek-ai/*`）由宿主提供、client 构建平台模块 external」已按此更新：`build.mjs` 的 client external 只剩 `react`、`react/jsx-runtime`、`react-dom`、`react-dom/client`；host 与 shared 的裸 import 仍留给 DSH 安装解析。平台 UI 控件改由插件自研（`src/client/ui/`），客户端不得以模块方式导入 `@deepseek-ai/*`，由类型与架构门禁拒绝。其余构建形态决策不变。
