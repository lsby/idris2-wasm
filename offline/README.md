# 离线恢复测试

日常构建仍从官方来源获取固定版本。本目录用于验证冻结备份能在 Linux x86-64 上独立恢复，不参与默认 CI 的依赖下载。

恢复归档包含完整 Docker 镜像、源码与 SDK 归档、项目源码归档、版本清单、SHA-256 及测试记录。镜像中预装系统构建工具、Node、npm 离线缓存和 Chromium，源码与 SDK 在测试启动时解压到新目录。

归档下载：[离线工具链](https://github.com/lsby/idris2-wasm/releases/tag/toolchain-backup-2026-12-03)。

## 从归档运行

使用支持 Linux x86-64 容器的 Docker 主机，建议为 Docker 虚拟机分配 8 GiB 内存。先核对 `SHA256SUMS`，再加载镜像并启动全新容器。镜像 tag 与实际文件名以归档中的恢复清单为准：

```sh
sha256sum --check SHA256SUMS
docker load --input environment.tar.gz
docker run --name idris2-wasm-offline-restore --pull=never --network none --shm-size 1g idris2-wasm-offline:backup-20261203
docker cp idris2-wasm-offline-restore:/project/results ./offline-results
```

容器只保留回环网络，能运行本地浏览器测试服务器。测试同时确认没有外部网卡，连接外部 IP 返回 `ENETUNREACH`。运行时不挂载宿主源码、构建目录、npm 缓存或 Docker socket。

入口 [run.sh](./run.sh) 要求不存在 `dist/`、`lib/`、`node_modules/` 和旧构建目录。它解压并校验归档，从 npm 缓存重新安装依赖，然后从源码重新构建线程 Chez、Idris、检查器和 Wasm，执行 Node、浏览器、C 缓冲区、接口边界及安装包测试。成功时输出 `OFFLINE_RESTORE_ACCEPTED`，并写入 `results/offline-complete.json`。

重建使用官方源码自带的 Chez PB 启动文件和 Idris bootstrap Scheme。源码归档不包含自行编译的原生工具、交叉编译器或检查器。

## SDK 路径适配

备份 SDK 的 `emsdk_env.sh` 添加了恢复专用的环境变量保留逻辑，用于把 Emscripten 配置与可写缓存放入新构建目录。原文、补丁、原始与修改后的 SHA-256 均保存在 SDK 和清单中，并对照固定 Git 提交核验。默认官方构建所用 SDK 不受此适配影响。

## 准备归档

[scripts/prepare-offline-inputs.py](../scripts/prepare-offline-inputs.py) 从成功构建的固定源码和已安装 SDK 制作 `sources.tar.gz`、`emsdk.tar.gz`、`manifest.json`、`sdk-files.json`，并校验独立 Git 对象及文件摘要。[scripts/build-offline.sh](../scripts/build-offline.sh) 使用这些材料驱动原有构建流程。

[environment.Dockerfile](./environment.Dockerfile) 固定 Ubuntu 基础镜像并安装系统工具；[Dockerfile](./Dockerfile) 将输入、npm 缓存和浏览器组合成恢复镜像。打包镜像使用 `docker save`，恢复测试使用从归档重新 `docker load` 的镜像。

恢复目标是重新生成检查器并通过同一套功能测试。编译路径等信息可能进入输出文件，重新构建的二进制摘要可以不同；归档文件本身必须与提供的 SHA-256 一致。
