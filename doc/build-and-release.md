# 源码构建、测试与发布流程

## 从源码构建

构建要求 x86-64 或 arm64（aarch64）Linux，或 WSL、Node.js 22+、pnpm 9+、Git、Python 3、GCC、GNU Make、`curl`、`patch`、GMP 和 zlib 开发包。在 Ubuntu 上：

```sh
sudo apt-get update
sudo apt-get install --yes build-essential git python3 curl patch libgmp-dev zlib1g-dev
pnpm install --frozen-lockfile --ignore-scripts
export AXIOM_BUILD_ROOT=/tmp/idris2-wasm-build
pnpm run build:all
pnpm run check
pnpm test
pnpm --filter @lsby/idris2-wasm exec playwright install --with-deps chromium
pnpm run test:browser
pnpm run test:playground
(cd packages/core && pnpm pack --pack-destination ../../release)
```

构建脚本按 `uname -m` 选择原生 Chez 宿主：x86-64 用 `ta6le`，arm64 用 `tarm64le`。宿主只用于自举 Idris 和交叉编译，生成的 Wasm 产物与宿主架构无关。构建脚本从固定提交获取源码，编译带线程的原生 Chez，再 bootstrap Idris 并生成检查器 Scheme 源码，随后交叉编译为 `tpb32l` 启动文件，最终链接到 Wasm。构建目录放在 Linux 文件系统中。Windows 用户可在 PowerShell 中运行 Node 接口，源码构建则通过 WSL 执行。首次源码构建需要较长时间；运行已有发行包无需执行这些构建步骤。

