#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "${AXIOM_BUILD_ROOT:?Set AXIOM_BUILD_ROOT}" && pwd -P)
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project_dir=$(cd -- "${AXIOM_PROJECT_ROOT:-$script_dir/..}" && pwd -P)
jobs=${AXIOM_JOBS:-4}
source "$script_dir/host-machine.sh"
export SCHEME="$root/chez/native-$host_machine/bin/$host_machine/scheme"
export CHEZ="$SCHEME"
prefix="$root/idris-install"
trap 'printf "Idris build failed; see %s/idris-*.log\n" "$root" >&2' ERR

cd "$root/idris"
make -j"$jobs" bootstrap SCHEME="$SCHEME" PREFIX="$prefix" > "$root/idris-bootstrap.log" 2>&1
make install SCHEME="$SCHEME" PREFIX="$prefix" > "$root/idris-install.log" 2>&1
# The compiler API provides the modules imported by Checker.idr.
make install-api IDRIS2_BOOT="$prefix/bin/idris2" SCHEME="$SCHEME" PREFIX="$prefix" \
  > "$root/idris-install-api.log" 2>&1

mkdir -p "$root/idris-program" "$root/support"
cp "$project_dir/checker/Checker.idr" "$root/idris-program/Checker.idr"
cp -a "$root/idris/support/c" "$root/support/"
cd "$root/idris-program"
"$prefix/bin/idris2" -p idris2 -p network --cg chez --build-dir build --output-dir . \
  -o checker Checker.idr > "$root/idris-checker.log" 2>&1
# Some Idris failures return status zero: validate both the log and the output.
if [[ ! -s checker_app/checker.ss ]] || grep -E 'Error:|compiling hole' "$root/idris-checker.log"; then
  printf 'Checker generation failed; see %s/idris-checker.log\n' "$root" >&2
  exit 1
fi
cp checker_app/checker.ss checker-generated.ss
python3 "$script_dir/prepare-program.py" "$root/idris-program"
"$SCHEME" -q --script "$script_dir/compile-threaded.ss" "$root/chez/xc-tpb32l/s/xpatch" \
  checker-static.ss checker-threaded > "$root/compile-threaded-native.log" 2>&1
"$SCHEME" -q --script "$script_dir/compile-threaded.ss" "$root/chez/xc-tpb32l/s/xpatch" \
  "$script_dir/ffi-buffer.ss" ffi-buffer > "$root/compile-buffer.log" 2>&1

mkdir -p "$root/native-lemma"
cd "$root/native-lemma"
cp "$project_dir/tests/fixtures/NativeLemma.idr" NativeLemma.idr
"$prefix/bin/idris2" --check NativeLemma.idr > "$root/idris-native-lemma.log" 2>&1
if grep -E 'Error:|compiling hole' "$root/idris-native-lemma.log"; then
  exit 1
fi
