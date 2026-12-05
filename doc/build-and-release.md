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

## 测试覆盖

- **语言与边界测试**：向量长度、等式、语法、全函数检查、中文与 emoji 长度、大整数、整数边界、内嵌 NUL、Unicode 字符转换，以及原生 Chez 编译引理的导入。
- **缓冲区与接口测试**：独立 C 缓冲区测试验证文件读写的返回值、非零偏移与输出字节；Node 接口测试验证路径校验、限时和并发隔离。
- **常驻会话测试**：覆盖多模块增量加载、依赖错误定位、文件删除、重启恢复、请求排队与超时，悬停、跳转定义、洞和语义高亮查询，交互式编辑、补全和求值。
- **LSP 测试**：以子进程运行 `idris2-wasm-lsp --stdio`，用官方 JSON-RPC 客户端验证诊断、增量同步、悬停、跳转、语义高亮、代码操作和补全，包括非 ASCII 行的 UTF-16 位置换算。
- **浏览器与游乐场测试**：浏览器测试通过本地服务执行相同的语言案例，并通过 `browser` 入口验证常驻会话（含超过通道容量的分块传输），阻止外部请求；Monaco 端到端测试（`pnpm run test:playground`）在 Chromium 中经内置 LSP 客户端验证诊断、悬停、跨文件及标准库源码跳转、语义高亮、延迟代码操作和补全。

## CI 与版本发布

`dev`、`main` 的推送和指向 `main` 的 PR 会从固定源码构建，执行类型检查、Node 与 Chromium 测试（包括游乐场），并生成 npm 安装包和游乐场站点。测试报告和安装包保存在 Actions artifacts 中。

- **`dev`**：检查通过后上传开发版游乐场，随后部署到 `/dev/`，和版本号无关。版本号不能低于已发布的最高版本，写错了在 `dev` 上就会失败。
- **`main`**：每次推送都必须带一个新版本：`packages/core/package.json` 的版本要比已有的 `v*` 标签都新，否则 CI 一开始就失败。检查通过后创建 `v<version>` 标签和 GitHub Release，附件为 npm 包 `lsby-idris2-wasm-<version>.tgz`、游乐场 `idris2-wasm-playground-<version>.zip` 和二者的 `SHA256SUMS`，随后把这个 zip 部署到 `/main/`。重跑已发布版本的工作流（标签指向同一提交）时不算重复，保留已有的 Release。指向 `main` 的 PR 也做同样的版本检查。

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
