import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'

// 第二个参数可选：同版本的原生平台包，一并安装并用它运行原生会话。
let [archive, nativeArchive] = process.argv.slice(2)
if (archive === undefined) throw new Error('Usage: node tools/test-package.mjs <package.tgz> [native-package.tgz]')
let directory = await mkdtemp(path.join(tmpdir(), 'idris2-wasm-consumer-'))
try {
  // Invoke npm's JavaScript entry point directly on Windows as well as Linux.
  let npmCli = process.env.npm_execpath
  if (npmCli === undefined) throw new Error('Run this test through npm run test:package')
  execFileSync(
    process.execPath,
    [
      npmCli,
      'install',
      '--prefix',
      directory,
      path.resolve(archive),
      ...(nativeArchive === undefined ? [] : [path.resolve(nativeArchive)]),
      '--ignore-scripts',
      '--omit=dev',
      '--no-audit',
      '--no-fund',
    ],
    { stdio: 'inherit' },
  )
  await writeFile(
    path.join(directory, 'check.mjs'),
    `
import assert from 'node:assert/strict';
import { check, getSession } from '@lsby/idris2-wasm';
for (let [value, accepted] of [[4, true], [5, false]]) {
  let result = await check({entry: 'Consumer.idr', files: {
    'Consumer.idr': 'module Consumer\\nvalue : (2 + 2 = ' + value + ')\\nvalue = Refl\\n'
  }});
  assert.equal(result.accepted, accepted);
  assert.equal(result.exitCode, accepted ? 0 : 1);
}
console.log('Installed package accepts a valid proof and rejects an invalid proof');
let session = getSession();
await session.setFiles({ 'Consumer.idr': 'module Consumer\\nvalue : (2 + 2 = 4)\\nvalue = Refl\\n' });
assert.deepEqual((await session.load('Consumer.idr')).diagnostics, []);
await session.setFiles({ 'Consumer.idr': 'module Consumer\\nvalue : (2 + 2 = 5)\\nvalue = Refl\\n' });
assert.equal((await session.load('Consumer.idr')).diagnostics.length, 1);
console.log('Installed package runs a resident session');
// 语言服务器命令：发送 initialize，确认返回能力后关闭。
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// fileURLToPath 而不是 URL.pathname：Windows 上 pathname 是 /C:/...，不是可用的路径。
let lsp = spawn(process.execPath, [fileURLToPath(new URL('./node_modules/@lsby/idris2-wasm/lib/lsp/node.js', import.meta.url)), '--stdio']);
let send = (message) => {
  let body = JSON.stringify({ jsonrpc: '2.0', ...message });
  lsp.stdin.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body);
};
let response = await new Promise((resolve, reject) => {
  // 按 Content-Length 截取第一条消息；同一块数据里可能紧跟着别的消息。
  let buffer = Buffer.alloc(0);
  lsp.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    let text = buffer.toString('latin1');
    let header = /Content-Length: (\\d+)\\r\\n\\r\\n/.exec(text);
    if (header === null) return;
    let start = header.index + header[0].length;
    let length = Number(header[1]);
    if (buffer.length >= start + length) resolve(JSON.parse(buffer.subarray(start, start + length).toString('utf8')));
  });
  lsp.once('error', reject);
  send({ id: 1, method: 'initialize', params: { processId: null, rootUri: null, capabilities: {} } });
});
assert.equal(response.result.capabilities.hoverProvider, true);
send({ id: 2, method: 'shutdown' });
send({ method: 'exit' });
assert.equal(await new Promise((resolve) => lsp.once('exit', resolve)), 0);
console.log('Installed package starts the language server');
`,
  )
  if (nativeArchive !== undefined)
    await writeFile(
      path.join(directory, 'check.mjs'),
      `
import { createRequire } from 'node:module';
import path from 'node:path';
import { createNativeSession, nativeRuntimePackage } from '@lsby/idris2-wasm/node/native-session';
let native = nativeRuntimePackage();
assert.notEqual(native, null);
let runtimeDirectory = path.join(path.dirname(createRequire(import.meta.url).resolve(native + '/package.json')), 'runtime');
let nativeSession = createNativeSession({ runtimeDirectory });
await nativeSession.setFiles({ 'Consumer.idr': 'module Consumer\\nvalue : (2 + 2 = 4)\\nvalue = Refl\\n' });
assert.deepEqual((await nativeSession.load('Consumer.idr')).diagnostics, []);
await nativeSession.setFiles({ 'Consumer.idr': 'module Consumer\\nvalue : (2 + 2 = 5)\\nvalue = Refl\\n' });
assert.equal((await nativeSession.load('Consumer.idr')).diagnostics.length, 1);
await nativeSession.dispose();
console.log('Installed native package runs a resident session');
`,
      { flag: 'a' },
    )
  execFileSync(process.execPath, [path.join(directory, 'check.mjs')], {
    cwd: directory,
    stdio: 'inherit',
    timeout: 90000,
  })
} finally {
  let relative = path.relative(tmpdir(), directory)
  if (relative.startsWith('idris2-wasm-consumer-') === false || relative.includes(path.sep) === true)
    throw new Error('Refusing to remove an unexpected temporary directory')
  await rm(directory, { recursive: true, force: true })
}
