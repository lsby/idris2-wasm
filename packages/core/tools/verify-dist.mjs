import { readFile, readdir, access } from 'node:fs/promises'
import { createHash } from 'node:crypto'
let root = new URL('../dist/', import.meta.url)
for (let name of ['chez.cjs', 'chez.wasm', 'chez.data', 'build-info.json']) {
  let bytes = await readFile(new URL(name, root))
  if (bytes.length === 0) throw new Error(`Empty distribution file: ${name}`)
}
for (let name of ['prelude-0.8.0', 'base-0.8.0']) {
  await access(new URL('lib/' + name, root))
  await access(new URL('src/' + name, root))
}
await access(new URL('support/js/support.js', root))
let licenses = await readdir(new URL('licenses/', root))
if (licenses.length === 0) throw new Error('Missing upstream licenses')
let info = JSON.parse(await readFile(new URL('build-info.json', root), 'utf8'))
if (Array.isArray(info.files) === false || info.files.length === 0) throw new Error('Missing artifact manifest')
for (let entry of info.files) {
  if (
    typeof entry.path !== 'string' ||
    entry.path.split('/').some((part) => part === '' || part === '.' || part === '..') === true ||
    entry.path.includes('\\') === true ||
    entry.path.includes(':') === true
  )
    throw new Error('Invalid artifact manifest path')
  let bytes = await readFile(new URL(entry.path, root))
  if (bytes.length !== entry.bytes || createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
    throw new Error(`Artifact checksum mismatch: ${entry.path}`)
}
console.log('Distribution files, licenses and checksums are valid')
