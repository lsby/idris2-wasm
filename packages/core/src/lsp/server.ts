// 语言服务器核心：把 LSP 请求翻译成常驻会话的调用。不依赖运行环境，Node 与浏览器入口共用。
//
// 位置换算：LSP 的行列从 0 开始、列按 UTF-16 计；会话接口的行列从 1 开始、列按码点计。
import {
  type CodeAction,
  CodeActionKind,
  type CompletionItem,
  CompletionItemKind,
  type Connection,
  type Diagnostic as LspDiagnostic,
  DiagnosticSeverity,
  type Hover,
  type InitializeParams,
  type InitializeResult,
  type Location,
  type Range,
  ResponseError,
  ErrorCodes,
  LSPErrorCodes,
  SemanticTokensBuilder,
  type TextEdit,
  TextDocumentSyncKind,
} from 'vscode-languageserver'
import { TextDocument } from 'vscode-languageserver-textdocument'
import { parseIpkg, resolveIpkgMainFile, type ProjectConfigResult } from '../shared/ipkg.js'
import type { DiagnosticLocation } from '../shared/diagnostics.js'
import { type SourceEdit, 位置上的词, 名字范围 } from '../shared/edits.js'
import type {
  CompletionKind,
  RichText,
  SemanticToken,
  SemanticTokenKind,
  SourcePosition,
  SourceRange,
} from '../shared/query-types.js'
import type { IdrisSession } from '../session/session.js'

export type LanguageServerOptions = {
  session: IdrisSession
  /**
   * Reads every `.idr` file under the workspace root, keyed by path relative to the root.
   * Without it only documents opened by the client are known to Idris.
   */
  readWorkspace?: (rootUri: string) => Promise<Record<string, string>>
  /** Workspace files known up front (e.g. in the browser), keyed by path relative to the root. */
  files?: Readonly<Record<string, string>>
  /** Used when the client's `initialize` carries no root (some clients send `rootUri: null`). */
  rootUri?: string
  /** Delay between the last edit and re-checking. Defaults to 300 ms. */
  debounceMs?: number
  /**
   * Where the bundled Prelude/base sources can be opened, so "go to definition" works for library
   * names. `path` is a `DefinitionTarget.librarySource` (relative to the package's `dist/`).
   * Without it library definitions are not reported.
   */
  librarySources?: {
    uri: (path: string) => string
    read: (path: string) => Promise<string>
  }
}

/** Parameters of the `idris2/evaluate` request. */
export type EvaluateParams = { textDocument: { uri: string }; expression: string }
/** Result of the `idris2/evaluate` request: the normal form and its type, as plain text. */
export type EvaluateResult = { value: string; type: string | null }
/** Parameters of the `idris2/compile` request: the module whose `main` is compiled. */
export type CompileParams = { textDocument: { uri: string } }
/** Result of the `idris2/compile` request: a complete JavaScript program for browsers. */
export type CompileResult = { javascript: string }

/** 语义高亮的图例；顺序即编号。 */
export const tokenTypes = ['type', 'function', 'enumMember', 'parameter', 'keyword', 'comment', 'namespace']
const 种类编号: Record<SemanticTokenKind, number> = {
  type: 0,
  function: 1,
  postulate: 1,
  constructor: 2,
  bound: 3,
  keyword: 4,
  comment: 5,
  namespace: 6,
  module: 6,
}

/** 码点列（0 起始）→ UTF-16 列。 */
function 转UTF16(行: string, 码点列: number): number {
  let 偏移 = 0
  let 计数 = 0
  for (let 字符 of 行) {
    if (计数 >= 码点列) break
    偏移 += 字符.length
    计数 += 1
  }
  return 偏移 + Math.max(0, 码点列 - 计数)
}

/** UTF-16 列 → 码点列（0 起始）。 */
function 转码点(行: string, utf16列: number): number {
  let 偏移 = 0
  let 计数 = 0
  for (let 字符 of 行) {
    if (偏移 >= utf16列) break
    偏移 += 字符.length
    计数 += 1
  }
  return 计数 + Math.max(0, utf16列 - 偏移)
}

// 悬停在关键字上时显示的一句话说明。
const 关键字说明: Record<string, string> = {
  module: 'declares the name of this module.',
  import: 'brings the public names of another module into scope.',
  public: '`public export` exports a name together with its definition.',
  export: 'exports a name; with `public`, its definition too.',
  private: 'the name is visible only in this module.',
  data: 'declares a data type and its constructors.',
  record: 'declares a record type with named fields.',
  interface: 'declares an interface (a type class).',
  implementation: 'gives an implementation of an interface.',
  where: 'starts local definitions or the body of a declaration.',
  let: 'binds a local value.',
  in: 'ends a `let` binding.',
  case: 'pattern matches on a value.',
  of: 'starts the alternatives of a `case`.',
  if: 'chooses between two branches by a `Bool`.',
  then: 'the branch taken when the condition is `True`.',
  else: 'the branch taken when the condition is `False`.',
  do: 'starts a block in `do` notation.',
  with: 'matches on an intermediate result in a clause.',
  rewrite: 'rewrites the goal with an equality proof.',
  impossible: 'marks a clause that cannot match.',
  namespace: 'groups declarations under a nested namespace.',
  parameters: 'declares parameters shared by a block of definitions.',
  mutual: 'starts a block of mutually recursive definitions.',
  total: 'requires the definition to be total (covering and terminating).',
  partial: 'allows the definition to be partial.',
  covering: 'requires the definition to cover every input.',
  forall: 'binds implicit arguments with erased multiplicity.',
  auto: 'an implicit argument found by proof search.',
  default: 'an implicit argument with a default value.',
  using: 'brings named implementations into scope.',
  infixl: 'declares a left-associative operator.',
  infixr: 'declares a right-associative operator.',
  infix: 'declares a non-associative operator.',
  prefix: 'declares a prefix operator.',
}

