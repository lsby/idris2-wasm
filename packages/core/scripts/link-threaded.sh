#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "${AXIOM_BUILD_ROOT:?请设置 AXIOM_BUILD_ROOT}" && pwd -P)
EMSDK_QUIET=1 source "${EMSDK:?请设置 EMSDK}/emsdk_env.sh"
boot=${1:-checker-threaded}
output=${2:-runtime-threaded}

cd "$root/chez"
mkdir -p "$root/$output"
printf '[%s] 链接 Wasm 产物: %s -> %s/chez.cjs...\n' "$(date +%H:%M:%S)" "$boot" "$output"
emcc -O2 -g2 -pthread -o "$root/$output/chez.cjs" \
  em-tpb32l/boot/tpb32l/main.o em-tpb32l/boot/tpb32l/libkernel.a em-tpb32l/lz4/lib/liblz4.a \
  -sMODULARIZE=1 -sEXPORT_NAME=createChezChecker -sINVOKE_RUN=0 \
  -sEXPORTED_RUNTIME_METHODS=FS,callMain -sSTACK_SIZE=16777216 -sINITIAL_MEMORY=134217728 \
  -sDEFAULT_PTHREAD_STACK_SIZE=8388608 -sPTHREAD_POOL_SIZE=4 \
  --preload-file em-tpb32l/boot/tpb32l/petite.boot@petite.boot \
  --preload-file "$root/idris-program/$boot.boot@checker.boot" \
  -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 \
  "$root/ffi-register-threaded.o" "$root/libidris2_support-threaded.a" "$root/zlib-threaded/libz.a"
