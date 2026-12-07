#!/usr/bin/env bash
# 下载并核对构建原生检查器用的工具链（portable-idris2 Core，与 versions.sh 固定的 Idris、Chez 同一提交），
# 解压到第一个参数给出的目录。核对内容：压缩包的 SHA-256，以及包内来源清单记录的两个上游提交。Linux 与 Windows（Git Bash）通用。
# 之后用 AXIOM_NATIVE_IDRIS_PREFIX=<目录>/idris2 与 AXIOM_NATIVE_CHEZ_HOME=<目录>/chez 运行 build-native-checker.sh。
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source "$script_dir/versions.sh"
dest=${1:?用法: fetch-native-toolchain.sh <目标目录>}

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) asset=portable-idris2-0.8.0-linux-x86_64.tar.gz; expected=$PORTABLE_IDRIS2_LINUX_X86_64_SHA256 ;;
  Linux-aarch64) asset=portable-idris2-0.8.0-linux-aarch64.tar.gz; expected=$PORTABLE_IDRIS2_LINUX_AARCH64_SHA256 ;;
  MINGW64*-x86_64 | MSYS*-x86_64) asset=portable-idris2-0.8.0-windows-x86_64.zip; expected=$PORTABLE_IDRIS2_WINDOWS_X86_64_SHA256 ;;
  *)
    printf '没有这个平台的原生工具链：%s-%s\n' "$(uname -s)" "$(uname -m)" >&2
    exit 1
    ;;
esac

[[ ! -e "$dest" ]] || { printf '目标目录已存在：%s\n' "$dest" >&2; exit 1; }
mkdir -p "$dest"
archive="$dest.download.${asset##*.}"
curl --fail --location --silent --show-error --retry 3 --output "$archive" "$PORTABLE_IDRIS2_URL/$asset"
# 从标准输入读：文件名含反斜杠（Windows 路径）时，sha256sum 会在输出前加一个反斜杠。
actual=$(sha256sum < "$archive" | cut -d " " -f 1)
if [[ "$actual" != "$expected" ]]; then
  printf '%s 的 SHA-256 是 %s，与固定的 %s 不一致\n' "$asset" "$actual" "$expected" >&2
  exit 1
fi
if [[ "$asset" == *.zip ]]; then
  powershell.exe -NoProfile -NonInteractive -Command \
    "Expand-Archive -LiteralPath '$(cygpath -w "$archive")' -DestinationPath '$(cygpath -w "$dest")'"
else
  tar -xzf "$archive" -C "$dest"
fi
rm -f "$archive"

manifest="$dest/SOURCE-MANIFEST.json"
if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* ]]; then manifest=$(cygpath -m "$manifest"); fi
node - "$manifest" "$IDRIS_REVISION" "$CHEZ_REVISION" <<'JS'
let [manifest, idris, chez] = process.argv.slice(2)
let components = Object.fromEntries(
  JSON.parse(require('node:fs').readFileSync(manifest, 'utf8')).components.map((c) => [c.name, c.commit]),
)
for (let [name, expected] of [['Idris2', idris], ['ChezScheme', chez]])
  if (components[name] !== expected) throw new Error(`${name} commit in the toolchain is ${components[name]}, expected ${expected}`)
JS
printf '原生工具链已就绪：%s\n' "$dest"