function 富文本转Markdown(文本: RichText): string {
  return '```idris\n' + 文本.text + '\n```'
}

export function startLanguageServer(connection: Connection, options: LanguageServerOptions): void {
  let 会话 = options.session
  let 延迟 = options.debounceMs ?? 300
  let 根: string | null = null
  // 所有已知文件的当前内容（工作区文件叠加客户端打开的文档）。
  let 内容 = new Map<string, string>()
  let 配置内容 = new Map<string, string>()
  let 已打开 = new Map<string, TextDocument>()
  let 已打开配置 = new Map<string, TextDocument>()
  // workspace/didCreateFiles 通知的路径，保留原始大小写（有的客户端之后发来的 URI 是小写的）。
  let 新建路径 = new Set<string>()
  // 每个入口最近一次检查得到的诊断（按文件），同一文件的结果合并后发布。
  let 诊断表 = new Map<string, Map<string, LspDiagnostic[]>>()
  let 支持刷新语义 = false
  let 支持延迟编辑 = false
  let 改动序号 = 0
  let 待检查 = new Set<string>()
  let 计时器: ReturnType<typeof setTimeout> | undefined
  let 检查中: Promise<void> = Promise.resolve()
  // 每个文件最近一次检查时的源码和语义高亮。源码和当前内容相同就直接用，不必让 Idris 重新加载。
  let 高亮缓存 = new Map<string, { 文本: string; 区间: SemanticToken[] }>()
  // 有排定或正在进行的检查时，悬停和语义高亮先等它结束，而不是各自触发一次加载
  // （否则一次编辑会让 Idris 把同一个文件加载两三遍，查询还要排在这些加载后面）。
  let 有待检查 = false
  let 轮次 = 0
  let 等待空闲: (() => void)[] = []
  function 空闲(): Promise<void> {
    return 有待检查 === true ? new Promise((继续): void => void 等待空闲.push(继续)) : Promise.resolve()
  }

  let 记录错误 = (错误: unknown): void => {
    connection.console.error(错误 instanceof Error ? (错误.stack ?? 错误.message) : String(错误))
  }

  function 路径(uri: string): string | null {
    if (根 === null || uri.endsWith('.idr') === false) return null
    // 有的客户端（如 Monaco 内置的 LSP 客户端）会把 URI 转成小写，前缀按不区分大小写比较。
    if (uri.slice(0, 根.length).toLowerCase() !== 根.toLowerCase()) return null
    let 相对 = decodeURIComponent(uri.slice(根.length))
    if (相对.split('/').some((段): boolean => 段 === '' || 段 === '.' || 段 === '..')) return null
    if (内容.has(相对) === true) return 相对
    // Idris 的模块路径区分大小写：大小写不同时对应到唯一的已知文件（含客户端通知新建的文件）。
    let 匹配 = [...new Set([...内容.keys(), ...新建路径])].filter(
      (已知): boolean => 已知.toLowerCase() === 相对.toLowerCase(),
    )
    return 匹配.length === 1 ? (匹配[0] ?? 相对) : 相对
  }

  function 配置路径(uri: string): string | null {
    if (根 === null || uri.endsWith('.ipkg') === false) return null
    if (uri.slice(0, 根.length).toLowerCase() !== 根.toLowerCase()) return null
    let 相对 = decodeURIComponent(uri.slice(根.length))
    if (相对.split('/').some((段): boolean => 段 === '' || 段 === '.' || 段 === '..')) return null
    let 匹配 = [...配置内容.keys()].find((已知): boolean => 已知.toLowerCase() === 相对.toLowerCase())
    return 匹配 ?? 相对
  }

  const 内置包 = new Set(['base', 'prelude'])

  function 当前项目配置(): ProjectConfigResult {
    let 首个配置 = [...配置内容.keys()].sort()[0] ?? null
    if (首个配置 === null) {
      return {
        ipkgFile: null,
        packageName: null,
        version: null,
        sourcedir: '.',
        main: 'Main',
        mainFile: 'Main.idr',
        executable: null,
        depends: ['base', 'prelude'],
        opts: null,
      }
    }
    let parsed = parseIpkg(配置内容.get(首个配置) ?? '')
    return {
      ipkgFile: 首个配置,
      packageName: parsed.packageName,
      version: parsed.version,
      sourcedir: parsed.sourcedir,
      main: parsed.main ?? 'Main',
      mainFile: resolveIpkgMainFile(parsed),
      executable: parsed.executable,
      depends: parsed.depends,
      opts: parsed.opts,
    }
  }

  function 检查配置诊断(相对路径: string): void {
    if (根 === null) return
    let 文本 = 配置内容.get(相对路径)
    if (文本 === undefined) return
    let parsed = parseIpkg(文本)
    let diagnostics: LspDiagnostic[] = []
    let mainFile = resolveIpkgMainFile(parsed)
    if (parsed.main !== null && 内容.has(mainFile) === false) {
      let line = parsed.lines.main ?? 0
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        source: 'idris2-ipkg',
        message: `找不到入口模块文件 "${mainFile}"`,
        range: { start: { line, character: 0 }, end: { line, character: 100 } },
      })
    }
    for (let dep of parsed.depends) {
      if (内置包.has(dep) === false) {
        let line = parsed.lines.depends ?? 0
        diagnostics.push({
          severity: DiagnosticSeverity.Warning,
          source: 'idris2-ipkg',
          message: `包 "${dep}" 未内置在当前 WebAssembly 运行时中（可用：base, prelude）`,
          range: { start: { line, character: 0 }, end: { line, character: 100 } },
        })
      }
    }
    void connection.sendDiagnostics({ uri: 地址(相对路径), diagnostics })
  }

  function 检查全部配置诊断(): void {
    for (let 相对路径 of 配置内容.keys()) 检查配置诊断(相对路径)
  }

  function 会话路径(相对路径: string): string {
    let dir = 当前项目配置().sourcedir
    if (dir === '.') return 相对路径
    let prefix = `${dir}/`
    return 相对路径.startsWith(prefix) ? 相对路径.slice(prefix.length) : 相对路径
  }

  function 工作区路径(会话内路径: string): string {
    let dir = 当前项目配置().sourcedir
    if (dir === '.') return 会话内路径
    if (内容.has(会话内路径)) return 会话内路径
    let candidate = `${dir}/${会话内路径}`
    return 内容.has(candidate) ? candidate : 会话内路径
  }

  function 地址(相对路径: string): string {
    return (根 ?? '') + 相对路径.split('/').map(encodeURIComponent).join('/')
  }

  function 行文本(相对路径: string, 行: number): string {
    return (内容.get(相对路径) ?? '').split('\n')[行] ?? ''
  }

  function 转范围(相对路径: string, 范围: SourceRange): Range {
    let 起行 = 范围.line - 1
    let 止行 = 范围.endLine - 1
    return {
      start: { line: 起行, character: 转UTF16(行文本(相对路径, 起行), 范围.column - 1) },
      end: { line: 止行, character: 转UTF16(行文本(相对路径, 止行), 范围.endColumn - 1) },
    }
  }

  function 会话位置(相对路径: string, 位置: { line: number; character: number }): { line: number; column: number } {
    return { line: 位置.line + 1, column: 转码点(行文本(相对路径, 位置.line), 位置.character) + 1 }
  }

  // 检查 -----------------------------------------------------------------

  // 先检查刚改动的文件，再检查导入了它们（直接或间接）的已打开文档。没有导入关系的文档
  // 诊断不会变，不再检查：每检查一个文件 Idris 都要整个重新加载一次。
  // 一轮中途出现新改动时放弃剩余部分，由新的一轮接手。
  function 安排检查(相对路径: string): void {
    待检查.delete(相对路径)
    待检查.add(相对路径)
    有待检查 = true
    clearTimeout(计时器)
    计时器 = setTimeout((): void => {
      计时器 = undefined
      let 改动 = [...待检查].reverse()
      待检查.clear()
      let 目标 = [...改动, ...依赖者(改动)]
      let 序号 = 改动序号
      let 本轮 = ++轮次
      检查中 = 检查中
        .then((): Promise<void> => 依次检查(目标, 序号))
        .catch(记录错误)
        .finally((): void => {
          // 之后又排定了新的一轮时，由那一轮结束时通知。
          if (计时器 !== undefined || 本轮 !== 轮次) return
          有待检查 = false
          let 回调 = 等待空闲
          等待空闲 = []
          for (let 继续 of 回调) 继续()
        })
    }, 延迟)
  }

  // 文件里 import 的工作区模块（按 sourcedir 对应到文件）。
  function 导入文件(相对路径: string): string[] {
    let 结果: string[] = []
    for (let 匹配 of (内容.get(相对路径) ?? '').matchAll(/^\s*import\s+(?:public\s+)?([\p{L}\p{N}_'.]+)/gmu)) {
      let 文件 = 工作区路径((匹配[1] ?? '').replace(/\./g, '/') + '.idr')
      if (内容.has(文件) === true) 结果.push(文件)
    }
    return 结果
  }

  // 直接或间接导入了 改动 中某个文件的已打开文档。
  function 依赖者(改动: string[]): string[] {
    let 目标 = new Set(改动)
    let 记忆 = new Map<string, boolean>()
    let 依赖于 = (文件: string, 路上: Set<string>): boolean => {
      if (目标.has(文件) === true) return true
      let 已知 = 记忆.get(文件)
      if (已知 !== undefined) return 已知
      if (路上.has(文件) === true) return false
      路上.add(文件)
      let 结果 = 导入文件(文件).some((导入): boolean => 依赖于(导入, 路上))
      记忆.set(文件, 结果)
      return 结果
    }
    return [...已打开.keys()].filter((文件): boolean => 目标.has(文件) === false && 依赖于(文件, new Set()))
  }

  async function 依次检查(目标: string[], 序号: number): Promise<void> {
    for (let 入口 of 目标) {
      if (序号 !== 改动序号) return
      await 检查(入口, 序号)
    }
    if (序号 === 改动序号 && 支持刷新语义 === true) await connection.languages.semanticTokens.refresh()
  }

  async function 检查(入口: string, 序号: number): Promise<void> {
    // 加载、洞和语义高亮在会话里一次排队完成，中间不会插进别的请求或文件更新。
    let 结果 = await 会话.analyze(会话路径(入口))
    高亮缓存.set(入口, { 文本: 结果.text, 区间: 结果.highlight })
    let 洞列表 = 结果.holes
    // 检查期间又有改动时，结果已经过时，等下一轮再发布。
    if (序号 !== 改动序号) return
    let 按文件 = new Map<string, LspDiagnostic[]>([[入口, []]])
    let 加入 = (位置: DiagnosticLocation | null, 诊断: Omit<LspDiagnostic, 'range'>): void => {
      let 文件 = 位置?.file ? 工作区路径(位置.file) : 入口
      if (内容.has(文件) === false) return
      let 范围: Range =
        位置 === null ? { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } : 转范围(文件, 位置)
      let 列表 = 按文件.get(文件) ?? []
      列表.push({ ...诊断, range: 范围 })
      按文件.set(文件, 列表)
    }
    for (let 诊断 of 结果.diagnostics)
      加入(诊断.location, {
        severity: 诊断.severity === 'error' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
        source: 'idris2',
        message: 诊断.message,
      })
    for (let 洞 of 洞列表) {
      let 上下文 = 洞.context.map(
        (项): string => `${项.implicit ? '{' : ''}${项.name} : ${项.type.text}${项.implicit ? '}' : ''}`,
      )
      加入(洞.location, {
        severity: DiagnosticSeverity.Information,
        source: 'idris2',
        code: 'hole',
        message: [...上下文, '-'.repeat(20), `${洞.name.split('.').pop() ?? 洞.name} : ${洞.type.text}`].join('\n'),
      })
    }
    let 涉及 = new Set([...按文件.keys(), ...(诊断表.get(入口)?.keys() ?? [])])
    诊断表.set(入口, 按文件)
    for (let 文件 of 涉及) {
      // 合并各入口对同一文件的诊断，去掉重复（依赖的错误会被每个导入它的入口各报一次）。
      let 已有 = new Set<string>()
      let 合并: LspDiagnostic[] = []
      for (let 表 of 诊断表.values())
        for (let 诊断 of 表.get(文件) ?? []) {
          let 键 = JSON.stringify([诊断.range, 诊断.message, 诊断.severity])
          if (已有.has(键) === false) {
            已有.add(键)
            合并.push(诊断)
          }
        }
      await connection.sendDiagnostics({ uri: 地址(文件), diagnostics: 合并 })
    }
  }

  // 生命周期与文档同步 ----------------------------------------------------

  if (options.files !== undefined) {
    let idr文件: Record<string, string> = {}
    for (let [相对路径, 文本] of Object.entries(options.files)) {
      if (相对路径.endsWith('.ipkg')) {
        配置内容.set(相对路径, 文本)
      } else {
        内容.set(相对路径, 文本)
      }
    }
    for (let [相对路径, 文本] of 内容.entries()) {
      idr文件[会话路径(相对路径)] = 文本
    }
    void 会话.setFiles(idr文件).catch(记录错误)
  }

  connection.onInitialize((参数: InitializeParams): InitializeResult => {
    根 = 参数.workspaceFolders?.[0]?.uri ?? 参数.rootUri ?? options.rootUri ?? null
    支持刷新语义 = 参数.capabilities.workspace?.semanticTokens?.refreshSupport === true
    支持延迟编辑 = 参数.capabilities.textDocument?.codeAction?.resolveSupport?.properties.includes('edit') === true
    if (根 !== null && 根.endsWith('/') === false) 根 += '/'
    return {
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        hoverProvider: true,
        definitionProvider: true,
        semanticTokensProvider: { legend: { tokenTypes, tokenModifiers: [] }, full: true },
        codeActionProvider: {
          codeActionKinds: [CodeActionKind.QuickFix, CodeActionKind.RefactorRewrite],
          resolveProvider: true,
        },
        completionProvider: { triggerCharacters: ['.'] },
        workspace: {
          fileOperations: {
            didCreate: { filters: [{ pattern: { glob: '**/*.idr' } }, { pattern: { glob: '**/*.ipkg' } }] },
            didDelete: { filters: [{ pattern: { glob: '**/*.idr' } }, { pattern: { glob: '**/*.ipkg' } }] },
          },
        },
      },
      serverInfo: { name: 'idris2-wasm' },
    }
  })

  connection.onInitialized((): void => {
    if (根 === null || options.readWorkspace === undefined) return
    void options
      .readWorkspace(根)
      .then(async (文件): Promise<void> => {
        let 新文件: Record<string, string> = {}
        for (let [相对路径, 文本] of Object.entries(文件)) {
          // 客户端已打开的文档以客户端内容为准。
          if (已打开.has(相对路径) === true) continue
          内容.set(相对路径, 文本)
          新文件[会话路径(相对路径)] = 文本
        }
        await 会话.setFiles(新文件)
      })
      .catch(记录错误)
  })

  let 更新 = (相对路径: string, 文本: string): void => {
    改动序号 += 1
    内容.set(相对路径, 文本)
    void 会话.setFiles({ [会话路径(相对路径)]: 文本 }).catch(记录错误)
    安排检查(相对路径)
    检查全部配置诊断()
  }

  connection.onDidOpenTextDocument((参数): void => {
    let ipkg路径 = 配置路径(参数.textDocument.uri)
    if (ipkg路径 !== null) {
      let { uri, languageId, version, text } = 参数.textDocument
      已打开配置.set(ipkg路径, TextDocument.create(uri, languageId, version, text))
      配置内容.set(ipkg路径, text)
      检查配置诊断(ipkg路径)
      return
    }
    let 相对路径 = 路径(参数.textDocument.uri)
    if (相对路径 === null) return
    let { uri, languageId, version, text } = 参数.textDocument
    已打开.set(相对路径, TextDocument.create(uri, languageId, version, text))
    更新(相对路径, text)
  })
  connection.onDidChangeTextDocument((参数): void => {
    let ipkg路径 = 配置路径(参数.textDocument.uri)
    if (ipkg路径 !== null) {
      let 文档 = 已打开配置.get(ipkg路径) ?? TextDocument.create(参数.textDocument.uri, 'idris-ipkg', 0, 配置内容.get(ipkg路径) ?? '')
      文档 = TextDocument.update(文档, 参数.contentChanges, 参数.textDocument.version)
      已打开配置.set(ipkg路径, 文档)
      配置内容.set(ipkg路径, 文档.getText())
      检查配置诊断(ipkg路径)
      return
    }
    let 相对路径 = 路径(参数.textDocument.uri)
    if (相对路径 === null) return
    let 文档 = 已打开.get(相对路径) ?? TextDocument.create(参数.textDocument.uri, 'idris', 0, 内容.get(相对路径) ?? '')
    // 支持增量和全文两种修改。
    文档 = TextDocument.update(文档, 参数.contentChanges, 参数.textDocument.version)
    已打开.set(相对路径, 文档)
    更新(相对路径, 文档.getText())
  })
  connection.onDidCloseTextDocument((参数): void => {
    let ipkg路径 = 配置路径(参数.textDocument.uri)
    if (ipkg路径 !== null) {
      已打开配置.delete(ipkg路径)
      return
    }
    let 相对路径 = 路径(参数.textDocument.uri)
    if (相对路径 !== null) 已打开.delete(相对路径)
  })

  // 新建的文件：记下路径的大小写，内容随后由 didOpen 送来。
  connection.workspace.onDidCreateFiles((参数): void => {
    for (let { uri } of 参数.files) {
      let 相对路径 = 路径(uri)
      if (相对路径 !== null) 新建路径.add(相对路径)
    }
  })

  // 删除的文件：从工作区和 Idris 的虚拟文件系统里去掉，清空它的诊断，重新检查打开的文档（可能导入了它）。
  connection.workspace.onDidDeleteFiles((参数): void => {
    let 删除: string[] = []
    for (let { uri } of 参数.files) {
      let ipkg路径 = 配置路径(uri)
      if (ipkg路径 !== null && 配置内容.has(ipkg路径)) {
        配置内容.delete(ipkg路径)
        已打开配置.delete(ipkg路径)
        void connection.sendDiagnostics({ uri: 地址(ipkg路径), diagnostics: [] })
        continue
      }
      let 相对路径 = 路径(uri)
      if (相对路径 === null || 内容.has(相对路径) === false) continue
      内容.delete(相对路径)
      新建路径.delete(相对路径)
      已打开.delete(相对路径)
      待检查.delete(相对路径)
      诊断表.delete(相对路径)
      高亮缓存.delete(相对路径)
      删除.push(相对路径)
    }
    if (删除.length === 0) return
    改动序号 += 1
    void 会话.removeFiles(删除.map(会话路径)).catch(记录错误)
    for (let 相对路径 of 删除) void connection.sendDiagnostics({ uri: 地址(相对路径), diagnostics: [] })
    for (let 入口 of 诊断表.keys()) {
      for (let 相对路径 of 删除) 诊断表.get(入口)?.delete(相对路径)
    }
    for (let 相对路径 of 已打开.keys()) 安排检查(相对路径)
    检查全部配置诊断()
  })

  // 查询 -------------------------------------------------------------------

  connection.onHover(async (参数): Promise<Hover | null> => {
    let 相对路径 = 路径(参数.textDocument.uri)
    if (相对路径 === null) return null
    // 注释里没有类型信息，不必等 Idris（启动时它可能还在下载）。
    if (在注释里(相对路径, 参数.position)) return null
    try {
      await 空闲()
      let 信息 = await 会话.typeAt(会话路径(相对路径), 会话位置(相对路径, 参数.position))
      if (信息 === null) return 语法悬停(相对路径, 参数.position)
      let 部分 = [富文本转Markdown(信息.type)]
      if (信息.unreduced !== null) 部分.push('Before reduction:\n' + 富文本转Markdown(信息.unreduced))
      if (信息.docs !== null) 部分.push(信息.docs.text)
      return { contents: { kind: 'markdown', value: 部分.join('\n\n---\n\n') }, range: 转范围(相对路径, 信息.range) }
    } catch (错误) {
      记录错误(错误)
      return null
    }
  })

  // 行注释（-- 和文档注释 |||）。不处理块注释和字符串里的 --，宁可多查一次。
  function 在注释里(相对路径: string, 位置: { line: number; character: number }): boolean {
    let 文本 = 行文本(相对路径, 位置.line)
    let 注释 = /^\s*(?:\|\|\||--)/.test(文本) ? 文本.search(/\S/) : 文本.search(/(?:^|[\s(])--(?![!#$%&*+./<=>?@\\^|~:])/)
    return 注释 >= 0 && 位置.character >= 注释
  }

  // Idris 没有类型信息的位置：module/import 后的模块名，以及关键字。
  function 语法悬停(相对路径: string, 位置: { line: number; character: number }): Hover | null {
    let 文本 = 行文本(相对路径, 位置.line)
    let 模块行 = /^(\s*(?:module|import(?:\s+public)?)\s+)([\p{L}\p{N}_'.]+)/u.exec(文本)
    if (模块行 !== null) {
      let 起 = (模块行[1] ?? '').length
      let 止 = 起 + (模块行[2] ?? '').length
      if (位置.character >= 起 && 位置.character <= 止)
        return {
          contents: { kind: 'markdown', value: '```idris\nmodule ' + 模块行[2] + '\n```' },
          range: { start: { line: 位置.line, character: 起 }, end: { line: 位置.line, character: 止 } },
        }
    }
    // 注释和文档注释里的词不当作关键字。
    if (在注释里(相对路径, 位置)) return null
    for (let 匹配 of 文本.matchAll(/[A-Za-z_][\w']*/g)) {
      let 起 = 匹配.index
      let 止 = 起 + 匹配[0].length
      if (位置.character < 起 || 位置.character > 止) continue
      let 说明 = 关键字说明[匹配[0]]
      if (说明 === undefined) return null
      return {
        contents: { kind: 'markdown', value: '```idris\n' + 匹配[0] + '\n```\n\n---\n\nKeyword: ' + 说明 },
        range: { start: { line: 位置.line, character: 起 }, end: { line: 位置.line, character: 止 } },
      }
    }
    return null
  }

  connection.onDefinition(async (参数): Promise<Location[]> => {
    let 相对路径 = 路径(参数.textDocument.uri)
    if (相对路径 === null) return []
    try {
      await 空闲()
      let 目标 = await 会话.definition(会话路径(相对路径), 会话位置(相对路径, 参数.position))
      let 结果: Location[] = []
      for (let 项 of 目标) {
        let 位置 = 项.location
        if (位置 === null) continue
        let 目标文件 = 位置.file !== null ? 工作区路径(位置.file) : null
        if (目标文件 !== null && 内容.has(目标文件)) 结果.push({ uri: 地址(目标文件), range: 转范围(目标文件, 位置) })
        else if (项.librarySource !== null && options.librarySources !== undefined) {
          let 库 = options.librarySources
          let 文本 = await 库.read(项.librarySource).catch((): string | null => null)
          if (文本 === null) continue
          let 范围 = 名字范围(文本, 位置, 项.name)
          let 行 = 文本.split('\n')
          结果.push({
            uri: 库.uri(项.librarySource),
            range: {
              start: { line: 范围.line - 1, character: 转UTF16(行[范围.line - 1] ?? '', 范围.column - 1) },
              end: { line: 范围.endLine - 1, character: 转UTF16(行[范围.endLine - 1] ?? '', 范围.endColumn - 1) },
            },
          })
        }
      }
      return 结果
    } catch (错误) {
      记录错误(错误)
      return []
    }
  })

  connection.languages.semanticTokens.on(async (参数) => {
    let 相对路径 = 路径(参数.textDocument.uri)
    let 构建 = new SemanticTokensBuilder()
    if (相对路径 === null) return 构建.build()
    try {
      let { 文本: 源码, 区间 } = await 当前高亮(相对路径)
      let 源码行 = 源码.split('\n')
      // LSP 的语义标记不能跨行、不能重叠，并且要按位置排序。
      let 单行: { 行: number; 起: number; 止: number; 种类: number }[] = []
      for (let 项 of 区间) {
        let 种类 = 种类编号[项.kind]
        for (let 行 = 项.range.line - 1; 行 <= 项.range.endLine - 1; 行++) {
          let 文本 = 源码行[行] ?? ''
          let 起 = 行 === 项.range.line - 1 ? 转UTF16(文本, 项.range.column - 1) : 0
          let 止 = 行 === 项.range.endLine - 1 ? 转UTF16(文本, 项.range.endColumn - 1) : 文本.length
          if (止 > 起) 单行.push({ 行, 起, 止, 种类 })
        }
      }
      单行.sort((甲, 乙): number => 甲.行 - 乙.行 || 甲.起 - 乙.起)
      let 上一个 = { 行: -1, 止: 0 }
      for (let 项 of 单行) {
        if (项.行 === 上一个.行 && 项.起 < 上一个.止) continue
        构建.push(项.行, 项.起, 项.止 - 项.起, 项.种类, 0)
        上一个 = 项
      }
    } catch (错误) {
      记录错误(错误)
    }
    return 构建.build()
  })

  // 优先用检查时缓存的高亮；内容已经变了就等正在排定的检查结束再取，最后才单独查询。
  async function 当前高亮(相对路径: string): Promise<{ 文本: string; 区间: SemanticToken[] }> {
    let 缓存 = 高亮缓存.get(相对路径)
    if (缓存 !== undefined && 缓存.文本 === 内容.get(相对路径)) return 缓存
    await 空闲()
    缓存 = 高亮缓存.get(相对路径)
    if (缓存 !== undefined && 缓存.文本 === 内容.get(相对路径)) return 缓存
    let 文本 = 内容.get(相对路径) ?? ''
    return { 文本, 区间: await 会话.highlight(会话路径(相对路径)) }
  }

  // 代码操作 ---------------------------------------------------------------
  // 按光标处的内容列出 Idris 的交互式编辑。客户端支持延迟计算时只在选中后才运行 Idris
  // （表达式搜索、生成定义可能较慢），否则当场计算并去掉失败的项。

  type 编辑种类 =
    'case-split' | 'add-clause' | 'generate-def' | 'expr-search' | 'make-lemma' | 'make-case' | 'make-with' | 'intro'
  type 操作数据 = { 种类: 编辑种类; 文件: string; 位置: SourcePosition }

  function 转文本修改(文件: string, 修改: SourceEdit[]): TextEdit[] {
    return 修改.map((项): TextEdit => ({ range: 转范围(文件, 项.range), newText: 项.newText }))
  }

  async function 计算编辑(数据: 操作数据): Promise<SourceEdit[]> {
    let { 种类, 文件, 位置 } = 数据
    let 会话文件 = 会话路径(文件)
    switch (种类) {
      case 'case-split':
        return await 会话.caseSplit(会话文件, 位置)
      case 'add-clause':
        return await 会话.addClause(会话文件, 位置)
      case 'generate-def':
        return (await 会话.generateDefinition(会话文件, 位置))[0] ?? []
      case 'expr-search':
        return (await 会话.searchExpression(会话文件, 位置))[0] ?? []
      case 'make-lemma':
        return await 会话.makeLemma(会话文件, 位置)
      case 'make-case':
        return await 会话.makeCase(会话文件, 位置)
      case 'make-with':
        return await 会话.makeWith(会话文件, 位置)
      case 'intro':
        return (await 会话.intro(会话文件, 位置))[0] ?? []
    }
  }

  function 带编辑(操作: CodeAction, 文件: string, 修改: SourceEdit[]): CodeAction {
    return { ...操作, edit: { changes: { [地址(文件)]: 转文本修改(文件, 修改) } } }
  }

  connection.onCodeAction(async (参数): Promise<CodeAction[]> => {
    let 文件 = 路径(参数.textDocument.uri)
    if (文件 === null) return []
    let 位置 = 会话位置(文件, 参数.range.start)
    let 词 = 位置上的词(内容.get(文件) ?? '', 位置)
    if (词 === null) return []
    let 行 = 行文本(文件, 位置.line - 1)
    let 候选: { 标题: string; 种类: 编辑种类; 类别: string }[] = []
    let 立即: CodeAction[] = []
    if (词.词.startsWith('?')) {
      let 洞 = 词.词
      候选.push(
        { 标题: `Fill ${洞} by expression search`, 种类: 'expr-search', 类别: CodeActionKind.QuickFix },
        { 标题: `Lift ${洞} to a top-level lemma`, 种类: 'make-lemma', 类别: CodeActionKind.RefactorRewrite },
        {
          标题: `Replace the clause with a case block on ${洞}`,
          种类: 'make-case',
          类别: CodeActionKind.RefactorRewrite,
        },
        {
          标题: `Replace the clause with a with block on ${洞}`,
          种类: 'make-with',
          类别: CodeActionKind.RefactorRewrite,
        },
      )
      // 客户端支持延迟计算时，列表只根据文本得出、立即返回：列表请求如果排在后台检查后面，
      // 检查结束、诊断更新时编辑器会重新请求，用户刚打开的菜单就被替换掉了。
      if (支持延迟编辑 === true)
        候选.push({ 标题: `Refine ${洞} with a constructor`, 种类: 'intro', 类别: CodeActionKind.QuickFix })
      else
        try {
          for (let 修改 of await 会话.intro(会话路径(文件), 位置))
            立即.push(
              带编辑({ title: `Refine ${洞} to ${修改[0]?.newText ?? ''}`, kind: CodeActionKind.QuickFix }, 文件, 修改),
            )
        } catch {
          // 这个洞的类型没有可用的构造器。
        }
    } else if (
      new RegExp(`^\\s*${转义正则(词.词)}\\s*:`).test(行) &&
      词.范围.column - 1 === 行.length - 行.trimStart().length
    ) {
      // 类型声明行上的名字：还没有定义时可以补子句或生成定义。
      if (已有定义(文件, 词.词, 位置.line) === false)
        候选.push(
          { 标题: `Generate a definition of ${词.词}`, 种类: 'generate-def', 类别: CodeActionKind.QuickFix },
          { 标题: `Add a clause for ${词.词}`, 种类: 'add-clause', 类别: CodeActionKind.QuickFix },
        )
    } else {
      // 子句左侧（= 之前、不是函数名本身）的变量可以拆分情况。
      let 等号 = [...行].findIndex(
        (字符, 下标, 全部): boolean => 字符 === '=' && 全部[下标 + 1] !== '=' && 全部[下标 - 1] !== '=',
      )
      let 首词结束 = 行.length - 行.trimStart().length + (行.trimStart().split(/\s/)[0]?.length ?? 0)
      if (等号 !== -1 && 词.范围.column - 1 < 等号 && 词.范围.column - 1 >= 首词结束 && /^\p{Ll}|^_/u.test(词.词))
        候选.push({ 标题: `Case split on ${词.词}`, 种类: 'case-split', 类别: CodeActionKind.RefactorRewrite })
    }
    // 表达式搜索和生成定义是这两处最常用的操作，标为首选（编辑器的“自动修复”会选它们）。
    let 延迟 = 候选.map((项): CodeAction => ({
      title: 项.标题,
      kind: 项.类别,
      ...(项.种类 === 'expr-search' || 项.种类 === 'generate-def' ? { isPreferred: true } : {}),
      data: { 种类: 项.种类, 文件, 位置 } satisfies 操作数据,
    }))
    if (支持延迟编辑 === true) return [...延迟, ...立即]
    let 已计算: CodeAction[] = []
    for (let 操作 of 延迟) {
      try {
        let { data: 数据, ...其余 } = 操作
        已计算.push(带编辑(其余, 文件, await 计算编辑(数据 as 操作数据)))
      } catch {
        // Idris 无法完成的操作不列出。
      }
    }
    return [...已计算, ...立即]
  })

  connection.onCodeActionResolve(async (操作): Promise<CodeAction> => {
    let 数据 = 操作.data as 操作数据 | undefined
    if (数据 === undefined) return 操作
    try {
      return 带编辑(操作, 数据.文件, await 计算编辑(数据))
    } catch (错误) {
      // 用通知而不是请求：不是所有客户端都处理 window/showMessageRequest。
      let 消息 = 错误 instanceof Error ? 错误.message : String(错误)
      connection.console.warn(消息)
      void connection.sendNotification('window/showMessage', { type: 2, message: 消息 })
      return 操作
    }
  })

  function 转义正则(文本: string): string {
    return 文本.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  // 声明之后是否已经有以这个名字开头的子句。
  function 已有定义(文件: string, 名字: string, 声明行: number): boolean {
    let 模式 = new RegExp(`^\\s*${转义正则(名字)}(\\s|$)`)
    return (内容.get(文件) ?? '')
      .split('\n')
      .slice(声明行)
      .some((行): boolean => 模式.test(行) && /^\s*\S+\s*:/.test(行) === false)
  }

  // 补全 -------------------------------------------------------------------

  const 关键字 = [
    'module',
    'import',
    'public',
    'export',
    'private',
    'data',
    'record',
    'interface',
    'implementation',
    'where',
    'let',
    'in',
    'case',
    'of',
    'if',
    'then',
    'else',
    'do',
    'with',
    'namespace',
    'parameters',
    'mutual',
    'total',
    'partial',
    'covering',
    'constructor',
    'auto',
    'default',
    'impossible',
    'rewrite',
  ]
  const 补全种类: Record<CompletionKind, CompletionItemKind> = {
    local: CompletionItemKind.Variable,
    function: CompletionItemKind.Function,
    type: CompletionItemKind.Class,
    constructor: CompletionItemKind.Constructor,
  }

  // 项目配置（自定义请求）：读取工作区 .ipkg 配置（入口模块、sourcedir、依赖等）。
  connection.onRequest('idris2/projectConfig', (): ProjectConfigResult => 当前项目配置())

  // 编译（自定义请求）：把文档所在模块（或 .ipkg 指定的入口）的 main 编译成浏览器用的 JavaScript，由客户端决定怎么运行。
  connection.onRequest('idris2/compile', async (参数?: Partial<CompileParams>): Promise<CompileResult> => {
    let 相对路径 = 参数?.textDocument?.uri ? 路径(参数.textDocument.uri) : 当前项目配置().mainFile
    if (相对路径 === null || 内容.has(相对路径) === false)
      throw new ResponseError(ErrorCodes.InvalidParams, `Unknown document: ${相对路径 ?? 参数?.textDocument?.uri ?? ''}`)
    try {
      return { javascript: await 会话.compile(会话路径(相对路径)) }
    } catch (错误) {
      throw new ResponseError(LSPErrorCodes.RequestFailed, 错误 instanceof Error ? 错误.message : String(错误))
    }
  })

  // 求值（自定义请求）：在文档所在模块的上下文里规约一个表达式，与 Idris REPL 相同。
  connection.onRequest('idris2/evaluate', async (参数: EvaluateParams): Promise<EvaluateResult> => {
    let 相对路径 = 路径(参数.textDocument.uri)
    if (相对路径 === null || 内容.has(相对路径) === false)
      throw new ResponseError(ErrorCodes.InvalidParams, 'Unknown document')
    try {
      let 结果 = await 会话.evaluate(会话路径(相对路径), 参数.expression)
      return { value: 结果.value.text, type: 结果.type?.text ?? null }
    } catch (错误) {
      throw new ResponseError(LSPErrorCodes.RequestFailed, 错误 instanceof Error ? 错误.message : String(错误))
    }
  })

  connection.onCompletion(async (参数): Promise<CompletionItem[]> => {
    let 文件 = 路径(参数.textDocument.uri)
    if (文件 === null) return []
    let 位置 = 会话位置(文件, 参数.position)
    try {
      let 条目 = await 会话.complete(会话路径(文件), 位置)
      let 结果: CompletionItem[] = 条目.map((项, 下标): CompletionItem => ({
        label: 项.label,
        kind: 补全种类[项.kind],
        ...(项.type === null ? {} : { detail: 项.type }),
        ...(项.kind === 'local' ? {} : { labelDetails: { description: 项.name } }),
        sortText: String(下标).padStart(5, '0'),
      }))
      // 没有命名空间限定时补上关键字。
      let 行 = 行文本(文件, 参数.position.line).slice(0, 参数.position.character)
      if (/\.[\p{L}\p{N}_']*$/u.test(行) === false)
        for (let 词 of 关键字) 结果.push({ label: 词, kind: CompletionItemKind.Keyword, sortText: '9' + 词 })
      return 结果
    } catch (错误) {
      记录错误(错误)
      return []
    }
  })

  connection.onShutdown(async (): Promise<void> => {
    clearTimeout(计时器)
    await 检查中
  })
}
