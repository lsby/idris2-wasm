"""Create relocatable source and SDK archives from verified local inputs."""
from pathlib import Path
import hashlib
import difflib
import json
import os
import shutil
import subprocess
import sys

if len(sys.argv) != 4:
    raise SystemExit('Usage: prepare-offline-inputs.py <successful-build-root> <installed-emsdk> <new-output-directory>')
build, sdk_source, output = (Path(value).resolve() for value in sys.argv[1:])
versions = dict(line.strip().split('=', 1) for line in
                (Path(__file__).parent / 'versions.sh').read_text().splitlines()
                if line and not line.startswith('#'))
if output.exists():
    raise SystemExit(f'Output already exists: {output}')
if sdk_source in output.parents or output in sdk_source.parents:
    raise SystemExit('SDK and output directories must be separate')

def revision(repo):
    return subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD'], text=True).strip()

expected = [(build / 'chez', versions['CHEZ_REVISION']),
            (build / 'idris', versions['IDRIS_REVISION']),
            (sdk_source, versions['EMSDK_REVISION'])]
for repo, sha in expected:
    if revision(repo) != sha:
        raise SystemExit(f'Unexpected source revision: {repo}')

output.mkdir(parents=True)
log = (output / 'prepare.log').open('w', encoding='utf-8')

def run(args):
    log.write('$ ' + ' '.join(map(str, args)) + '\n')
    log.flush()
    subprocess.run(list(map(str, args)), check=True, stdout=log, stderr=subprocess.STDOUT)

def clone_fixed(source, destination, sha, origin):
    # Fetching copies the Git objects; no alternates or links to the original repo.
    run(['git', 'init', destination])
    run(['git', '-C', destination, 'remote', 'add', 'origin', origin])
    run(['git', '-C', destination, 'fetch', '--depth=1', source, sha])
    run(['git', '-C', destination, 'checkout', '--detach', 'FETCH_HEAD'])
    if revision(destination) != sha:
        raise SystemExit(f'Checkout revision mismatch: {destination}')
    if (destination / '.git' / 'objects' / 'info' / 'alternates').exists():
        raise SystemExit(f'Git alternates are not portable: {destination}')

sources = output / 'sources'
sources.mkdir()
chez = sources / 'ChezScheme'
clone_fixed(build / 'chez', chez, versions['CHEZ_REVISION'], 'https://github.com/cisco/ChezScheme.git')
submodules = []
for name in ['zlib', 'nanopass', 'stex', 'lz4', 'zuo']:
    tree = subprocess.check_output(['git', '-C', str(chez), 'ls-tree', 'HEAD', name], text=True).split()
    if len(tree) != 4 or tree[0] != '160000':
        raise SystemExit(f'Expected pinned submodule: {name}')
    sha = tree[2]
    origin = subprocess.check_output(['git', '-C', str(chez), 'config', '-f', '.gitmodules',
                                      '--get', f'submodule.{name}.url'], text=True).strip()
    clone_fixed(build / 'chez' / name, chez / name, sha, origin)
    submodules.append({'path': name, 'revision': sha, 'repository': origin})
clone_fixed(build / 'idris', sources / 'Idris2', versions['IDRIS_REVISION'],
            'https://github.com/idris-lang/Idris2.git')
for repo in [chez, sources / 'Idris2', *(chez / module['path'] for module in submodules)]:
    state = subprocess.check_output(['git', '-C', str(repo), 'status', '--porcelain'], text=True)
    if state:
        raise SystemExit(f'Source checkout is not clean: {repo}\n{state}')
# Only tracked upstream source/bootstrap files are present in these checkouts.
for forbidden in ['native-ta6le', 'native-tarm64le', 'em-tpb32l', 'pb', 'xc-ta6le', 'xc-tarm64le', 'xc-tpb32l']:
    if (chez / forbidden).exists():
        raise SystemExit(f'Unexpected built Chez directory: {forbidden}')

sdk = output / 'emsdk'
shutil.copytree(sdk_source, sdk, symlinks=True)
# Upstream activation removes EM_CONFIG and EM_CACHE for this SDK version.
# The backup-only wrapper restores the writable paths selected by the offline driver.
environment = sdk / 'emsdk_env.sh'
original_environment = environment.read_text()
upstream_environment = subprocess.check_output(['git', '-C', str(sdk), 'show', 'HEAD:emsdk_env.sh']).decode()
if original_environment != upstream_environment:
    raise SystemExit('The installed SDK activation script differs from its pinned upstream source')
