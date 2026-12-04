from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import sys

if len(sys.argv) != 3:
    raise SystemExit('Usage: assemble-dist.py <build-root> <project-root>')
root, project = map(Path, sys.argv[1:])
dist = Path(os.environ.get('AXIOM_DIST_DIR', str(project / 'dist')))
if dist.exists():
    raise SystemExit(f'Output already exists; choose a clean checkout or remove {dist}')
dist.mkdir()
for name in ['chez.cjs', 'chez.wasm', 'chez.data']:
    shutil.copy2(root / 'runtime-threaded' / name, dist / name)
(dist / 'buffer').mkdir()
for name in ['chez.cjs', 'chez.wasm', 'chez.data']:
    shutil.copy2(root / 'runtime-buffer' / name, dist / 'buffer' / name)
for package in ['prelude', 'base']:
    source = root / 'idris-install' / 'idris2-0.8.0' / f'{package}-0.8.0'
    files = list(source.rglob('*.ttc'))
    if not files:
        raise SystemExit(f'No standard library TTC files found in {source}')
    for file in files:
        target = dist / 'lib' / f'{package}-0.8.0' / file.relative_to(source)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(file, target)
# Library sources, for "go to definition" on Prelude/base names (positions in the TTCs refer to these).
for package in ['prelude', 'base']:
    source = root / 'idris' / 'libs' / package
    files = list(source.rglob('*.idr'))
    if not files:
        raise SystemExit(f'No standard library sources found in {source}')
    for file in files:
        relative = file.relative_to(source)
        if relative.parts[0] == 'build':
            continue
        target = dist / 'src' / f'{package}-0.8.0' / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(file, target)
# Runtime files read by Idris's JavaScript code generator (emit option).
js_support = sorted((root / 'idris' / 'support' / 'js').glob('*.js'))
if not any(file.name == 'support.js' for file in js_support):
    raise SystemExit('Idris JavaScript support files not found')
(dist / 'support' / 'js').mkdir(parents=True)
for file in js_support:
    shutil.copy2(file, dist / 'support' / 'js' / file.name)
lemmas = list((root / 'native-lemma' / 'build' / 'ttc').rglob('NativeLemma.ttc'))
if len(lemmas) != 1:
    raise SystemExit(f'Expected one NativeLemma.ttc, found {len(lemmas)}')
(dist / 'native').mkdir()
shutil.copy2(lemmas[0], dist / 'native' / 'NativeLemma.ttc')

licenses = {
    'Idris2-LICENSE': root / 'idris' / 'LICENSE',
    'ChezScheme-LICENSE': root / 'chez' / 'LICENSE',
    'ChezScheme-NOTICE': root / 'chez' / 'NOTICE',
    'Nanopass-Copyright': root / 'chez' / 'nanopass' / 'Copyright',
    'Zuo-LICENSE': root / 'chez' / 'zuo' / 'LICENSE.txt',
    'zlib-LICENSE': root / 'chez' / 'zlib' / 'LICENSE',
    'lz4-LICENSE': root / 'chez' / 'lz4' / 'LICENSE',
    'lz4-lib-LICENSE': root / 'chez' / 'lz4' / 'lib' / 'LICENSE',
    'Emscripten-LICENSE': Path(os.environ['EMSDK']) / 'upstream' / 'emscripten' / 'LICENSE',
    'Emscripten-AUTHORS': Path(os.environ['EMSDK']) / 'upstream' / 'emscripten' / 'AUTHORS',
    'musl-COPYRIGHT': Path(os.environ['EMSDK']) / 'upstream' / 'emscripten' / 'system' / 'lib' / 'libc' / 'musl' / 'COPYRIGHT',
    'compiler-rt-LICENSE': Path(os.environ['EMSDK']) / 'upstream' / 'emscripten' / 'system' / 'lib' / 'compiler-rt' / 'LICENSE.TXT',
}
(dist / 'licenses').mkdir()
for name, source in licenses.items():
    shutil.copy2(source, dist / 'licenses' / name)
revision = lambda path: subprocess.check_output(['git', '-C', str(path), 'rev-parse', 'HEAD'], text=True).strip()
info = {
    'idris': {'version': '0.8.0', 'revision': revision(root / 'idris'), 'repository': 'https://github.com/idris-lang/Idris2'},
    'chez': {'version': '10.4.1', 'revision': revision(root / 'chez'), 'repository': 'https://github.com/cisco/ChezScheme', 'patch': 'scripts/pb-ffi-0x38.patch'},
    'emscripten': {'version': '4.0.22', 'revision': revision(Path(os.environ['EMSDK'])), 'repository': 'https://github.com/emscripten-core/emsdk'},
    'chezSubmodules': [
        {'revision': line.strip().split()[0], 'path': line.strip().split()[1]}
        for line in subprocess.check_output(['git', '-C', str(root / 'chez'), 'submodule', 'status', '--recursive'], text=True).splitlines()
    ],
    'target': 'tpb32l',
    'files': [{'path': file.relative_to(dist).as_posix(), 'bytes': file.stat().st_size,
               'sha256': hashlib.sha256(file.read_bytes()).hexdigest()}
              for file in sorted(dist.rglob('*'))
              if file.is_file() and file.relative_to(dist).parts[0] not in ['buffer', 'native']],
}
(dist / 'build-info.json').write_text(json.dumps(info, indent=2) + '\n', encoding='utf-8')
