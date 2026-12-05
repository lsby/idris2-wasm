# 浏览器集成、LSP 与在线游乐场

## 浏览器运行条件与底层集成

发行包保留 `dist/chez.cjs`、`dist/chez.wasm`、`dist/chez.data`、`dist/lib/` 及 `dist/support/js/`（代码生成用），可部署为静态资源。底层浏览器调用方式见 [packages/core/tests/browser.ts](https://github.com/lsby/idris2-wasm/blob/main/packages/core/tests/browser.ts)：加载工厂 `createChezChecker`，把标准库和源码写入其文件系统，再调用检查器入口。公开的 `check` 函数使用 Node Worker，浏览器集成使用底层工厂。

Chez 运行时使用线程和 `SharedArrayBuffer`，页面需要安全上下文以及以下响应头：

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

浏览器中的同步检查会占用调用线程，应用可将检查放入专用 Worker，并在宿主中设置超时和终止逻辑。

## 浏览器常驻会话

常驻会话也可以在浏览器中使用，入口为 `@lsby/idris2-wasm/browser`，Idris 运行在一个 Web Worker 里：

```js
import { getSession } from '@lsby/idris2-wasm/browser'

let session = getSession({ distUrl: '/assets/idris2-wasm/dist/' }) // 默认为本模块旁边的 ../dist/
await session.setFiles({ 'Main.idr': source })
let { diagnostics } = await session.load('Main.idr')
```

页面必须跨源隔离（响应头 `Cross-Origin-Opener-Policy: same-origin` 与 `Cross-Origin-Embedder-Policy: require-corp`），并且以 JavaScript MIME 类型提供 `.cjs` 文件。工作线程启动时按 `dist/build-info.json` 下载 Wasm 运行时和标准库（约 40 MB，最多 6 个请求并行，网络错误时重试）。`getSession({ onDownloadProgress })` 可以拿到下载进度 `{ loaded, total }`（字节）；启动限时 `startupTimeoutMs`（默认 60 秒）在下载期间只要还有数据到达就重新计时，慢速网络不会因为总时长超限而反复重启。页面打开时可以调用 `session.start()` 提前开始下载，失败时它会拒绝并给出原因。

## 语言服务器（LSP）

包里带一个标准的 LSP 语言服务器，编辑器可以直接接入：

- 打开或修改文件后自动检查并标出错误和警告；洞（`?name`）以提示级诊断显示目标类型和上下文。
- 悬停显示类型和文档（局部变量显示依赖模式匹配收窄后的类型；关键字显示一句说明，`module`/`import` 后的模块名显示模块），跳转到定义（包括随包附带源码的 Prelude 和 base），来自 Idris 的语义高亮。
- 补全：局部变量、可见的全局名字（带类型）、关键字，输入 `.` 时按命名空间补全。
- 代码操作（快速修复）：光标在子句左侧的变量上时拆分情况；在类型声明的名字上时生成定义或补子句；在洞上时表达式搜索填洞、用构造器细化、提取引理、改写为 case/with 块。客户端支持延迟计算（`codeAction/resolve`）时，列表即时返回，选中后才运行 Idris。
- 求值：自定义请求 `idris2/evaluate`，参数 `{ textDocument: { uri }, expression }`，返回 `{ value, type }`（纯文本），在该文档所在模块的上下文里规约表达式。
- 编译：自定义请求 `idris2/compile`，参数 `{ textDocument: { uri } }`，返回 `{ javascript }`：该文档所在模块的 `main` 编译成的浏览器程序。
- 文件操作：`workspace/didCreateFiles` 记下新文件路径的大小写（有的客户端随后发来小写 URI），`workspace/didDeleteFiles` 把文件从工作区去掉并清空它的诊断，导入它的文件随后重新检查。

### Node（任何支持 LSP 的编辑器）

```sh
npx idris2-wasm-lsp --stdio
```

在编辑器中把它配置为 `.idr` 文件的语言服务器即可，例如 Neovim：

```lua
vim.lsp.start({ name = 'idris2-wasm', cmd = { 'npx', 'idris2-wasm-lsp', '--stdio' }, root_dir = vim.fn.getcwd() })
```

服务器启动时读入工作区（`rootUri`）下所有 `.idr` 文件，模块路径相对于工作区根目录。打开的文档以编辑器内容为准，修改支持增量同步。每次修改后（默认停顿 300 毫秒）先检查改动的文件，再检查其余打开的文件，因为它们可能导入了改动的文件。

### 浏览器 LSP

入口为 `@lsby/idris2-wasm/lsp/browser`。服务器运行在当前线程，Idris 运行在它自己的 Web Worker 里，两者通过 `MessagePort` 通信：

```js
import { startBrowserLanguageServer } from '@lsby/idris2-wasm/lsp/browser'

let channel = new MessageChannel()
startBrowserLanguageServer(channel.port1, { rootUri: 'file:///project/', files: { 'Main.idr': source } })
// 把 channel.port2 交给任意 LSP 客户端
```

浏览器里没有磁盘可读，项目文件通过 `files` 传入。需要的页面条件与浏览器常驻会话相同（跨源隔离）。

## 游乐场（Monaco）

[packages/playground](https://github.com/lsby/idris2-wasm/tree/main/packages/playground) 是一个完整的浏览器编辑器：Monaco 内置的 LSP 客户端直接连接上面的浏览器服务器。

在线地址分两个版本：

- [`/main/`](https://lsby.github.io/idris2-wasm/main/)：最新发布的版本（根地址 [lsby.github.io/idris2-wasm](https://lsby.github.io/idris2-wasm/) 跳转到这里）。
- [`/dev/`](https://lsby.github.io/idris2-wasm/dev/)：`dev` 分支最近一次通过 CI 的构建，用于在合并和发布前试用。

状态栏显示当前版本（`main · <版本>` 或 `dev · <提交>`）并可以切换到另一个；两个版本保存的文件互相独立。每个 Release 也附带 `/main/` 同样的站点（`idris2-wasm-playground-<version>.zip`），解压后用任意静态服务器在 `localhost` 打开即可离线使用。GitHub Pages 不能设置响应头，页面首次打开时注册一个 service worker 补上跨源隔离所需的 COOP/COEP 头，然后刷新一次。

本地运行：

```sh
pnpm install
pnpm run build:ts
pnpm run dev:playground
```

示例项目的入口 `Main.idr` 是一个 hello world，其他文件各演示一个主题：`Shapes.idr` 用和类型给几种图形建模，`Proofs.idr` 是归纳证明和依赖类型的例子，`Holes.idr` 演示编辑器的交互功能（悬停查看收窄类型、F12 跨文件及 Prelude 跳转、洞目标类型、Ctrl+. 代码操作、输入补全）。

底部面板和 VS Code 一样可以收起（`Ctrl+J` 或点已选中的标签页），有两个视图：**求值**在当前模块里规约表达式；**运行**按约定把 `Main.idr` 的 `main` 编译成 JavaScript，在单独的 Worker 里执行并显示输出，运行中可以停止。

界面仿照 VS Code：左侧资源管理器（新建、重命名、删除文件，路径即模块名），多标签页（未保存的修改显示 ●，关闭时询问是否保存），`Ctrl+S` 保存、`Ctrl+Alt+S` 全部保存，文件保存在浏览器的 `localStorage` 里，下次打开时恢复，标签页和文件树按诊断标红。关闭标签页使用 `Alt+W`（浏览器不允许网页拦截 `Ctrl+W`）；关闭或刷新整个页面前会弹出确认框。首次打开时显示运行时的下载进度，下载失败时显示原因和重试按钮。
