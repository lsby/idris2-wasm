#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "${AXIOM_BUILD_ROOT:?请设置 AXIOM_BUILD_ROOT}" && pwd -P)
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
jobs=${AXIOM_JOBS:-4}
source "$script_dir/host-machine.sh"
source "$script_dir/log-helper.sh"
host_scheme="$root/chez/native-$host_machine/bin/$host_machine/scheme"
trap 'printf "构建失败，请查看 %s 下的构建日志。\n" "$root" >&2' ERR

cd "$root/chez"

run_logged "$root/configure-pb.log" "配置 Chez PB 阶段" \
  ./configure --pb --disable-x11 --disable-curses
run_logged "$root/make-pb.log" "编译 Chez PB ($jobs 线程)" \
  make -j"$jobs"
run_logged "$root/boot-$host_machine-host.log" "生成 $host_machine 启动文件" \
  bin/zuo pb bootquick "$host_machine"

run_logged "$root/configure-native-host.log" "配置原生 Chez 宿主 ($host_machine)" \
  ./configure -m="$host_machine" --boot="$host_machine" --workarea="native-$host_machine" \
  --disable-x11 --disable-curses --disable-iconv
run_logged "$root/make-native-host.log" "编译原生 Chez 宿主 ($jobs 线程)" \
  make -j"$jobs"
run_logged "$root/boot-threaded-from-native.log" "交叉生成 tpb32l 启动文件" \
  bin/zuo pb boot --xpatch --host-scheme "$host_scheme" tpb32l
