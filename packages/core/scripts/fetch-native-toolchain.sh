#!/usr/bin/env bash
# 下载并核对构建原生检查器用的工具链（portable-idris2 Core，与 versions.sh 固定的 Idris、Chez 同一提交），
# 解压到第一个参数给出的目录。核对内容：压缩包的 SHA-256，以及包内来源清单记录的两个上游提交。
# 之后用 AXIOM_NATIVE_IDRIS_PREFIX=<目录>/idris2 与 AXIOM_NATIVE_CHEZ_HOME=<目录>/chez 运行 build-native-checker.sh。
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source "$script_dir/versions.sh"
dest=${1:?用法: fetch-native-toolchain.sh <目标目录>}

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) asset=portable-idris2-0.8.0-linux-x86_64.tar.gz; expected=$PORTABLE_IDRIS2_LINUX_X86_64_SHA256 ;;
  Linux-aarch64) asset=portable-idris2-0.8.0-linux-aarch64.tar.gz; expected=$PORTABLE_IDRIS2_LINUX_AARCH64_SHA256 ;;
  *)
    printf '没有这个平台的原生工具链：%s-%s\n' "$(uname -s)" "$(uname -m)" >&2
    exit 1
    ;;
esac

[[ ! -e "$dest" ]] || { printf '目标目录已存在：%s\n' "$dest" >&2; exit 1; }
mkdir -p "$dest"
archive="$dest.download.tar.gz"
curl --fail --location --silent --show-error --retry 3 --output "$archive" "$PORTABLE_IDRIS2_URL/$asset"
actual=$(sha256sum "$archive" | cut -d ' ' -f 1)
if [[ "$actual" != "$expected" ]]; then
  printf '%s 的 SHA-256 是 %s，与固定的 %s 不一致\n' "$asset" "$actual" "$expected" >&2
  exit 1
fi
tar -xzf "$archive" -C "$dest"
rm -f "$archive"

python3 - "$dest/SOURCE-MANIFEST.json" "$IDRIS_REVISION" "$CHEZ_REVISION" <<'PY'
import json, sys
manifest, idris, chez = sys.argv[1:4]
components = {c['name']: c['commit'] for c in json.load(open(manifest))['components']}
for name, expected in (('Idris2', idris), ('ChezScheme', chez)):
    if components.get(name) != expected:
        sys.exit(f'{name} commit in the toolchain is {components.get(name)}, expected {expected}')
PY
printf '原生工具链已就绪：%s\n' "$dest"
