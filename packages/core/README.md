# idris2-wasm

将 Idris 2 官方文件检查流程编译到 WebAssembly，通过 Chez Scheme 的便携字节码运行。Node.js 接口接收 Idris 源文件，返回检查结果和诊断；运行时与标准库随包提供，不需要本机安装 Idris 或 Chez。

在线试用：[lsby.github.io/idris2-wasm](https://lsby.github.io/idris2-wasm/)，一个完全在浏览器里运行的 Idris 编辑器（检查、悬停、跳转、代码操作、补全、求值和运行）。

当前版本使用 Idris 2 **0.8.0**、Chez Scheme **10.4.1** 和 Emscripten **4.0.22**。精确源码提交和产物摘要记录在发行包的 `dist/build-info.json`。

## 安装与使用

从本仓库的 [Releases](https://github.com/lsby/idris2-wasm/releases) 下载 `.tgz`，使用 Node.js 22 或更新版本：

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
console.log(result.stdout)
```

把类型改为 `Vect 3 Integer`，结果为 `accepted: false`、`exitCode: 1`，`stdout` 中包含 Idris 的错误说明。接口支持多个虚拟文件，入口路径通过 `entry` 指定，Idris 模块名应与文件路径对应。

每次调用在独立的 Node Worker 中创建检查器，结果包含 `accepted`、`exitCode`、`stdout`、`stderr`。初始化异常、运行时故障和超时会使 Promise 拒绝。默认限时 30 秒，可通过 `timeoutMs` 调整；路径必须是安全的相对路径。额外预编译库可以通过 `libraries` 提供，键为相对于虚拟 `/lib` 的 TTC 路径，值为 `Uint8Array`；TTC 必须与随包的 Idris 版本及 Chez 语义一致。

### 结构化诊断

结果中的 `diagnostics` 是错误数组，检查通过时为空：

```js
let result = await check({ entry: 'Example.idr', files: { 'Example.idr': '...' } })
for (let d of result.diagnostics) {
  // d.phase: 'check' | 'codegen'；d.severity: 'error' | 'warning'
  // d.location: { file, line, column, endLine, endColumn } 或 null，行列从 1 开始、结束位置不含
  // d.message: Idris 错误说明，不含源码摘录
  console.log(d.location?.file, d.location?.line, d.message)
}
```

`file` 是 `files` 中的虚拟路径，依赖模块中的错误会指向对应文件。警告（遮蔽全局名字、不可达子句、弃用等）以 `severity: 'warning'` 的诊断给出，不影响 `accepted`。`stdout` 仍保留 Idris 的可读输出（含源码摘录和警告）。

### 生成 JavaScript

设置 `emit` 后，检查通过时会把入口模块的 `main` 编译为 JavaScript，放在 `result.javascript`：

```js
let result = await check({
  entry: 'Main.idr',
  files: { 'Main.idr': 'module Main\nmain : IO ()\nmain = putStrLn "hi"\n' },
  emit: 'javascript', // 或 'node'
})
// result.javascript 是可直接运行的完整程序
```

`javascript` 使用 Idris 官方 JavaScript 后端（浏览器 FFI），`node` 使用 Node 后端（Node FFI，开头带 shebang）。入口模块缺少 `main` 或代码生成出错时，`accepted` 为 `false`，诊断的 `phase` 为 `codegen`。库本身只生成代码，不执行；运行方式见 [packages/examples/src/emit-javascript.js](https://github.com/lsby/idris2-wasm/blob/main/packages/examples/src/emit-javascript.js)。

### 常驻会话

`check` 每次都新建实例；编辑器这类反复检查的场景用常驻会话。Idris 实例只启动一次，文件改动后重新加载即可，未改动的依赖模块直接复用上次的编译结果：

```js
import { getSession } from '@lsby/idris2-wasm'

let session = getSession() // 全局单例，第一次请求时启动
await session.setFiles({ 'Main.idr': source, 'Lib/Helper.idr': helper })
let { diagnostics, output } = await session.load('Main.idr')
// 改文件后再次 load；removeFiles 删除文件；restart 重启实例；dispose 关闭
```

- `diagnostics` 与 `check` 的结构化诊断相同，`output` 是本次加载的 Idris 可读输出。
- 请求按调用顺序逐个执行。单个请求默认限时 30 秒（`getSession({ timeoutMs })`，只在第一次调用时生效）；超时后实例被丢弃，下一个请求自动重启并恢复已写入的文件。
- 会话空闲时不阻止 Node 进程退出。
- 本机测量（arm64）：只导入 prelude 的模块每次加载约 0.4 秒，导入 `Data.Vect` 约 0.6 秒；同样的检查用 `check` 约 2.7 秒。

示例见 [packages/examples/src/session.js](https://github.com/lsby/idris2-wasm/blob/main/packages/examples/src/session.js)。

会话还提供编辑器需要的查询。位置的行列从 1 开始，列按 Unicode 码点计（与诊断一致）；查询前如果文件不是当前加载的模块或已改动，会先自动加载：

```js
let hover = await session.typeAt('Main.idr', { line: 7, column: 18 })
// { name: 'Data.Vect.(++)', range, local: false, type: RichText, docs: RichText | null }
let targets = await session.definition('Main.idr', { line: 7, column: 18 }) // [{ name, location, librarySource }]
let holes = await session.holes('Main.idr')         // [{ name, location, type, context: [{ name, type, multiplicity, implicit }] }]
let tokens = await session.highlight('Main.idr')    // [{ range, kind: 'type' | 'function' | 'bound' | ..., name }]
```

- `RichText` 是 Idris 排版后的文本加语义区间：`{ text, spans: [{ start, end, kind, name? }] }`，`start`/`end` 是 `text` 的字符串下标，`kind` 为 `type`、`constructor`、`function`、`bound`、`keyword`、`hole`、`pragma`，可以据此着色或做成可点击的名字。
- 悬停局部变量时 `local` 为 `true`，类型取自该位置的上下文：同名局部变量遮蔽全局定义，依赖模式匹配后显示收窄并归约后的类型（如 `pick True x` 中 `x : Nat`），归约前的形式（`if True then Nat else String`）放在 `unreduced`。全局名字附带文档注释（去掉了缩进）。类型签名里的绑定名（`(b : Bool) -> ...` 中的 `b`）和原始类型（`String : Type`）也有结果。
- 项目文件里的定义，`location` 是声明中名字本身的范围。Prelude 和 base 的定义 `location.file` 为 `null`，`librarySource` 给出发行包里对应源码的路径（相对 `dist/`，如 `src/prelude-0.8.0/Prelude/Show.idr`），`location` 是该文件中的声明范围。
- 语义高亮来自 Idris 自身的检查结果，能区分类型、构造器、函数和绑定变量。
- 加载后查询本身只需几毫秒。

示例见 [packages/examples/src/session-queries.js](https://github.com/lsby/idris2-wasm/blob/main/packages/examples/src/session-queries.js)。

#### 交互式编辑与补全

Idris 的交互式编辑（与 Emacs/Vim 插件、IDE 模式使用的是同一套）以对源码的修改返回，不写回文件，由调用方决定是否应用：

```js
let edits = await session.caseSplit('Main.idr', { line: 7, column: 6 })  // 光标在模式变量上
// [{ range: { line, column, endLine, endColumn }, newText: 'area (Circle dbl) = ...\narea (Rect ...' }]
await session.addClause('Main.idr', position)                 // 光标在类型声明的名字上
await session.generateDefinition('Main.idr', position, 3)     // 最多 3 个候选，每个候选是一组修改
await session.searchExpression('Main.idr', holePosition, 3)   // 光标在 ?洞 上
await session.intro('Main.idr', holePosition)                 // 用构造器细化洞，每个候选一组修改
await session.makeLemma('Main.idr', holePosition)             // 把洞提成顶层引理（两处修改）
await session.makeCase('Main.idr', holePosition)              // 或 makeWith
let items = await session.complete('Main.idr', position)
// [{ label: 'Shape', name: 'Main.Shape', kind: 'type' | 'function' | 'constructor' | 'local', type: 'Type' }]
```

- Idris 做不到时（例如光标处的变量不能拆分）Promise 拒绝，消息来自 Idris。
- 补全给出当前声明里光标之前的局部变量，以及对当前模块可见的全局名字；支持带命名空间的前缀，如 `Vect.le`。补全使用最近一次加载的状态，不会因为正在输入的未完成代码而重新检查。

#### 求值

与在 Idris REPL 里输入一个表达式相同：在模块的上下文里检查并规约，返回结果和类型。模块里的名字（包括未导出的）和它导入的名字都可以用。只做编译期规约，不执行 IO：

```js
let { value, type } = await session.evaluate('Main.idr', 'joinV [1, 2] [3]')
// value.text: '[1, 2, 3]'，type.text: 'Vect 3 Integer'（都是 RichText）
```

表达式不能通过解析或类型检查时 Promise 拒绝，消息来自 Idris。不终止的规约会触发会话的限时，实例被丢弃后自动重启。

#### 编译

与 REPL 的 `:compile` 相同：把模块的 `main` 用 Idris 官方 JavaScript 后端（浏览器 FFI）编译成完整的程序。文件会先重新加载，必须没有错误并定义 `main : IO ()`。库只生成代码，运行由调用方决定；`putStr` 等输出经 `console.log`：

```js
let javascript = await session.compile('Main.idr')
new Function('console', javascript)({ log: (text) => output.append(text) })
```

有错误或缺少 `main` 时 Promise 拒绝，消息来自 Idris。
`accepted` 遵循 Idris 原有检查行为，包含洞和 `believe_me` 的代码可以通过。需要全函数检查时，在 Idris 源码中使用 `%default total`。

## 浏览器

发行包保留 `dist/chez.cjs`、`dist/chez.wasm`、`dist/chez.data`、`dist/lib/` 及 `dist/support/js/`（代码生成用），可部署为静态资源。浏览器调用方式见 [tests/browser.ts](https://github.com/lsby/idris2-wasm/blob/main/tests/browser.ts)：加载工厂 `createChezChecker`，把标准库和源码写入其文件系统，再调用检查器入口。公开的 `check` 函数使用 Node Worker，浏览器集成使用底层工厂。

Chez 运行时使用线程和 `SharedArrayBuffer`，页面需要安全上下文以及以下响应头：

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

浏览器中的同步检查会占用调用线程，应用可将检查放入专用 Worker，并在宿主中设置超时和终止逻辑。

常驻会话也可以在浏览器中使用，入口为 `@lsby/idris2-wasm/browser`，Idris 运行在一个 Web Worker 里：

```js
import { getSession } from '@lsby/idris2-wasm/browser'

let session = getSession({ distUrl: '/assets/idris2-wasm/dist/' }) // 默认为本模块旁边的 ../dist/
await session.setFiles({ 'Main.idr': source })
let { diagnostics } = await session.load('Main.idr')
```

页面必须跨源隔离（响应头 `Cross-Origin-Opener-Policy: same-origin` 与 `Cross-Origin-Embedder-Policy: require-corp`），并且以 JavaScript MIME 类型提供 `.cjs` 文件。工作线程启动时按 `dist/build-info.json` 下载 Wasm 运行时和标准库（约 40 MB，最多 6 个请求并行，网络错误时重试）。`getSession({ onDownloadProgress })` 可以拿到下载进度 `{ loaded, total }`（字节）；启动限时 `startupTimeoutMs`（默认 60 秒）在下载期间只要还有数据到达就重新计时，慢速网络不会因为总时长超限而反复重启。页面打开时可以调用 `session.start()` 提前开始下载，失败时它会拒绝并给出原因。

## 语言服务器（LSP）

包里带一个标准的 LSP 语言服务器，编辑器可以直接接入，得到和装插件类似的体验：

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

### 浏览器

入口为 `@lsby/idris2-wasm/lsp/browser`。服务器运行在当前线程，Idris 运行在它自己的 Web Worker 里，两者通过 `MessagePort` 说 LSP：

```js
import { startBrowserLanguageServer } from '@lsby/idris2-wasm/lsp/browser'

let channel = new MessageChannel()
startBrowserLanguageServer(channel.port1, { rootUri: 'file:///project/', files: { 'Main.idr': source } })
// 把 channel.port2 交给任意 LSP 客户端
```

浏览器里没有磁盘可读，项目文件通过 `files` 传入。需要的页面条件与上文的常驻会话相同（跨源隔离）。

### 游乐场（Monaco）

[packages/playground](https://github.com/lsby/idris2-wasm/tree/main/packages/playground) 是一个完整的浏览器编辑器：Monaco 内置的 LSP 客户端直接连接上面的浏览器服务器。在线地址分两个版本：[`/main/`](https://lsby.github.io/idris2-wasm/main/) 是最新发布的版本（根地址 [lsby.github.io/idris2-wasm](https://lsby.github.io/idris2-wasm/) 跳转到这里），[`/dev/`](https://lsby.github.io/idris2-wasm/dev/) 是 dev 分支最近一次通过 CI 的构建，用来在合并和发布前试用。状态栏显示当前版本（`main · <版本>` 或 `dev · <提交>`）并可以切换到另一个；两个版本保存的文件互相独立。每个 Release 也附带 `/main/` 同样的站点（`idris2-wasm-playground-<version>.zip`），解压后用任意静态服务器在 `localhost` 打开即可离线使用。GitHub Pages 不能设置响应头，页面首次打开时注册一个 service worker 补上跨源隔离所需的 COOP/COEP 头，然后刷新一次。本地运行：

```sh
pnpm install
pnpm run build:ts
pnpm run dev:playground
```

示例项目的入口 `Main.idr` 只有一个 hello world，其他文件各演示一个主题：`Shapes.idr` 用和类型给几种图形建模，`Proofs.idr` 是几个归纳证明和依赖类型的例子，`Holes.idr` 演示编辑器的交互功能——把鼠标放到依赖模式匹配收窄的变量上看类型，按 F12 跨文件跳转或跳进 Prelude 源码，看洞的目标类型，改出类型错误，按 Ctrl+. 拆分情况、自动填洞或生成定义，以及输入时的补全。

底部面板和 VS Code 一样可以收起（Ctrl+J，或点已选中的标签页），有两个视图：**求值**在当前模块里规约表达式；**运行**按约定把 `Main.idr` 的 `main` 编译成 JavaScript，在单独的 Worker 里执行并显示输出，运行中可以停止。暂时没有配置文件，入口固定是 `Main.idr`。

界面仿照 VS Code：左侧资源管理器（新建、重命名、删除文件，路径即模块名），多标签页（未保存的修改显示 ●，关闭时询问是否保存），Ctrl+S 保存、Ctrl+Alt+S 全部保存，文件保存在浏览器的 localStorage 里，下次打开时恢复，标签页和文件树按诊断标红。浏览器不允许网页拦截 Ctrl+W，所以关闭标签页用 Alt+W；关闭或刷新整个页面前会弹出确认框。首次打开时显示运行时的下载进度，下载失败时显示原因和重试按钮。

## 从源码构建

构建要求 x86-64 或 arm64（aarch64）Linux，或 WSL、Node.js 22+、pnpm 9+、Git、Python 3、GCC、GNU Make、`curl`、`patch`、GMP 和 zlib 开发包。在 Ubuntu 上：

```sh
sudo apt-get update
sudo apt-get install --yes build-essential git python3 curl patch libgmp-dev zlib1g-dev
pnpm install --frozen-lockfile --ignore-scripts
export AXIOM_BUILD_ROOT=/tmp/idris2-wasm-build
pnpm run build
pnpm run check
pnpm test
pnpm --filter @lsby/idris2-wasm exec playwright install --with-deps chromium
pnpm run test:browser
pnpm run test:playground
(cd packages/core && pnpm pack --pack-destination ../../release)
```

构建脚本按 `uname -m` 选择原生 Chez 宿主：x86-64 用 `ta6le`，arm64 用 `tarm64le`。宿主只用于自举 Idris 和交叉编译，生成的 Wasm 产物与宿主架构无关。构建脚本从固定提交获取源码，编译带线程的原生 Chez，再 bootstrap Idris 并生成检查器 Scheme 源码，随后交叉编译为 `tpb32l` 启动文件，最终链接到 Wasm。构建目录放在 Linux 文件系统中。Windows 用户可在 PowerShell 中运行 Node 接口，源码构建则通过 WSL 执行。首次源码构建需要较长时间；运行已有发行包无需执行这些构建步骤。

详细命令与环境变量见 [scripts/README.md](https://github.com/lsby/idris2-wasm/blob/main/packages/core/scripts/README.md)。构建产物在 `packages/core/dist/`，包含运行资源、Prelude/Base TTC、许可证和来源清单；`dist/native/`、`dist/buffer/` 供测试使用，不装入发行包。

## 测试

测试包含向量长度、等式、语法、全函数检查、中文与 emoji 长度、大整数、整数边界、内嵌 NUL、Unicode 字符转换，以及原生 Chez 编译引理的导入。独立 C 缓冲区测试验证文件读写的返回值、非零偏移与输出字节；Node 接口还检查路径、限时和并发隔离。常驻会话测试覆盖多模块增量加载、依赖错误定位、文件删除、重启恢复、请求排队与超时，悬停、跳转定义、洞和语义高亮查询，交互式编辑、补全和求值。LSP 测试以子进程运行 `idris2-wasm-lsp --stdio`，用官方 JSON-RPC 客户端验证诊断、增量同步、悬停、跳转、语义高亮、代码操作和补全，包括非 ASCII 行的 UTF-16 位置换算。浏览器测试通过本地服务执行相同的语言案例，并通过 browser 入口验证常驻会话（含超过通道容量的分块传输），阻止外部请求。Monaco 演示的端到端测试（`pnpm run test:playground`）在 Chromium 中经 Monaco 内置 LSP 客户端验证诊断、悬停、跨文件跳转和跳转到标准库源码、语义高亮、代码操作（延迟计算）和补全。

检查器入口位于 [checker/Checker.idr](https://github.com/lsby/idris2-wasm/blob/main/packages/core/checker/Checker.idr)。一次性检查调用官方 `Idris.ModTree.buildDeps`；常驻模式用同一模块的公开函数（`getBuildMods`、`buildMods`、`ProcessIdr.process`）组合加载流程，省去 `buildDeps` 成功后把入口 TTC 连同全部导入重新读回的步骤，检查结果相同。Idris 本身的源码未作任何修改。构建细节和 Chez 的 FFI 修补代码见 [构建说明](https://github.com/lsby/idris2-wasm/blob/main/packages/core/scripts/README.md)。

## CI 与版本发布

`dev`、`main` 的推送和指向 `main` 的 PR 会从固定源码构建，执行类型检查、Node 与 Chromium 测试（包括游乐场），并生成 npm 安装包和游乐场站点。测试报告和安装包保存在 Actions artifacts 中。

- `dev`：检查通过后上传开发版游乐场，随后部署到 `/dev/`，和版本号无关。版本号不能低于已发布的最高版本，写错了在 `dev` 上就会失败。
- `main`：每次推送都必须带一个新版本：`packages/core/package.json` 的版本要比已有的 `v*` 标签都新，否则 CI 一开始就失败，避免改了代码却悄悄没有发布。检查通过后创建 `v<version>` 标签和 GitHub Release，附件为 npm 包 `lsby-idris2-wasm-<version>.tgz`、游乐场 `idris2-wasm-playground-<version>.zip` 和二者的 `SHA256SUMS`，随后把这个 zip 部署到 `/main/`。重跑已发布版本的工作流（标签指向同一提交）时不算重复，保留已有的 Release。指向 `main` 的 PR 也做同样的版本检查。

部署由单独的工作流 [pages.yml](https://github.com/lsby/idris2-wasm/blob/main/.github/workflows/pages.yml) 完成：CI 在 `main` 或 `dev` 上通过后，它取最新正式 Release 的游乐场作为 `/main/`，拼成整个站点再部署，因为 Pages 每次部署都整体替换。`/dev/` 只在有更新的 `dev` 构建时替换，否则从线上站点的 `preview-builds/` 原样取回上次部署存下的 zip 并核对 sha256，所以 `dev` 构建 artifact 过期也不影响。任何下载或校验出错都让部署失败，线上站点保持原样。也可以手动运行它重新部署。游乐场的运行时放在 `idris2-wasm/<version>/`（开发版是 `idris2-wasm/dev-<提交>/`）下，更新后浏览器不会把缓存里的旧运行时配给新页面。

例如更新补丁版本：

```sh
npm version patch --no-git-tag-version --prefix packages/core
git add packages/core/package.json
git commit -m "Release next patch version"
git push origin main
```

此流程发布到 GitHub Releases。上游源码版本固定在 `scripts/versions.sh`；升级上游时需要同步相关入口和标准库路径并重新完成测试。

适配层和构建脚本使用 MIT 许可证；上游组件的许可证见 [THIRD_PARTY_NOTICES.md](https://github.com/lsby/idris2-wasm/blob/main/THIRD_PARTY_NOTICES.md) 及发行包的 `dist/licenses/`。

独立的冻结备份与断网恢复流程见 [offline/README.md](https://github.com/lsby/idris2-wasm/blob/main/offline/README.md)，该流程仍只支持 x86-64。正常构建继续使用官方来源。
