#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project_dir=$(cd -- "${AXIOM_PROJECT_ROOT:-$script_dir/..}" && pwd -P)
source "$script_dir/versions.sh"
export AXIOM_BUILD_ROOT=${AXIOM_BUILD_ROOT:-/tmp/idris2-wasm-build}
if [[ "$AXIOM_BUILD_ROOT" == *' '* || "$AXIOM_BUILD_ROOT" == /mnt/* ]]; then
  printf 'Use a Linux build directory without spaces (for example /tmp/idris2-wasm-build).\n' >&2
  exit 1
fi
mkdir -p "$AXIOM_BUILD_ROOT"
export AXIOM_BUILD_ROOT=$(cd -- "$AXIOM_BUILD_ROOT" && pwd -P)
if [[ $(uname -s) != Linux ]]; then
  printf 'This source build requires Linux (x86-64 or arm64) or WSL.\n' >&2
  exit 1
fi
source "$script_dir/host-machine.sh"
root=$AXIOM_BUILD_ROOT
trap 'printf "Build failed. Logs are in %s\n" "$root" >&2' ERR

# If pre-downloaded offline release archives exist in .toolchain/offline-x86_64/, extract to Linux ext4 and build offline.
toolchain_dir=${AXIOM_TOOLCHAIN_DIR:-$(cd -- "$project_dir/../.." && pwd -P)/.toolchain}
offline_archive_dir="$toolchain_dir/offline-x86_64"
if [[ -z ${AXIOM_SOURCE_CACHE:-} && -z ${EMSDK:-} && $(uname -m) == x86_64 ]] && \
   [[ -f "$offline_archive_dir/manifest.json" && -f "$offline_archive_dir/sources.tar.gz" && -f "$offline_archive_dir/emsdk.tar.gz" && -f "$offline_archive_dir/sdk-files.json" ]]; then
  offline_inputs=${AXIOM_OFFLINE_INPUTS:-/tmp/idris2-wasm-offline-inputs}
  manifest_sum=$(sha256sum "$offline_archive_dir/manifest.json" | cut -c1-16)
  if [[ ! -f "$offline_inputs/.ready-$manifest_sum" || ! -e "$offline_inputs/sources.tar.gz" || ! -e "$offline_inputs/emsdk.tar.gz" ]]; then
    printf 'Extracting offline toolchain from %s...\n' "$offline_archive_dir"
    rm -rf "$offline_inputs"
    mkdir -p "$offline_inputs"
    cp "$offline_archive_dir/manifest.json" "$offline_archive_dir/sdk-files.json" "$offline_inputs/"
    ln -sf "$offline_archive_dir/sources.tar.gz" "$offline_inputs/sources.tar.gz"
    ln -sf "$offline_archive_dir/emsdk.tar.gz" "$offline_inputs/emsdk.tar.gz"
    tar -xzf "$offline_archive_dir/sources.tar.gz" -C "$offline_inputs"
    tar -xzf "$offline_archive_dir/emsdk.tar.gz" -C "$offline_inputs"
    touch "$offline_inputs/.ready-$manifest_sum"
  fi
  rm -rf "$root/offline-run"
  export AXIOM_PROJECT_ROOT="$project_dir"
  exec bash "$script_dir/build-offline.sh" "$offline_inputs" "$root/offline-run"
fi

# Run a fixed copy from the Linux filesystem, including when the checkout is on NTFS.
if [[ ${AXIOM_SCRIPTS_STAGED:-0} != 1 ]]; then
  mkdir -p "$root/build-scripts"
  cp -a "$script_dir/." "$root/build-scripts/"
  export AXIOM_PROJECT_ROOT="$project_dir" AXIOM_SCRIPTS_STAGED=1
  exec bash "$root/build-scripts/build.sh"
fi

# Cache downloaded upstream sources & emsdk as a single archive under .toolchain/ (gitignored),
# so NTFS repos only store one tarball while actual extraction and compilation still run in $root (Linux ext4).
toolchain_dir=${AXIOM_TOOLCHAIN_DIR:-$(cd -- "$project_dir/../.." && pwd -P)/.toolchain}
cache_file=""
if [[ -z ${AXIOM_SOURCE_CACHE:-} && -z ${EMSDK:-} ]]; then
  cache_key="$(uname -m)-$(sha256sum "$script_dir/versions.sh" | cut -c1-12)"
  cache_file="$toolchain_dir/toolchain-$cache_key.tar.gz"
  if [[ ! -d "$root/chez/.git" || ! -d "$root/idris/.git" || ! -d "$root/emsdk/.git" ]]; then
    if [[ -f "$cache_file" ]]; then
      printf 'Restoring cached toolchain from %s...\n' "$cache_file"
      tar -xzf "$cache_file" -C "$root"
    fi
  fi
fi

printf '[1/5] 准备源码与 Emscripten 工具链...\n'
bash "$script_dir/setup-sources.sh"

if [[ -n "$cache_file" && ! -f "$cache_file" && -z ${CI:-} ]]; then
  mkdir -p "$toolchain_dir"
  printf 'Caching downloaded sources and emsdk to %s...\n' "$cache_file"
  tar -czf "$cache_file.tmp" -C "$root" chez idris emsdk
  mv -f "$cache_file.tmp" "$cache_file"
fi
export EMSDK=${EMSDK:-$root/emsdk}
if [[ $(git -C "$EMSDK" rev-parse HEAD) != "$EMSDK_REVISION" ]]; then
  printf 'Expected emsdk revision %s\n' "$EMSDK_REVISION" >&2
  exit 1
fi
EMSDK_QUIET=1 source "$EMSDK/emsdk_env.sh"
if ! emcc --version | head -n1 | grep -F "$EMSCRIPTEN_VERSION" > /dev/null; then
  printf 'Expected Emscripten %s\n' "$EMSCRIPTEN_VERSION" >&2
  exit 1
fi
printf '[2/5] 编译原生 Chez Scheme 宿主...\n'
bash "$script_dir/build-native-host.sh"
printf '[3/5] 自举 Idris 2 并生成检查器...\n'
bash "$script_dir/build-idris.sh"
printf '[4/5] 交叉编译 Chez Scheme Wasm 运行时...\n'
bash "$script_dir/build-threaded.sh"
printf '[5/5] 链接 Wasm 与组装发行产物...\n'
bash "$script_dir/link-threaded.sh"
bash "$script_dir/link-threaded.sh" ffi-buffer runtime-buffer
python3 "$script_dir/assemble-dist.py" "$root" "$project_dir"
printf 'Built runtime, standard library and notices in %s\n' "${AXIOM_DIST_DIR:-$project_dir/dist}"
