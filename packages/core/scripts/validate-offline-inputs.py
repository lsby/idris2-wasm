"""Validate offline inputs and prepare a writable Emscripten configuration."""
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import sys

if len(sys.argv) != 3:
    raise SystemExit('Usage: validate-offline-inputs.py <inputs-directory> <new-build-directory>')
inputs, build = (Path(value).resolve() for value in sys.argv[1:])
if inputs == build or inputs in build.parents or build in inputs.parents:
    raise SystemExit('Inputs and build directories must be separate')
if build.exists() and (not build.is_dir() or any(build.iterdir())):
    raise SystemExit(f'Build directory must be new or empty: {build}')
versions = dict(line.strip().split('=', 1) for line in
                (Path(__file__).parent / 'versions.sh').read_text().splitlines()
                if line and not line.startswith('#'))
manifest = json.loads((inputs / 'manifest.json').read_text())
if manifest.get('formatVersion') != 1 or manifest.get('platform') != 'linux-x86_64':
    raise SystemExit('Unsupported offline input format or platform')
for field, name in [('idrisRevision', 'IDRIS_REVISION'), ('chezRevision', 'CHEZ_REVISION'),
                    ('emsdkRevision', 'EMSDK_REVISION'), ('emscriptenVersion', 'EMSCRIPTEN_VERSION')]:
    if manifest[field] != versions[name]:
        raise SystemExit(f'Offline input version mismatch: {field}')

def digest(file):
    sha = hashlib.sha256()
    with file.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            sha.update(chunk)
    return sha.hexdigest()

for entry in [*manifest['archives'], manifest['sdkFilesManifest']]:
    file = inputs / entry['path']
    if digest(file) != entry['sha256']:
        raise SystemExit(f'Offline archive digest mismatch: {entry["path"]}')
sdk = inputs / 'emsdk'
adaptation = manifest['sdkEnvironmentAdaptation']
if digest(sdk / adaptation['upstreamCopy']) != adaptation['upstreamSha256'] or digest(sdk / adaptation['file']) != adaptation['modifiedSha256']:
    raise SystemExit('SDK activation adaptation digest mismatch')
upstream_environment = subprocess.check_output(['git', '-C', str(sdk), 'show', 'HEAD:emsdk_env.sh'])
if (sdk / adaptation['upstreamCopy']).read_bytes() != upstream_environment:
    raise SystemExit('SDK activation original differs from the pinned upstream source')
sdk_files = json.loads((inputs / manifest['sdkFilesManifest']['path']).read_text())
for entry in sdk_files:
    file = sdk / entry['path']
    if file.stat().st_size != entry['bytes'] or digest(file) != entry['sha256']:
        raise SystemExit(f'SDK file digest mismatch: {entry["path"]}')
for entry in manifest['sdkLinks']:
    file = sdk / entry['path']
    if not file.is_symlink() or os.readlink(file) != entry['target']:
        raise SystemExit(f'SDK symlink mismatch: {entry["path"]}')
    target = file.resolve()
    if target != sdk and sdk not in target.parents:
        raise SystemExit(f'SDK symlink escapes the input directory: {entry["path"]}')
repositories = [(inputs / 'sources' / 'ChezScheme', manifest['chezRevision']),
                (inputs / 'sources' / 'Idris2', manifest['idrisRevision']),
                (sdk, manifest['emsdkRevision'])]
repositories += [(inputs / 'sources' / 'ChezScheme' / module['path'], module['revision'])
                 for module in manifest['chezSubmodules']]
for repo, expected in repositories:
    if not (repo / '.git').is_dir() or (repo / '.git' / 'objects' / 'info' / 'alternates').exists():
        raise SystemExit(f'Git repository must have independent local objects: {repo}')
    actual = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD'], text=True).strip()
    if actual != expected:
        raise SystemExit(f'Offline source revision mismatch: {repo}')
    subprocess.run(['git', '-C', str(repo), 'fsck', '--full', '--no-reflogs'], check=True,
                   stdout=subprocess.DEVNULL)
    if repo != sdk:
        state = subprocess.check_output(['git', '-C', str(repo), 'status', '--porcelain', '--untracked-files=all'],
                                        text=True, env={**os.environ, 'GIT_OPTIONAL_LOCKS': '0'})
        if state:
            raise SystemExit(f'Offline source working tree is not clean: {repo}\n{state}')
for name in ['petite.boot', 'scheme.boot', 'scheme.h']:
    if not (inputs / 'sources' / 'ChezScheme' / 'boot' / 'pb' / name).is_file():
        raise SystemExit(f'Missing upstream PB bootstrap file: {name}')
node = sdk / manifest['sdkNode']
if not node.is_file() or not (sdk / 'upstream' / 'bin' / 'clang').is_file():
    raise SystemExit('Incomplete installed SDK')
build.mkdir(parents=True, exist_ok=True)
shutil.copytree(sdk / 'upstream' / 'emscripten' / 'cache', build / 'emscripten-cache', symlinks=True)
configuration = {
    'NODE_JS': str(node),
    'LLVM_ROOT': str(sdk / 'upstream' / 'bin'),
    'BINARYEN_ROOT': str(sdk / 'upstream'),
    'EMSCRIPTEN_ROOT': str(sdk / 'upstream' / 'emscripten'),
}
(build / 'emscripten-config.py').write_text(''.join(f'{name} = {value!r}\n' for name, value in configuration.items()), encoding='utf-8')
print(f'Offline inputs verified; writable SDK cache and configuration prepared in {build}')
