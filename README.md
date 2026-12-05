# idris2-wasm

将 Idris 2 官方类型检查与代码生成流程编译到 WebAssembly，通过线程化 Chez Scheme 的便携字节码（`tpb32l`）在 Node.js 与浏览器中直接运行。运行时与标准库（Prelude / Base）随包提供，不需要本机安装 Idris 或 Chez。

在线试用：[lsby.github.io/idris2-wasm](https://lsby.github.io/idris2-wasm/) —— 一个完全在浏览器中运行的 Idris 编辑器（检查、悬停、跳转、代码操作、补全、求值与运行）。

当前上游版本：Idris 2 **0.8.0**、Chez Scheme **10.4.1**、Emscripten **4.0.22**（精确提交与产物摘要见发行包的 `dist/build-info.json`）。

## 为什么要这样做

- **零本机环境依赖**：传统使用 Idris 2 需要安装原生编译器、Chez Scheme 与系统工具链；编译为 Wasm 后，只需 Node.js 22+ 或支持跨源隔离的现代浏览器即可开箱运行，且不同平台行为一致。
- **保持官方语义、不魔改上游**：检查器入口 [Checker.idr](packages/core/checker/Checker.idr) 直接组合 Idris 2 官方公开模块（`Idris.ModTree`、`ProcessIdr` 等），不修改 Idris 源码，类型检查、全函数检查、交互式编辑与 JavaScript 代码生成均与官方编译器一致。
- **兼顾批处理与实时交互**：同时提供一次性检查（`check`）与基于 Worker + `SharedArrayBuffer` 通道的常驻会话（`getSession`）；常驻模式支持增量加载与毫秒级编辑器查询，可直接驱动 Node 端与浏览器端的标准 LSP 语言服务器。

## 快速开始

从 [Releases](https://github.com/lsby/idris2-wasm/releases) 下载 `.tgz`（需要 Node.js 22+）：

```sh
npm install ./lsby-idris2-wasm-0.1.0.tgz
```

```js
import { check } from '@lsby/idris2-wasm'

let result = await check({
  entry: 'Example.idr',
  files: {
    'Example.idr': `module Example
import Data.Vect

value : Vect 2 Integer
value = [1, 2]
`,
  },
})

console.log(result.accepted) // true
```

更多用法见 [packages/examples](packages/examples/src)。

## 详细文档

- [Node.js API 与常驻会话](doc/node-api.md)：`check`、结构化诊断、生成 JavaScript、`getSession` 增量加载、编辑器查询、交互式编辑、求值与编译。
- [浏览器集成、LSP 与在线游乐场](doc/browser-and-lsp.md)：跨源隔离要求、浏览器常驻会话、Node/浏览器 LSP 接入与 Monaco 游乐场说明。
- [源码构建、测试与发布流程](doc/build-and-release.md)：Linux/WSL 源码构建、检查器实现细节、测试覆盖、CI/Release 流程与离线备份。

## 许可证

适配层与构建脚本采用 MIT 许可证；上游组件许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 及发行包的 `dist/licenses/`。
