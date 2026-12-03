#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "${AXIOM_BUILD_ROOT:?请设置 AXIOM_BUILD_ROOT}" && pwd -P)
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
jobs=${AXIOM_JOBS:-4}
source "$script_dir/host-machine.sh"
host_scheme="$root/chez/native-$host_machine/bin/$host_machine/scheme"
trap 'printf "构建失败，请查看 %s 下的构建日志。\n" "$root" >&2' ERR

cd "$root/chez"

./configure --pb --disable-x11 --disable-curses > "$root/configure-pb.log" 2>&1
make -j"$jobs" > "$root/make-pb.log" 2>&1
bin/zuo pb bootquick "$host_machine" > "$root/boot-$host_machine-host.log" 2>&1

./configure -m="$host_machine" --boot="$host_machine" --workarea="native-$host_machine" \
  --disable-x11 --disable-curses --disable-iconv > "$root/configure-native-host.log" 2>&1
make -j"$jobs" > "$root/make-native-host.log" 2>&1
bin/zuo pb boot --xpatch --host-scheme "$host_scheme" tpb32l \
  > "$root/boot-threaded-from-native.log" 2>&1
