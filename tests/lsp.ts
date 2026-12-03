// Node 语言服务器：以子进程运行 idris2-wasm-lsp --stdio，用官方 JSON-RPC 客户端驱动。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  createProtocolConnection,
  type Hover,
  type Location,
  type PublishDiagnosticsParams,
  type SemanticTokens,
  StreamMessageReader,
  StreamMessageWriter,
} from 'vscode-languageserver-protocol/node'

export let LSP结果: string[] = []

let 目录 = await mkdtemp(path.join(tmpdir(), 'idris2-wasm-lsp-'))
let 根 = pathToFileURL(目录).href + '/'
let 辅助源码 = '||| 加一\nexport\nhelper : Nat -> Nat\nhelper n = n + 1\n'
await mkdir(path.join(目录, 'Lib'))
await writeFile(path.join(目录, 'Lib', 'Helper.idr'), 'module Lib.Helper\n\n' + 辅助源码)
// 第 4 行在错误之前有中文和 emoji，用来检查 UTF-16 列的换算。
let 主模块 = (值: string): string =>
  `module Main\nimport Lib.Helper\n\n标签 : String\n标签 = "😀" ++ ${值}\n\ntodo : Nat -> Nat\ntodo k = helper ?rest\n`
let 主地址 = 根 + 'Main.idr'
let 辅助地址 = 根 + 'Lib/Helper.idr'

