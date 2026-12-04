#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source "$script_dir/versions.sh"
mkdir -p "${AXIOM_BUILD_ROOT:?Set AXIOM_BUILD_ROOT to a Linux build directory}"
root=$(cd -- "$AXIOM_BUILD_ROOT" && pwd -P)

checkout_source() {
  local name=$1 url=$2 revision=$3 cache_name=$4 fetch_url=$2
  if [[ ! -d "$root/$name/.git" ]]; then
    git init "$root/$name"
    git -C "$root/$name" remote add origin "$url"
  fi
  if [[ -n ${AXIOM_SOURCE_CACHE:-} ]]; then
    fetch_url="$AXIOM_SOURCE_CACHE/$cache_name"
  fi
  if ! git -C "$root/$name" rev-parse --verify HEAD > /dev/null 2>&1; then
    git -C "$root/$name" fetch --depth=1 "$fetch_url" "$revision"
    git -C "$root/$name" checkout --detach FETCH_HEAD
  fi
  if [[ $(git -C "$root/$name" rev-parse HEAD) != "$revision" ]]; then
    printf 'Unexpected source revision in %s\n' "$root/$name" >&2
    exit 1
  fi
}

checkout_source chez https://github.com/cisco/ChezScheme.git "$CHEZ_REVISION" ChezScheme
if [[ -n ${AXIOM_SOURCE_CACHE:-} ]]; then
  for submodule in zlib nanopass stex lz4 zuo; do
    git -C "$root/chez" config "submodule.$submodule.url" "$AXIOM_SOURCE_CACHE/ChezScheme/$submodule"
  done
  git -c protocol.file.allow=always -C "$root/chez" submodule update --init --recursive --depth=1
else
  git -C "$root/chez" submodule update --init --recursive --depth=1
fi
checkout_source idris https://github.com/idris-lang/Idris2.git "$IDRIS_REVISION" Idris2

if [[ -z ${EMSDK:-} ]]; then
  if [[ ! -d "$root/emsdk" ]]; then
    git init "$root/emsdk"
    git -C "$root/emsdk" remote add origin https://github.com/emscripten-core/emsdk.git
  fi
  if ! git -C "$root/emsdk" rev-parse --verify HEAD > /dev/null 2>&1; then
    git -C "$root/emsdk" fetch --depth=1 origin "$EMSDK_REVISION"
    git -C "$root/emsdk" checkout --detach FETCH_HEAD
  fi
  if [[ $(git -C "$root/emsdk" rev-parse HEAD) != "$EMSDK_REVISION" ]]; then
    printf 'Unexpected emsdk revision in %s\n' "$root/emsdk" >&2
    exit 1
  fi
  "$root/emsdk/emsdk" install "$EMSCRIPTEN_VERSION"
  "$root/emsdk/emsdk" activate "$EMSCRIPTEN_VERSION"
fi
