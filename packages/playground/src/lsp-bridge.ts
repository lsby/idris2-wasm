import * as monaco from 'monaco-editor'
import { MonacoLanguageClient } from 'monaco-languageclient'
import { BrowserMessageReader, BrowserMessageWriter } from 'vscode-languageclient/browser'
import {
  startBrowserLanguageServer,
  type CompileResult,
  type EvaluateResult,
  type ProjectConfigResult,
} from '@lsby/idris2-wasm/lsp/browser'
import type { SessionTrace } from '@lsby/idris2-wasm/browser'

/** 性能计时：LSP 请求从客户端发出到收到回答的耗时，以及会话里每个排队任务的等待和执行时间。 */
export type TimingEntry =
  | { kind: 'lsp'; at: number; method: string; ms: number }
  | { kind: 'session'; at: number; trace: SessionTrace }

const 计时上限 = 2000
export const timings: TimingEntry[] = []
function 记录计时(项: TimingEntry): void {
  timings.push(项)
  if (timings.length > 计时上限) timings.splice(0, timings.length - 计时上限)
  if (localStorage.getItem('idris2-wasm-playground:trace') === '1') {
    if (项.kind === 'lsp') console.debug(`[lsp] ${项.method} ${项.ms.toFixed(0)} ms`)
    else {
      let t = 项.trace
      let 命令 = t.requests.map((r) => `${r.command} ${r.ms.toFixed(0)}`).join(', ')
      console.debug(`[session] ${t.task} wait ${t.waitMs.toFixed(0)} run ${t.runMs.toFixed(0)} ms${命令 ? ` (${命令})` : ''}`)
    }
  }
}

export interface IdrisLspOptions {
  rootUri: string
  files: Record<string, string>
  distUrl?: string
  onDownloadProgress?: (progress: { loaded: number; total: number }) => void
  onServerError?: (message: string) => void
  onDiagnostics?: () => void
}

export interface IdrisLspHandle {
  client: MonacoLanguageClient
  evaluate: (uri: string, expression: string) => Promise<EvaluateResult>
  compile: (uri?: string) => Promise<CompileResult>
  getProjectConfig: () => Promise<ProjectConfigResult>
}

function findModel(url: string): monaco.editor.ITextModel | undefined {
  return monaco.editor.getModels().find((m) => m.uri.toString(true).toLowerCase() === url.toLowerCase())
}

/**
 * 跳转到标准库定义时，LSP 返回的是发行包里的 http(s) 源码 URL。
 * 在结果交给 MonacoLanguageClient 之前先拉取源码并创建只读模型，保证跳转直接可用。
 */
async function prepareLibraryModels(message: unknown): Promise<void> {
  if (!message || typeof message !== 'object') return
  const result = (message as { result?: unknown }).result
  const locations = Array.isArray(result) ? result : result && typeof result === 'object' ? [result] : []
  for (const loc of locations) {
    if (!loc || typeof loc !== 'object') continue
    const record = loc as { uri?: unknown; targetUri?: unknown }
    const uri = typeof record.uri === 'string' ? record.uri : typeof record.targetUri === 'string' ? record.targetUri : null
    if (!uri || !/^https?:/.test(uri) || findModel(uri)) continue
    const res = await fetch(uri).catch(() => null)
    if (res?.ok) {
      monaco.editor.createModel(await res.text(), 'idris', monaco.Uri.parse(uri))
    }
  }
}

/**
 * 启动浏览器内 Idris2 LSP 服务器并连接到 VS Code Workbench 的 MonacoLanguageClient。
 */
export async function startIdrisLsp(options: IdrisLspOptions): Promise<IdrisLspHandle> {
  const serverChannel = new MessageChannel()
  const clientChannel = new MessageChannel()

  startBrowserLanguageServer(serverChannel.port1, {
    rootUri: options.rootUri,
    files: options.files,
    ...(options.distUrl ? { distUrl: options.distUrl } : {}),
    onDownloadProgress: options.onDownloadProgress,
    onTrace: (trace) => 记录计时({ kind: 'session', at: performance.now(), trace }),
  })

  // 客户端发出的请求：id → 方法与发出时间。
  const 进行中 = new Map<number | string, { method: string; start: number }>()

  let forwardChain = Promise.resolve()

  serverChannel.port2.onmessage = (event) => {
    const data = event.data as { method?: string; params?: { type?: number; message?: string } } | undefined
    if (data?.method === 'window/logMessage' && data.params?.type === 1 && data.params.message) {
      console.error(data.params.message)
      options.onServerError?.(data.params.message.split('\n')[0])
    }
    const 回答 = event.data as { id?: number | string; method?: string } | undefined
    if (回答?.id !== undefined && 回答.method === undefined) {
      const 请求 = 进行中.get(回答.id)
      if (请求 !== undefined) {
        进行中.delete(回答.id)
        记录计时({ kind: 'lsp', at: performance.now(), method: 请求.method, ms: performance.now() - 请求.start })
      }
    }
    // 只算 .idr 的诊断：它们在 Idris 检查完之后才发布。.ipkg 的诊断由服务器直接根据文本算出，
    // 打开第一个文件时就会发布，那时 Idris 可能还没开始下载。
    const 诊断 = event.data as { method?: string; params?: { uri?: string } } | undefined
    if (诊断?.method === 'textDocument/publishDiagnostics' && 诊断.params?.uri?.endsWith('.idr') === true) {
      options.onDiagnostics?.()
    }
    forwardChain = forwardChain.then(async () => {
      await prepareLibraryModels(data)
      clientChannel.port1.postMessage(data)
    })
  }

  clientChannel.port1.onmessage = (event) => {
    const 请求 = event.data as { id?: number | string; method?: string } | undefined
    if (请求?.id !== undefined && typeof 请求.method === 'string')
      进行中.set(请求.id, { method: 请求.method, start: performance.now() })
    else if (请求?.method === 'textDocument/didChange') 记录计时({ kind: 'lsp', at: performance.now(), method: 'didChange', ms: 0 })
    serverChannel.port2.postMessage(event.data)
  }

  clientChannel.port2.start()

  const reader = new BrowserMessageReader(clientChannel.port2)
  const writer = new BrowserMessageWriter(clientChannel.port2)

  const client = new MonacoLanguageClient({
    id: 'idris2',
    name: 'Idris 2 Language Server',
    clientOptions: {
      documentSelector: [{ language: 'idris' }, { language: 'idris-ipkg' }],
    },
    messageTransports: { reader, writer },
  })

  await client.start()

  return {
    client,
    evaluate: (uri: string, expression: string) =>
      client.sendRequest<EvaluateResult>('idris2/evaluate', {
        textDocument: { uri },
        expression,
      }),
    compile: (uri?: string) =>
      client.sendRequest<CompileResult>('idris2/compile', uri ? { textDocument: { uri } } : {}),
    getProjectConfig: () => client.sendRequest<ProjectConfigResult>('idris2/projectConfig'),
  }
}
