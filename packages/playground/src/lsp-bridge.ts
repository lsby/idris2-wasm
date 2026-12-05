import * as monaco from 'monaco-editor'
import { MonacoLanguageClient } from 'monaco-languageclient'
import { BrowserMessageReader, BrowserMessageWriter } from 'vscode-languageclient/browser'
import {
  startBrowserLanguageServer,
  type CompileResult,
  type EvaluateResult,
  type ProjectConfigResult,
} from '@lsby/idris2-wasm/lsp/browser'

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
  })

  let forwardChain = Promise.resolve()

  serverChannel.port2.onmessage = (event) => {
    const data = event.data as { method?: string; params?: { type?: number; message?: string } } | undefined
    if (data?.method === 'window/logMessage' && data.params?.type === 1 && data.params.message) {
      console.error(data.params.message)
      options.onServerError?.(data.params.message.split('\n')[0])
    }
    if (data?.method === 'textDocument/publishDiagnostics') {
      options.onDiagnostics?.()
    }
    forwardChain = forwardChain.then(async () => {
      await prepareLibraryModels(data)
      clientChannel.port1.postMessage(data)
    })
  }

  clientChannel.port1.onmessage = (event) => {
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
