#!/usr/bin/env bash
# 快速验证检查器改动：把 checker/Checker.idr 生成为 Scheme 源码，用原生 Chez 的解释模式运行，
# 跳过交叉编译和 Wasm 链接。需要先完整构建过一次（AXIOM_BUILD_ROOT 中有原生 Chez、idris2 和标准库）。
#
#   bash scripts/native-run.sh serve <工作目录>                       # 常驻模式，从标准输入读请求
#   bash scripts/native-run.sh check <工作目录> <入口.idr> [javascript|node <输出文件>]
#
# 源文件放在工作目录里，路径相对工作目录。代码生成的输出写到 $AXIOM_BUILD_ROOT/native-run/out/。
set -euo pipefail

usage='Usage: native-run.sh serve <workdir> | native-run.sh check <workdir> <entry.idr> [javascript|node <output>]'
mode=${1:-}
workdir=${2:-}
if [[ ( "$mode" != serve && "$mode" != check ) || -z "$workdir" ]]; then
  printf '%s\n' "$usage" >&2
  exit 2
fi
shift 2

root=$(cd -- "${AXIOM_BUILD_ROOT:-/tmp/idris2-wasm-build}" && pwd -P)
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project_dir=$(cd -- "${AXIOM_PROJECT_ROOT:-$script_dir/..}" && pwd -P)
workdir=$(cd -- "$workdir" && pwd -P)
source "$script_dir/host-machine.sh"
scheme="$root/chez/native-$host_machine/bin/$host_machine/scheme"
prefix="$root/idris-install"
for required in "$scheme" "$prefix/bin/idris2" "$prefix/idris2-0.8.0/prelude-0.8.0"; do
  if [[ ! -e "$required" ]]; then
    printf 'Missing %s; run a full build first (see README.md)\n' "$required" >&2
    exit 1
  fi
done

# 在单独的目录里生成，不影响完整构建用的 idris-program/。
run_dir="$root/native-run"
mkdir -p "$run_dir/out"
cp "$project_dir/checker/Checker.idr" "$run_dir/Checker.idr"
cd "$run_dir"
rm -rf checker_app
# idris2 -o 生成 checker.ss 后还会尝试把它编译成原生代码；这里只需要源码，编译步骤失败不影响。
SCHEME="$scheme" "$prefix/bin/idris2" -p idris2 -p network --cg chez --build-dir build --output-dir . \
  -o checker Checker.idr > idris-checker.log 2>&1 || true
if [[ ! -s checker_app/checker.ss ]] || grep -E 'Error:|compiling hole' idris-checker.log | grep -qv 'Chez exited with return code'; then
  printf 'Checker generation failed; see %s/idris-checker.log\n' "$run_dir" >&2
  exit 1
fi

# 去掉开头的 #! 行（load-program 不接受），并把 Wasm 虚拟文件系统里的输出目录 /out 换成本机目录。
tail -n +2 checker_app/checker.ss | sed "s#\"/out\"#\"$run_dir/out\"#" > checker-native.ss
cp checker_app/libidris2_support.so .
printf '(current-eval interpret)\n(load-program "%s/checker-native.ss")\n' "$run_dir" > run.ss

cd "$workdir"
lib="$prefix/idris2-0.8.0"
if [[ "$mode" == serve ]]; then
  exec env LD_LIBRARY_PATH="$run_dir${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$scheme" -q --script "$run_dir/run.ss" "$lib" --serve
fi
if [[ $# -ne 1 && $# -ne 3 ]]; then
  printf '%s\n' "$usage" >&2
  exit 2
fi
exec env LD_LIBRARY_PATH="$run_dir${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$scheme" -q --script "$run_dir/run.ss" "$lib" "$@"
