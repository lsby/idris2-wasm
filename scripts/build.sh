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

# Run a fixed copy from the Linux filesystem, including when the checkout is on NTFS.
if [[ ${AXIOM_SCRIPTS_STAGED:-0} != 1 ]]; then
  mkdir -p "$root/build-scripts"
  cp -a "$script_dir/." "$root/build-scripts/"
  export AXIOM_PROJECT_ROOT="$project_dir" AXIOM_SCRIPTS_STAGED=1
  exec bash "$root/build-scripts/build.sh"
fi

bash "$script_dir/setup-sources.sh"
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
bash "$script_dir/build-native-host.sh"
bash "$script_dir/build-idris.sh"
bash "$script_dir/build-threaded.sh"
bash "$script_dir/link-threaded.sh"
bash "$script_dir/link-threaded.sh" ffi-buffer runtime-buffer
python3 "$script_dir/assemble-dist.py" "$root" "$project_dir"
printf 'Built runtime, standard library and notices in %s\n' "${AXIOM_DIST_DIR:-$project_dir/dist}"