详细命令与环境变量见 [packages/core/scripts/README.md](https://github.com/lsby/idris2-wasm/blob/main/packages/core/scripts/README.md)。构建产物在 `packages/core/dist/`，包含运行资源、Prelude/Base TTC、许可证和来源清单；`dist/native/`、`dist/buffer/` 供测试使用，不装入发行包。

## 检查器入口与实现说明

检查器入口位于 [packages/core/checker/Checker.idr](https://github.com/lsby/idris2-wasm/blob/main/packages/core/checker/Checker.idr)。一次性检查调用官方 `Idris.ModTree.buildDeps`；常驻模式用同一模块的公开函数（`getBuildMods`、`buildMods`、`ProcessIdr.process`）组合加载流程，省去 `buildDeps` 成功后把入口 TTC 连同全部导入重新读回的步骤，检查结果相同。Idris 本身的源码未作任何修改。构建细节和 Chez 的 FFI 修补代码见 [packages/core/scripts/README.md](https://github.com/lsby/idris2-wasm/blob/main/packages/core/scripts/README.md)。

## 原生检查器

`packages/core/scripts/build-native-checker.sh` 用原生 Chez 编译同一份 `Checker.idr`，输出到 `dist/chez-native/<机器类型>/`，供 Node 的原生会话使用（见 [Node.js API](node-api.md#原生-chez-会话createnativesession)）。它需要一套与 `versions.sh` 固定提交完全相同的原生工具链。`fetch-native-toolchain.sh` 下载由同一提交构建的 [portable-idris2](https://github.com/one-click-run/portable-idris2) Core 包（链接 glibc 2.28），核对 `versions.sh` 固定的 SHA-256 与包内来源清单中的两个提交：

```sh
bash packages/core/scripts/fetch-native-toolchain.sh /tmp/native-toolchain
AXIOM_NATIVE_IDRIS_PREFIX=/tmp/native-toolchain/idris2 \
AXIOM_NATIVE_CHEZ_HOME=/tmp/native-toolchain/chez \
bash packages/core/scripts/build-native-checker.sh
pnpm --filter @lsby/idris2-wasm test:native
node packages/core/tools/pack-native.mjs release   # 打成平台包 @lsby/idris2-wasm-native-<平台>
```

脚本核对 Chez 的修订号、Idris 的版本与源码提交，让 Idris 的 chez-sep 后端只生成每个模块的 Scheme 源码，再用与 Wasm 构建相同的 `optimize-level 2` 编译并逐个核对产物（chez-sep 自带的编译固定使用不安全的 `optimize-level 3`，且不检查结果）。产物连同 Chez 运行时与启动文件写入目标目录，`build-info.json` 记录提交与每个文件的 SHA-256。CI 在 Linux x64、Linux arm64 与 Windows x64 上各做一遍（Windows 在 Git Bash 中运行同一套脚本，工具链是 portable-idris2 的 Windows 包），并随版本发布三个平台包；macOS 暂时没有原生构建，使用 Wasm 会话。

## 测试覆盖

- **语言与边界测试**：向量长度、等式、语法、全函数检查、中文与 emoji 长度、大整数、整数边界、内嵌 NUL、Unicode 字符转换，以及原生 Chez 编译引理的导入。
- **缓冲区与接口测试**：独立 C 缓冲区测试验证文件读写的返回值、非零偏移与输出字节；Node 接口测试验证路径校验、限时和并发隔离。
- **常驻会话测试**：覆盖多模块增量加载、依赖错误定位、文件删除、重启恢复、请求排队与超时，悬停、跳转定义、洞和语义高亮查询，交互式编辑、补全和求值。
- **原生会话测试**（`pnpm run test:native`，需要先生成原生运行时）：逐例对照原生与 Wasm 会话对全部语言案例及运行时语义案例（字符串长度、整数位宽与回绕）的结论，核对运行时文件被改动时拒绝启动，验证运行时与模块路径含中文和空格时照常检查，并用原生会话运行完整的常驻会话测试。
- **LSP 测试**：以子进程运行 `idris2-wasm-lsp --stdio`，用官方 JSON-RPC 客户端验证诊断、增量同步、悬停、跳转、语义高亮、代码操作和补全，包括非 ASCII 行的 UTF-16 位置换算。
- **浏览器与游乐场测试**：浏览器测试通过本地服务执行相同的语言案例，并通过 `browser` 入口验证常驻会话（含超过通道容量的分块传输），阻止外部请求；Monaco 端到端测试（`pnpm run test:playground`）在 Chromium 中经内置 LSP 客户端验证诊断、悬停、跨文件及标准库源码跳转、语义高亮、延迟代码操作和补全。

## CI 与版本发布

`dev`、`main` 的推送和指向 `main` 的 PR 会从固定源码构建，执行类型检查、Node 与 Chromium 测试（包括游乐场），并生成 npm 安装包和游乐场站点。测试报告和安装包保存在 Actions artifacts 中。

- **`dev`**：检查通过后上传开发版游乐场，随后部署到 `/dev/`，和版本号无关。版本号不能低于已发布的最高版本，写错了在 `dev` 上就会失败。
- **原生检查器**：`build` 之后，`native` 任务在 Linux x64、Linux arm64 与 Windows x64 运行器上下载固定的工具链，编译原生检查器，与 Wasm 逐例对照并用原生会话跑完整的会话测试，再打成平台包，与主包一起安装测试。
- **`main`**：每次推送都必须带一个新版本：`packages/core/package.json` 的版本要比已有的 `v*` 标签都新，否则 CI 一开始就失败。检查通过后创建 `v<version>` 标签和 GitHub Release，附件为 npm 包 `lsby-idris2-wasm-<version>.tgz`、三个原生平台包 `lsby-idris2-wasm-native-{linux-x64,linux-arm64,win32-x64}-<version>.tgz`、游乐场 `idris2-wasm-playground-<version>.zip` 和二者的 `SHA256SUMS`，随后把这个 zip 部署到 `/main/`。重跑已发布版本的工作流（标签指向同一提交）时不算重复，保留已有的 Release。指向 `main` 的 PR 也做同样的版本检查。

Release 创建之后，`publish-npm` 任务通过 npm 的 OIDC Trusted Publishing 发布已校验的包：先发布三个原生平台包，再发布 `@lsby/idris2-wasm`，npm 上已有的版本跳过。Trusted Publishing 按包在 npmjs.com 上配置，只能给已经存在的包配置，所以新增的包第一次要用 `npm publish` 手动发布，再在 npmjs.com 上把这个仓库的 `ci.yml` 与 `npm-release` 环境登记为它的受信任发布者。

部署由单独的工作流 [.github/workflows/pages.yml](https://github.com/lsby/idris2-wasm/blob/main/.github/workflows/pages.yml) 完成：CI 在 `main` 或 `dev` 上通过后，它取最新正式 Release 的游乐场作为 `/main/`，拼成整个站点再部署，因为 Pages 每次部署都整体替换。`/dev/` 只在有更新的 `dev` 构建时替换，否则从线上站点的 `preview-builds/` 原样取回上次部署存下的 zip 并核对 sha256，所以 `dev` 构建 artifact 过期也不影响。任何下载或校验出错都让部署失败，线上站点保持原样。游乐场的运行时放在 `idris2-wasm/<version>/`（开发版是 `idris2-wasm/dev-<提交>/`）下，更新后浏览器不会把缓存里的旧运行时配给新页面。

例如更新补丁版本：

```sh
npm version patch --no-git-tag-version --prefix packages/core
git add packages/core/package.json
git commit -m "Release next patch version"
git push origin main
```

上游源码版本固定在 `packages/core/scripts/versions.sh`；升级上游时需要同步相关入口和标准库路径并重新完成测试。

## 离线备份与许可证

- **离线构建**：独立的冻结备份与断网恢复流程见 [packages/core/offline/README.md](https://github.com/lsby/idris2-wasm/blob/main/packages/core/offline/README.md)，该流程仅支持 x86-64；正常构建继续使用官方来源。
- **许可证**：适配层和构建脚本使用 MIT 许可证；上游组件的许可证见 [THIRD_PARTY_NOTICES.md](https://github.com/lsby/idris2-wasm/blob/main/THIRD_PARTY_NOTICES.md) 及发行包的 `dist/licenses/`。
