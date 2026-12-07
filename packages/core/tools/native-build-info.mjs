// 为原生运行时目录写 build-info.json：机器类型、两个上游提交、优化级别，以及目录中每个文件的 SHA-256。
// 用法：node tools/native-build-info.mjs <运行时目录> <机器类型> <Idris 提交> <Chez 提交>
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

let [目录, 机器, Idris提交, Chez提交] = process.argv.slice(2)
if (Chez提交 === undefined)
  throw new Error('Usage: node tools/native-build-info.mjs <runtime-directory> <machine> <idris-revision> <chez-revision>')

function 列出文件(相对) {
  let 结果 = []
  for (let 项 of readdirSync(path.join(目录, 相对), { withFileTypes: true })) {
    let 路径 = 相对 === '' ? 项.name : `${相对}/${项.name}`
    if (项.isDirectory()) 结果.push(...列出文件(路径))
    else 结果.push(路径)
  }
  return 结果
}

let 文件 = {}
for (let 路径 of 列出文件('').sort()) {
  if (路径 === 'build-info.json') throw new Error('The runtime directory already has a build-info.json')
  文件[路径] = createHash('sha256')
    .update(readFileSync(path.join(目录, ...路径.split('/'))))
    .digest('hex')
}
let 信息 = {
  machine: 机器,
  idris: { version: '0.8.0', revision: Idris提交 },
  chez: { version: '10.4.1', revision: Chez提交 },
  optimizeLevel: 2,
  files: 文件,
}
writeFileSync(path.join(目录, 'build-info.json'), JSON.stringify(信息, null, 2) + '\n')
