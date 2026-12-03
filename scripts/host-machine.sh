#!/usr/bin/env bash
# 原生 Chez 宿主的机器类型。宿主只用于自举 Idris 和交叉编译，Wasm 目标始终是 tpb32l。
case "$(uname -m)" in
  x86_64) host_machine=ta6le ;;
  aarch64 | arm64) host_machine=tarm64le ;;
  *)
    printf 'Unsupported build host architecture: %s (x86-64 or arm64 required)\n' "$(uname -m)" >&2
    exit 1
    ;;
esac
