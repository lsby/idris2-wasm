#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "${AXIOM_BUILD_ROOT:?请设置 AXIOM_BUILD_ROOT}" && pwd -P)
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
jobs=${AXIOM_JOBS:-4}
source "$script_dir/log-helper.sh"
EMSDK_QUIET=1 source "${EMSDK:?请设置 EMSDK}/emsdk_env.sh"
trap 'printf "构建失败，请查看 %s 下的构建日志。\n" "$root" >&2' ERR

cd "$root/chez"
if [[ ! -f boot/tpb32l/scheme.h ]]; then
  printf '缺少 tpb32l 启动文件，请先运行 build-native-host.sh。\n' >&2
  exit 1
fi

patch_file="$script_dir/pb-ffi-0x38.patch"
if ! patch --dry-run --reverse --force -p1 < "$patch_file" > /dev/null 2>&1; then
  patch --forward --batch -p1 < "$patch_file"
fi

mkdir -p "$root/support-objects-threaded"
support_objects=()
for src in "$root"/support/c/*.c; do
  object="$root/support-objects-threaded/$(basename "$src" .c).o"
  emcc -O2 -pthread -I "$root/support/c" -c "$src" -o "$object"
  support_objects+=("$object")
done
emar rcs "$root/libidris2_support-threaded.a" "${support_objects[@]}"

if [[ ! -d "$root/zlib-threaded" ]]; then
  cp -a "$root/chez/zlib" "$root/zlib-threaded"
fi
if [[ ! -f "$root/zlib-threaded/libz.a" ]]; then
  (
    cd "$root/zlib-threaded"
    run_logged "$root/configure-zlib-threaded.log" "配置 zlib (Wasm)" \
      env CFLAGS='-O2 -pthread' emconfigure ./configure --static
    run_logged "$root/make-zlib-threaded.log" "编译 zlib (Wasm, $jobs 线程)" \
      emmake make -j"$jobs"
  )
fi

cp "$script_dir/ffi-register.c" "$script_dir/ffi-decl.h" "$root/"
printf '[%s] 编译 ffi-register.c -> ffi-register-threaded.o...\n' "$(date +%H:%M:%S)"
emcc -O2 -pthread -I boot/tpb32l -I "$root/support/c" \
  -c "$root/ffi-register.c" -o "$root/ffi-register-threaded.o"
run_logged "$root/configure-threaded.log" "配置 Chez Wasm 运行时" \
  ./configure --emscripten --pbarch --threads --disable-x11 --empetite \
  CPPFLAGS="-include $root/ffi-decl.h -DCUSTOM_INIT=idris_wasm_init -I$root/zlib-threaded" \
  ZLIB="$root/zlib-threaded/libz.a" \
  LIBS="$root/ffi-register-threaded.o $root/libidris2_support-threaded.a" \
  LDFLAGS='-sSTACK_SIZE=16777216 -sINITIAL_MEMORY=134217728'
run_logged "$root/make-threaded.log" "编译 Chez Wasm 运行时 ($jobs 线程)" \
  make -j"$jobs"
