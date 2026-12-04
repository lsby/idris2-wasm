# 源码构建

构建需要 x86-64 或 arm64（aarch64）Linux，或 WSL、Bash、Git、Python 3、GNU Make、GCC、`patch`、GMP 和 zlib 开发文件。Ubuntu 可安装 `build-essential git python3 curl patch libgmp-dev zlib1g-dev`。项目目录可位于 Windows，构建目录需要位于 Linux 文件系统，路径避免空格。建议至少 6 GiB 可用内存：Idris 自举在编译器进程仍驻留时调用 Chez 编译整个程序，内存不足会被系统终止（日志中为 `Chez exited with return code 137`）。

在仓库根目录执行：

```bash
bash scripts/build.sh
```

`setup-sources.sh` 下载 `versions.sh` 固定的 Chez Scheme 和 Idris 源码及 Chez 子模块。如果未设置 `EMSDK`，同时安装并激活 Emscripten 4.0.22。设置 `EMSDK` 可以复用同版本工具链。`AXIOM_BUILD_ROOT` 默认 `/tmp/idris2-wasm-build`；更换源码版本或工具链时使用新目录。`AXIOM_JOBS` 默认 4。

本地已有同版本 Git 仓库时，可设置 `AXIOM_SOURCE_CACHE`，其下需要 `ChezScheme/`（含子模块）和 `Idris2/`。脚本从这些 Git 对象建立干净工作副本，并核对固定提交；CI 默认从上游下载。这个选项也适用于 WSL 无法直连 GitHub 的环境。Emsdk 仓库同样固定为 `15915cad554b707837024dc2758b6a1c5b94b036`，使用自备 `EMSDK` 时也会校验此提交及 `emcc` 版本。

构建会先生成 Chez 的原生线程宿主（[host-machine.sh](./host-machine.sh) 按架构选择：x86-64 为 `ta6le`，arm64 为 `tarm64le`），再由这个宿主生成 `tpb32l` 交叉编译器与启动文件。`build-idris.sh` 使用原生宿主自举 Idris、安装官方编译器 API，编译 [Checker.idr](../checker/Checker.idr)，并生成检查器与缓冲区测试的 Chez 字节码。生成的 Scheme 主体保持原样，包装层负责命令行参数和静态 C 支持函数注册。

`build-threaded.sh` 在源码副本中应用 [0x38 FFI 补丁](./pb-ffi-0x38.patch)，以 Emscripten 线程模式构建 Idris C 支持库、zlib 和 Chez。`link-threaded.sh` 将运行时与启动文件链接成 `chez.cjs`、`chez.wasm`、`chez.data`，然后 `assemble-dist.py` 收集标准库、JavaScript 代码生成支持文件、原生引理、许可证和 SHA-256 来源记录。

输出目录默认为 `dist/`，可以设置 `AXIOM_DIST_DIR` 指向新目录。组装时要求输出目录尚不存在，以免将旧资源和新资源混合。输出中的 `lib/` 包含 Prelude 与 Base 的 TTC，`native/NativeLemma.ttc` 和 `buffer/` 供测试使用。构建日志保存在 `AXIOM_BUILD_ROOT`。

## 快速验证检查器改动（原生解释运行）

修改 `checker/Checker.idr` 后，完整重建要把检查器交叉编译成 `tpb32l` 启动文件，再链接到 Wasm。交叉编译一次需要 3GB 以上内存，耗时也长。只想验证检查器的逻辑（命令的输入输出）时，可以跳过这两步：用原生 Chez 的**解释模式**直接加载 Idris 生成的 `checker.ss`。不做编译，内存占用小，一次修改到看到结果只要几分钟。

前提是已经完整构建过一次，`AXIOM_BUILD_ROOT` 里有原生 Chez、原生 `idris2` 和标准库。源文件放在工作目录里：

```sh
printf '(1 (:load "P.idr"))\n(2 (:type-at "P.idr" 4 2))\n(3 (:eval "P.idr" "f [1, 2]"))\n' \
  | bash scripts/native-run.sh serve /path/to/work
bash scripts/native-run.sh check /path/to/work Main.idr            # 一次性检查
bash scripts/native-run.sh check /path/to/work Main.idr node out.js # 检查并生成代码
```

