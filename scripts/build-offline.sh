#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
  printf 'Usage: bash scripts/build-offline.sh <inputs-directory> <new-build-directory>\n' >&2
  exit 1
fi
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
inputs=$(realpath -- "$1")
build=$(realpath -m -- "$2")
if [[ "$build" == /mnt/* || "$build" == *' '* ]]; then
  printf 'Use a Linux build directory without spaces.\n' >&2
  exit 1
fi
python3 "$script_dir/validate-offline-inputs.py" "$inputs" "$build"
export AXIOM_BUILD_ROOT="$build"
export AXIOM_SOURCE_CACHE="$inputs/sources"
export EMSDK="$inputs/emsdk"
export EM_CONFIG="$build/emscripten-config.py"
export EM_CACHE="$build/emscripten-cache"
export IDRIS2_WASM_EM_CONFIG="$EM_CONFIG"
export IDRIS2_WASM_EM_CACHE="$EM_CACHE"
export PYTHONDONTWRITEBYTECODE=1
unset AXIOM_SCRIPTS_STAGED
exec bash "$script_dir/build.sh"
