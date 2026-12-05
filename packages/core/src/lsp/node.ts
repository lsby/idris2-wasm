#!/usr/bin/env node
// Node 语言服务器入口：`idris2-wasm-lsp --stdio`。启动时读取工作区内全部 .idr 文件。
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createConnection, ProposedFeatures } from 'vscode-languageserver/node'
import { getSession } from '../index.js'
import { 校验路径 } from '../shared/diagnostics.js'
import { startLanguageServer } from './server.js'

const 跳过目录 = new Set(['node_modules', 'build', 'dist', 'lib'])

async function 读取工作区(根地址: string): Promise<Record<string, string>> {
  let 根目录 = fileURLToPath(根地址)
  let 结果: Record<string, string> = {}
  async function 遍历(相对目录: string): Promise<void> {
    for (let 项 of await readdir(path.join(根目录, 相对目录), { withFileTypes: true })) {
      if (项.name.startsWith('.')) continue
      let 相对路径 = 相对目录 === '' ? 项.name : `${相对目录}/${项.name}`
      if (项.isDirectory() === true) {
        if (跳过目录.has(项.name) === false) await 遍历(相对路径)
      } else if (项.isFile() === true && 项.name.endsWith('.idr') === true) {
        try {
          校验路径(相对路径)
        } catch {
          continue
        }
        结果[相对路径] = await readFile(path.join(根目录, 相对路径), 'utf8')
      }
    }
  }
  await 遍历('')
  return 结果
}

let 连接 = createConnection(ProposedFeatures.all)
// 发行包里的标准库源码（lib/lsp/node.js → ../../dist/）。
const 发行目录 = fileURLToPath(new URL('../../dist/', import.meta.url))
startLanguageServer(连接, {
  session: getSession(),
  readWorkspace: 读取工作区,
  librarySources: {
    uri: (相对路径): string => pathToFileURL(path.join(发行目录, 相对路径)).href,
    read: (相对路径): Promise<string> => readFile(path.join(发行目录, 相对路径), 'utf8'),
  },
})
连接.listen()