输出与 Wasm 版本相同：`AXIOM_READY`、`AXIOM_RESPONSE {...}`、`AXIOM_DIAGNOSTIC {...}` 和 Idris 的可读输出。请求格式见 `checker/Checker.idr` 开头的协议说明。生成的中间文件在 `$AXIOM_BUILD_ROOT/native-run/`，不影响完整构建用的 `idris-program/`。

与 Wasm 版本的差别：

- 运行的是同一份 Idris 代码，但在原生 Chez 上解释执行，不经过 pb 字节码和 Emscripten。所以它验证的是检查器的逻辑，不能代替 Wasm 上的测试（`pnpm test`、浏览器测试）。FFI、线程、内存限制方面的问题只会在 Wasm 上出现。
- 解释执行比编译后慢，加载一个模块大约要几秒到十几秒，足够验证功能。
- 代码生成的输出目录被换成了 `$AXIOM_BUILD_ROOT/native-run/out/`，因为 Wasm 版本写的是虚拟文件系统里的 `/out`。
- Idris 把 TTC 写在工作目录的 `build/` 里并在下次复用，未改动的模块不会重新检查，也就不会再报它的警告。Wasm 版本的一次性检查每次都从空的虚拟文件系统开始；要得到相同的结果，先删掉 `build/`。

## 独立缓冲区测试

完整构建已生成 `dist/buffer/`。如果需要重新生成，先设置与主构建相同的 `AXIOM_BUILD_ROOT` 和 `EMSDK`，在仓库根目录执行（arm64 上把命令中的 `ta6le` 换成 `tarm64le`）：

```bash
scripts_dir="$PWD/scripts"
(
  cd "$AXIOM_BUILD_ROOT/idris-program"
  "$AXIOM_BUILD_ROOT/chez/native-ta6le/bin/ta6le/scheme" -q \
    --script "$scripts_dir/compile-threaded.ss" \
    "$AXIOM_BUILD_ROOT/chez/xc-tpb32l/s/xpatch" "$scripts_dir/ffi-buffer.ss" ffi-buffer
)
bash scripts/link-threaded.sh ffi-buffer runtime-buffer
```

该测试检查 C 缓冲区读写的返回值、非零偏移和最终文件字节，覆盖 0x38 补丁涉及的参数组合。

## 离线输入归档与恢复

已有一次成功构建和完整安装的 SDK 时，可生成独立的离线输入：

```bash
python3 scripts/prepare-offline-inputs.py /path/to/successful-build /path/to/emsdk /tmp/offline-inputs
```

输出包含 `sources.tar.gz`、`emsdk.tar.gz`、`manifest.json`、`sdk-files.json` 与 `SHA256SUMS`。源归档从固定 Git 对象建立干净工作副本，包含 Chez 的上游 PB 启动文件和全部子模块。SDK 归档包含已安装的编译工具、Node.js、sysroot 和系统库缓存。清单记录源码版本、归档摘要、SDK 文件摘要和符号链接。

SDK 激活脚本会清除外部 `EM_CONFIG` 和 `EM_CACHE`。离线副本追加了一段恢复专用路径的包装，原文件保存在 `emsdk_env.upstream.sh`，差异保存在 `emsdk_env.offline.patch`，原始及修改后的 SHA-256 写入清单。日常构建继续使用官方 SDK 与 `build.sh`。

将归档及两份 JSON 清单放到同一目录，解包后使用全新构建目录：

```bash
mkdir -p /work/inputs
tar --no-same-owner -xzf /path/to/sources.tar.gz -C /work/inputs
tar --no-same-owner -xzf /path/to/emsdk.tar.gz -C /work/inputs
cp /path/to/manifest.json /path/to/sdk-files.json /work/inputs/
ln -s /path/to/sources.tar.gz /work/inputs/sources.tar.gz
ln -s /path/to/emsdk.tar.gz /work/inputs/emsdk.tar.gz
AXIOM_DIST_DIR=/work/dist bash scripts/build-offline.sh /work/inputs /work/build
```

恢复驱动先检查摘要、Git 对象和源码工作副本，再把系统库缓存复制到新构建目录并生成适配当前路径的配置。输入目录可以只读。离线环境仍需预装系统构建依赖，npm 依赖及浏览器测试所需浏览器需要另行准备。网络隔离由运行环境设置。