let 进程 = spawn(process.execPath, [path.resolve('lib/lsp/node.js'), '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] })
let 连接 = createProtocolConnection(new StreamMessageReader(进程.stdout), new StreamMessageWriter(进程.stdin))
let 诊断记录: PublishDiagnosticsParams[] = []
let 等待诊断: ((参数: PublishDiagnosticsParams) => void)[] = []
连接.onNotification('textDocument/publishDiagnostics', (参数: PublishDiagnosticsParams): void => {
  诊断记录.push(参数)
  for (let 回调 of 等待诊断.splice(0)) 回调(参数)
})
连接.onRequest('workspace/semanticTokens/refresh', (): null => null)
连接.listen()

function 下一次诊断(uri: string): Promise<PublishDiagnosticsParams> {
  return new Promise((完成, 失败): void => {
    let 计时器 = setTimeout((): void => 失败(new Error(`等待 ${uri} 的诊断超时`)), 60000)
    let 监听 = (参数: PublishDiagnosticsParams): void => {
      if (参数.uri === uri) {
        clearTimeout(计时器)
        完成(参数)
      } else 等待诊断.push(监听)
    }
    等待诊断.push(监听)
  })
}

try {
  let 初始化 = (await 连接.sendRequest('initialize', {
    processId: process.pid,
    rootUri: 根,
    capabilities: {},
  })) as { capabilities: Record<string, unknown> }
  assert.equal(初始化.capabilities.hoverProvider, true)
  assert.equal(初始化.capabilities.definitionProvider, true)
  await 连接.sendNotification('initialized', {})

  // 打开有类型错误的文件：错误在 "😀" 之后，UTF-16 列要算上代理对。
  let 首次诊断 = 下一次诊断(主地址)
  await 连接.sendNotification('textDocument/didOpen', {
    textDocument: { uri: 主地址, languageId: 'idris', version: 1, text: 主模块('1') },
  })
  let 有错 = await 首次诊断
  let 错误 = 有错.diagnostics.find((项): boolean => 项.severity === 1)
  assert.ok(错误 !== undefined, JSON.stringify(有错))
  assert.equal(错误.range.start.line, 4)
  assert.equal(错误.range.start.character, '标签 = "😀" ++ '.length)
  LSP结果.push('打开文件后发布错误诊断（UTF-16 列）')

  // 修正后：错误消失，洞以提示级诊断显示目标类型和上下文。
  let 修正诊断 = 下一次诊断(主地址)
  await 连接.sendNotification('textDocument/didChange', {
    textDocument: { uri: 主地址, version: 2 },
    // 增量修改：把 emoji 之后的 1 换成 "x"。
    contentChanges: [
      {
        range: {
          start: { line: 4, character: '标签 = "😀" ++ '.length },
          end: { line: 4, character: '标签 = "😀" ++ 1'.length },
        },
        text: '"x"',
      },
    ],
  })
  let 修正后 = await 修正诊断
  assert.deepEqual(
    修正后.diagnostics.map((项): number | undefined => 项.severity),
    [3],
  )
  let 洞消息 = 修正后.diagnostics[0]?.message
  assert.match(typeof 洞消息 === 'string' ? 洞消息 : (洞消息?.value ?? ''), /k : Nat\n-+\nrest : Nat/)
  assert.deepEqual(修正后.diagnostics[0]?.range.start, { line: 7, character: 16 })
  LSP结果.push('增量修改后重新检查，洞显示为提示')

  let 悬停 = (await 连接.sendRequest('textDocument/hover', {
    textDocument: { uri: 主地址 },
    position: { line: 7, character: 9 },
  })) as Hover | null
  assert.ok(悬停 !== null)
  assert.match(JSON.stringify(悬停.contents), /helper : Nat -> Nat/)
  assert.match(JSON.stringify(悬停.contents), /加一/)
  assert.deepEqual(悬停.range, { start: { line: 7, character: 9 }, end: { line: 7, character: 15 } })
  let 中文悬停 = (await 连接.sendRequest('textDocument/hover', {
    textDocument: { uri: 主地址 },
    position: { line: 4, character: '标签 = "😀" '.length },
  })) as Hover | null
  assert.match(JSON.stringify(中文悬停?.contents), /\(\+\+\) : String -> String -> String/)
  LSP结果.push('悬停（含非 ASCII 行的位置换算）')

  // 跳转到未打开、从磁盘读入的依赖文件，落在名字上而不是文档注释上。
  let 定义 = (await 连接.sendRequest('textDocument/definition', {
    textDocument: { uri: 主地址 },
    position: { line: 7, character: 10 },
  })) as Location[]
  assert.deepEqual(定义, [
    { uri: 辅助地址, range: { start: { line: 4, character: 0 }, end: { line: 4, character: 6 } } },
  ])
  LSP结果.push('跳转到工作区中的依赖文件')

  let 标记 = (await 连接.sendRequest('textDocument/semanticTokens/full', {
    textDocument: { uri: 主地址 },
  })) as SemanticTokens
  assert.ok(标记.data.length > 0 && 标记.data.length % 5 === 0)
  // 解码第一个标记：module 关键字。
  assert.deepEqual(标记.data.slice(0, 5), [0, 0, 6, 4, 0])
  LSP结果.push('语义高亮')

  // 依赖文件出错时，诊断发布到依赖文件。
  await writeFile(
    path.join(目录, 'Lib', 'Helper.idr'),
    'module Lib.Helper\n\nexport\nhelper : Nat -> Nat\nhelper n = "x"\n',
  )
  let 依赖诊断 = 下一次诊断(辅助地址)
  await 连接.sendNotification('textDocument/didOpen', {
    textDocument: {
      uri: 辅助地址,
      languageId: 'idris',
      version: 1,
      text: 'module Lib.Helper\n\nexport\nhelper : Nat -> Nat\nhelper n = "x"\n',
    },
  })
  let 依赖错误 = await 依赖诊断
  assert.equal(依赖错误.diagnostics[0]?.range.start.line, 4)
  LSP结果.push('依赖文件的错误发布到该文件')

  await 连接.sendRequest('shutdown')
  await 连接.sendNotification('exit')
  let 退出码 = await new Promise<number | null>((完成): void => {
    进程.once('exit', 完成)
  })
  assert.equal(退出码, 0)
  LSP结果.push('正常关闭')
  console.log(JSON.stringify({ LSP结果 }))
} finally {
  连接.dispose()
  进程.kill()
  await rm(目录, { recursive: true, force: true })
}
