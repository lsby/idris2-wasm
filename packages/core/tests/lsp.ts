// Node 语言服务器：以子进程运行 idris2-wasm-lsp --stdio，用官方 JSON-RPC 客户端驱动。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  type CodeAction,
  type CompletionItem,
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

function 下一次诊断(
  uri: string,
  满足: (参数: PublishDiagnosticsParams) => boolean = (): boolean => true,
): Promise<PublishDiagnosticsParams> {
  return new Promise((完成, 失败): void => {
    let 计时器 = setTimeout((): void => 失败(new Error(`等待 ${uri} 的诊断超时`)), 60000)
    let 监听 = (参数: PublishDiagnosticsParams): void => {
      if (参数.uri === uri && 满足(参数)) {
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

  // Idris 没有类型信息的位置：关键字给出说明，import 后的模块名显示模块。
  let 悬停于 = async (行: number, 列: number): Promise<string> =>
    JSON.stringify(
      (
        (await 连接.sendRequest('textDocument/hover', {
          textDocument: { uri: 主地址 },
          position: { line: 行, character: 列 },
        })) as Hover | null
      )?.contents ?? null,
    )
  assert.match(await 悬停于(1, 2), /Keyword: brings the public names/)
  assert.match(await 悬停于(1, 10), /module Lib\.Helper/)
  assert.match(await 悬停于(3, '标签 : '.length + 1), /String : Type/)
  assert.equal(await 悬停于(3, '标签 '.length), 'null')
  LSP结果.push('悬停：关键字、模块名与原始类型')

  // 求值（自定义请求 idris2/evaluate）。
  assert.deepEqual(
    await 连接.sendRequest('idris2/evaluate', { textDocument: { uri: 主地址 }, expression: 'helper 2' }),
    { value: '3', type: 'Nat' },
  )
  await assert.rejects(连接.sendRequest('idris2/evaluate', { textDocument: { uri: 主地址 }, expression: 'helper "x"' }))
  LSP结果.push('求值请求')

  // 跳转到未打开、从磁盘读入的依赖文件，落在名字上而不是文档注释上。
  let 定义 = (await 连接.sendRequest('textDocument/definition', {
    textDocument: { uri: 主地址 },
    position: { line: 7, character: 10 },
  })) as Location[]
  assert.deepEqual(定义, [
    { uri: 辅助地址, range: { start: { line: 4, character: 0 }, end: { line: 4, character: 6 } } },
  ])
  LSP结果.push('跳转到工作区中的依赖文件')

  // 跳转到标准库：打开发行包里的源码，落在名字上。
  let 库定义 = (await 连接.sendRequest('textDocument/definition', {
    textDocument: { uri: 主地址 },
    position: { line: 4, character: '标签 = "😀" +'.length },
  })) as Location[]
  assert.equal(库定义.length, 1)
  assert.match(库定义[0]?.uri ?? '', /\/dist\/src\/prelude-0\.8\.0\/Prelude\/Types\.idr$/)
  let 库源码 = (await readFile(fileURLToPath(库定义[0]?.uri ?? ''), 'utf8')).split('\n')
  let 库范围 = 库定义[0]?.range
  assert.equal(库源码[库范围?.start.line ?? -1]?.slice(库范围?.start.character, 库范围?.end.character), '++')
  LSP结果.push('跳转到标准库源码')

  let 标记 = (await 连接.sendRequest('textDocument/semanticTokens/full', {
    textDocument: { uri: 主地址 },
  })) as SemanticTokens
  assert.ok(标记.data.length > 0 && 标记.data.length % 5 === 0)
  // 解码第一个标记：module 关键字。
  assert.deepEqual(标记.data.slice(0, 5), [0, 0, 6, 4, 0])
  LSP结果.push('语义高亮')

  // 代码操作：客户端未声明延迟计算支持，服务器当场给出编辑。
  let 编辑地址 = 根 + 'Edit.idr'
  let 编辑源码 = [
    'module Edit',
    '',
    'data Shape = Circle Double | Rect Double Double',
    '',
    'area : Shape -> Double',
    'area s = ?area_rhs',
    '',
    'swap : (a, b) -> (b, a)',
    '',
    'pair : a -> b -> (a, b)',
    'pair x y = ?p',
    '',
  ].join('\n')
  let 编辑诊断 = 下一次诊断(编辑地址)
  await 连接.sendNotification('textDocument/didOpen', {
    textDocument: { uri: 编辑地址, languageId: 'idris', version: 1, text: 编辑源码 },
  })
  await 编辑诊断
  let 操作 = async (行: number, 列: number): Promise<CodeAction[]> =>
    (await 连接.sendRequest('textDocument/codeAction', {
      textDocument: { uri: 编辑地址 },
      range: { start: { line: 行, character: 列 }, end: { line: 行, character: 列 } },
      context: { diagnostics: [] },
    })) as CodeAction[]
  let 新文本 = (动作: CodeAction | undefined): string[] =>
    (动作?.edit?.changes?.[编辑地址] ?? []).map((项): string => 项.newText)

  let 拆分 = (await 操作(5, 5)).find((项): boolean => 项.title === 'Case split on s')
  assert.deepEqual(新文本(拆分), ['area (Circle dbl) = ?area_rhs_0\narea (Rect dbl dbl1) = ?area_rhs_1'])
  assert.deepEqual(拆分?.edit?.changes?.[编辑地址]?.[0]?.range, {
    start: { line: 5, character: 0 },
    end: { line: 5, character: 'area s = ?area_rhs'.length },
  })
  LSP结果.push('代码操作：拆分情况')

  let 声明操作 = await 操作(7, 0)
  assert.deepEqual(新文本(声明操作.find((项): boolean => 项.title === 'Add a clause for swap')), [
    '\nswap x = ?swap_rhs',
  ])
  assert.deepEqual(新文本(声明操作.find((项): boolean => 项.title === 'Generate a definition of swap')), [
    '\nswap x = (snd x, fst x)',
  ])
  LSP结果.push('代码操作：补子句与生成定义')

  let 洞操作 = await 操作(10, 12)
  assert.deepEqual(新文本(洞操作.find((项): boolean => 项.title === 'Fill ?p by expression search')), ['(x, y)'])
  assert.deepEqual(新文本(洞操作.find((项): boolean => 项.title.startsWith('Refine ?p'))), ['(?p_0, ?p_1)'])
  assert.deepEqual(新文本(洞操作.find((项): boolean => 项.title === 'Lift ?p to a top-level lemma')), [
    '\np : a -> b -> (a, b)\n',
    'p x y',
  ])
  assert.equal((await 操作(1, 0)).length, 0)
  LSP结果.push('代码操作：填洞、细化与提取引理')

  // 补全：光标在 "area : Sh" 之后。
  let 补全 = (await 连接.sendRequest('textDocument/completion', {
    textDocument: { uri: 编辑地址 },
    position: { line: 4, character: 'area : Sh'.length },
  })) as CompletionItem[]
  let 形状 = 补全.find((项): boolean => 项.label === 'Shape')
  assert.equal(形状?.detail, 'Type')
  assert.ok(补全.some((项): boolean => 项.label === 'Show'))
  assert.ok(补全.some((项): boolean => 项.label === 'module' && 项.kind === 14))
  let 局部补全 = (await 连接.sendRequest('textDocument/completion', {
    textDocument: { uri: 编辑地址 },
    position: { line: 10, character: 'pair x'.length },
  })) as CompletionItem[]
  assert.ok(局部补全.some((项): boolean => 项.label === 'x' && 项.kind === 6))
  LSP结果.push('补全：全局名字、局部变量与关键字')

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

  // 删除文件：它的诊断被清空，导入它的文件重新检查后报告找不到模块。
  await rm(path.join(目录, 'Lib', 'Helper.idr'))
  let 清空诊断 = 下一次诊断(辅助地址, (参数): boolean => 参数.diagnostics.length === 0)
  let 缺模块 = 下一次诊断(主地址, (参数): boolean =>
    参数.diagnostics.some((项): boolean => 项.severity === 1 && 项.range.start.line <= 1),
  )
  await 连接.sendNotification('workspace/didDeleteFiles', { files: [{ uri: 辅助地址 }] })
  await 清空诊断
  assert.ok(
    (await 缺模块).diagnostics.some((项): boolean =>
      (typeof 项.message === 'string' ? 项.message : 项.message.value).includes('Module Lib.Helper not found'),
    ),
  )
  LSP结果.push('删除文件后清空其诊断并重新检查')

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