(sdk / 'emsdk_env.upstream.sh').write_text(original_environment)
environment.write_text(original_environment + '''
# idris2-wasm offline backup: preserve explicitly selected writable paths.
if [ -n "${IDRIS2_WASM_EM_CONFIG:-}" ]; then
  export EM_CONFIG="$IDRIS2_WASM_EM_CONFIG"
fi
if [ -n "${IDRIS2_WASM_EM_CACHE:-}" ]; then
  export EM_CACHE="$IDRIS2_WASM_EM_CACHE"
fi
''')
(sdk / 'emsdk_env.offline.patch').write_text(''.join(difflib.unified_diff(
    original_environment.splitlines(keepends=True), environment.read_text().splitlines(keepends=True),
    fromfile='a/emsdk_env.sh', tofile='b/emsdk_env.sh')))
for file in sdk.rglob('*'):
    if file.is_symlink():
        target = file.resolve()
        if target != sdk and sdk not in target.parents:
            raise SystemExit(f'External SDK symlink: {file} -> {os.readlink(file)}')
if (sdk / '.git' / 'objects' / 'info' / 'alternates').exists():
    raise SystemExit('SDK Git objects depend on an external repository')
nodes = list(sdk.glob('node/*/bin/node'))
if len(nodes) != 1:
    raise SystemExit(f'Expected one installed SDK Node.js, found {len(nodes)}')

def digest(file):
    sha = hashlib.sha256()
    with file.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            sha.update(chunk)
    return sha.hexdigest()

sdk_files = [{'path': file.relative_to(sdk).as_posix(), 'bytes': file.stat().st_size,
              'sha256': digest(file)} for file in sorted(sdk.rglob('*'))
             if file.is_file() and not file.is_symlink() and '.git' not in file.relative_to(sdk).parts]
(output / 'sdk-files.json').write_text(json.dumps(sdk_files, indent=2) + '\n', encoding='utf-8')
archives = []
for directory, archive in [('sources', 'sources.tar.gz'), ('emsdk', 'emsdk.tar.gz')]:
    run(['tar', '-C', output, '-czf', output / archive, directory])
    file = output / archive
    archives.append({'path': archive, 'bytes': file.stat().st_size, 'sha256': digest(file)})
manifest = {
    'formatVersion': 1,
    'platform': 'linux-x86_64',
    'idrisRevision': versions['IDRIS_REVISION'],
    'chezRevision': versions['CHEZ_REVISION'],
    'emsdkRevision': versions['EMSDK_REVISION'],
    'emscriptenVersion': versions['EMSCRIPTEN_VERSION'],
    'chezSubmodules': submodules,
    'sdkNode': nodes[0].relative_to(sdk).as_posix(),
    'sdkLinks': [{'path': file.relative_to(sdk).as_posix(), 'target': os.readlink(file)}
                 for file in sorted(sdk.rglob('*')) if file.is_symlink()],
    'sdkEnvironmentAdaptation': {'file': 'emsdk_env.sh', 'upstreamCopy': 'emsdk_env.upstream.sh',
                                 'patch': 'emsdk_env.offline.patch',
                                 'upstreamSha256': digest(sdk / 'emsdk_env.upstream.sh'),
                                 'modifiedSha256': digest(sdk / 'emsdk_env.sh'),
                                 'purpose': 'Restore the offline driver EM_CONFIG and EM_CACHE after upstream activation'},
    'sdkBytes': sum(file['bytes'] for file in sdk_files),
    'sdkFilesManifest': {'path': 'sdk-files.json', 'sha256': digest(output / 'sdk-files.json')},
    'archives': archives,
}
(output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
(output / 'SHA256SUMS').write_text(''.join(f"{entry['sha256']}  {entry['path']}\n" for entry in
                                         [*archives, {'path': 'sdk-files.json', 'sha256': digest(output / 'sdk-files.json')}]), encoding='utf-8')
log.close()
print(json.dumps(manifest, indent=2))
