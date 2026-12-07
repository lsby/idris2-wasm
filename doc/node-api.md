# Node.js API 与常驻会话

## 安装

从本仓库的 [Releases](https://github.com/lsby/idris2-wasm/releases) 下载 `.tgz`，使用 Node.js 22 或更新版本：

```sh
npm install ./lsby-idris2-wasm-0.2.1.tgz
```

## 一次性检查（`check`）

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

`accepted` 遵循 Idris 原有检查行为，包含洞和 `believe_me` 的代码可以通过。需要全函数检查时，在 Idris 源码中使用 `%default total`。

### 结构化诊断

结果中的 `diagnostics` 是诊断数组，检查通过且无警告时为空：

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

## 常驻会话（`getSession`）

`check` 每次都新建实例；编辑器这类反复检查的场景适合使用常驻会话。Idris 实例只启动一次，文件改动后重新加载即可，未改动的依赖模块直接复用上次的编译结果：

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

### 编辑器查询

会话提供编辑器需要的查询。位置的行列从 1 开始，列按 Unicode 码点计（与诊断一致）；查询前如果文件不是当前加载的模块或已改动，会先自动加载：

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

### 交互式编辑与补全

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

### 求值

与在 Idris REPL 里输入一个表达式相同：在模块的上下文里检查并规约，返回结果和类型。模块里的名字（包括未导出的）和它导入的名字都可以用。只做编译期规约，不执行 IO：

```js
let { value, type } = await session.evaluate('Main.idr', 'joinV [1, 2] [3]')
// value.text: '[1, 2, 3]'，type.text: 'Vect 3 Integer'（都是 RichText）
```

表达式不能通过解析或类型检查时 Promise 拒绝，消息来自 Idris。不终止的规约会触发会话的限时，实例被丢弃后自动重启。

### 编译

与 REPL 的 `:compile` 相同：把模块的 `main` 用 Idris 官方 JavaScript 后端（浏览器 FFI）编译成完整的程序。文件会先重新加载，必须没有错误并定义 `main : IO ()`。库只生成代码，运行由调用方决定；`putStr` 等输出经 `console.log`：

```js
let javascript = await session.compile('Main.idr')
new Function('console', javascript)({ log: (text) => output.append(text) })
```

有错误或缺少 `main` 时 Promise 拒绝，消息来自 Idris。

## 原生 Chez 会话（`createNativeSession`）

在 Node.js 中，同一份检查器还可以跑在原生 Chez 上：Idris 与 Chez 的提交、`Checker.idr` 和标准库 TTC 都与 Wasm 版本相同，只是检查器作为子进程以机器码执行，不经过 pb 字节码解释，因此快一个数量级。会话接口与 `getSession` 返回的 `IdrisSession` 完全相同：

原生运行时按平台发布成单独的 npm 包，版本与本包相同：`@lsby/idris2-wasm-native-linux-x64`、`@lsby/idris2-wasm-native-linux-arm64`（glibc 2.28 及以上）与 `@lsby/idris2-wasm-native-win32-x64`（路径含中文等非 ASCII 字符时需要 Windows 10 1903 及以上：随包的 `scheme.exe` 以清单声明 UTF-8 代码页，Idris 支持库的目录操作才能正确处理这些路径）。macOS 暂时没有原生构建。把当前平台的包列为可选依赖，解析它的 `package.json`，把旁边的 `runtime` 目录交给会话：

```js
import { createRequire } from 'node:module'
import path from 'node:path'
import { getSession } from '@lsby/idris2-wasm'
import { createNativeSession, nativeRuntimePackage } from '@lsby/idris2-wasm/node/native-session'

function nativeRuntimeDirectory() {
  let name = nativeRuntimePackage() // 当前平台没有原生构建时为 null
  if (name === null) return null
  try {
    return path.join(path.dirname(createRequire(import.meta.url).resolve(`${name}/package.json`)), 'runtime')
  } catch {
    return null // 平台包没有安装
  }
}

let runtimeDirectory = nativeRuntimeDirectory()
let session = runtimeDirectory === null ? getSession() : createNativeSession({ runtimeDirectory })
```

平台包由使用方解析：在 pnpm 的严格布局下，本包看不到自己没有声明的依赖。

- 从源码构建时，`scripts/build-native-checker.sh` 把运行时写到本包的 `dist/chez-native/<机器类型>/`，`findNativeRuntime()` 返回它，`createNativeSession()` 不传目录时使用它。
- 启动前核对运行时：机器类型与当前平台一致，平台包版本与本包相同，Idris 与 Chez 的提交与 Wasm 运行时相同，每个文件的 SHA-256 与 `build-info.json` 一致。任何一项不符都抛出错误，不会改用 Wasm；是否回退由调用方决定。
- 源文件写在每个实例独立的临时目录中，实例重启或会话关闭时删除；标准库直接引用包内的 TTC。
- 检查器运行时的原语决定证明中的计算结果（字符串按码点计长、`Int` 为 64 位、`BitsN` 按位宽回绕）。原生 Chez 与 Wasm 中的 Chez 是同一实现，`pnpm run test:native` 逐例对照两者对全部语言案例的结论。
