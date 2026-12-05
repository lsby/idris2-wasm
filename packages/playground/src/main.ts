import './style.css'
import '@codingame/monaco-vscode-theme-defaults-default-extension'
import '@codingame/monaco-vscode-language-pack-zh-hans'

import * as monaco from 'monaco-editor'
import { getService, IEditorService, initialize } from '@codingame/monaco-vscode-api/services'
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri'
import getConfigurationServiceOverride from '@codingame/monaco-vscode-configuration-service-override'
import getExplorerServiceOverride from '@codingame/monaco-vscode-explorer-service-override'
import getExtensionsServiceOverride from '@codingame/monaco-vscode-extensions-service-override'
import getFilesServiceOverride from '@codingame/monaco-vscode-files-service-override'
import getKeybindingsServiceOverride from '@codingame/monaco-vscode-keybindings-service-override'
import getLanguagesServiceOverride from '@codingame/monaco-vscode-languages-service-override'
import getLifecycleServiceOverride from '@codingame/monaco-vscode-lifecycle-service-override'
import getLocalizationServiceOverride from '@codingame/monaco-vscode-localization-service-override'
import getModelServiceOverride from '@codingame/monaco-vscode-model-service-override'
import getTextMateServiceOverride from '@codingame/monaco-vscode-textmate-service-override'
import getThemeServiceOverride from '@codingame/monaco-vscode-theme-service-override'
import getWorkbenchServiceOverride from '@codingame/monaco-vscode-workbench-service-override'
import { getSession } from '@lsby/idris2-wasm/browser'

import { registerIdrisLanguageExtension } from './idris-extension'
import { startIdrisLsp, timings, type IdrisLspHandle } from './lsp-bridge'
import { registerPlaygroundExtension } from './playground-panel'
import { readWorkspaceIdrisFiles, resetWorkspaceToSamples, setupVirtualFileSystem, WORKSPACE_ROOT } from './virtual-fs'

self.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === 'TextMateWorker') {
      return new Worker(
        new URL('@codingame/monaco-vscode-textmate-service-override/worker', import.meta.url),
        { type: 'module' },
      )
    }
    return new Worker(
      new URL('monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url),
      { type: 'module' },
    )
  },
}

const LOCALE_STORAGE_KEY = 'idris2-wasm-playground:locale'

let allowLeave = false
addEventListener('beforeunload', (event) => {
  if (allowLeave) return
  event.preventDefault()
  event.returnValue = ''
})

function leaveAndReload(): void {
  allowLeave = true
  location.reload()
}

const loadingRoot = document.getElementById('loading') as HTMLDivElement
const loadingTitle = document.getElementById('loading-title') as HTMLDivElement
const loadingBar = document.getElementById('loading-bar') as HTMLProgressElement
const loadingDetail = document.getElementById('loading-detail') as HTMLDivElement
const loadingError = document.getElementById('loading-error') as HTMLDivElement
const loadingRetry = document.getElementById('loading-retry') as HTMLButtonElement

loadingRetry.addEventListener('click', () => leaveAndReload())

async function ensureCrossOriginIsolation(): Promise<void> {
  if (globalThis.crossOriginIsolated === true) {
    sessionStorage.removeItem('coi-reloaded')
    return
  }
  loadingTitle.textContent = '正在启用跨源隔离…'
  loadingDetail.textContent = '需要跨源隔离（SharedArrayBuffer）以运行 WebAssembly，正在注册服务并刷新…'
  if ('serviceWorker' in navigator && sessionStorage.getItem('coi-reloaded') === null) {
    await navigator.serviceWorker.register(new URL('coi-serviceworker.js', document.baseURI))
    await navigator.serviceWorker.ready
    sessionStorage.setItem('coi-reloaded', '1')
    leaveAndReload()
  } else {
    loadingTitle.textContent = '这个浏览器无法运行 Idris'
    loadingBar.hidden = true
    loadingDetail.textContent =
      '需要跨源隔离（SharedArrayBuffer）。请使用最新版的 Chrome、Edge 或 Firefox，并且不要在无痕模式下打开。'
  }
  await new Promise(() => {})
}

let isReady = false
let hasFailed = false

function showStartupFailure(message: string): void {
  if (isReady || hasFailed) return
  hasFailed = true
  const firstLine = message.split('\n')[0]
  loadingTitle.textContent = 'Idris 启动失败'
  loadingBar.hidden = true
  loadingDetail.hidden = true
  loadingError.textContent = `${firstLine}\n请检查网络连接后重试；已下载完的文件会从浏览器缓存读取。`
  loadingError.hidden = false
  loadingRetry.hidden = false
}

async function bootstrap(): Promise<void> {
  await ensureCrossOriginIsolation()
  await setupVirtualFileSystem()

  const container = document.getElementById('workbench')
  if (!container) {
    throw new Error('找不到 #workbench 挂载节点')
  }

  await initialize(
    {
      ...getConfigurationServiceOverride(),
      ...getFilesServiceOverride(),
      ...getModelServiceOverride(),
      ...getThemeServiceOverride(),
      ...getTextMateServiceOverride(),
      ...getLanguagesServiceOverride(),
      ...getKeybindingsServiceOverride(),
      ...getLifecycleServiceOverride(),
      ...getExtensionsServiceOverride(),
      ...getExplorerServiceOverride(),
      ...getWorkbenchServiceOverride(),
      ...getLocalizationServiceOverride({
        availableLanguages: [
          { locale: 'zh-cn', languageName: '简体中文' },
          { locale: 'en', languageName: 'English' },
        ],
        async setLocale(id: string) {
          localStorage.setItem(LOCALE_STORAGE_KEY, id)
          leaveAndReload()
        },
        async clearLocale() {
          localStorage.removeItem(LOCALE_STORAGE_KEY)
          leaveAndReload()
        },
      }),
    },
    container,
    {
      workspaceProvider: {
        trusted: true,
        workspace: {
          folderUri: WORKSPACE_ROOT,
        },
        async open() {
          return false
        },
      },
      configurationDefaults: {
        'workbench.colorTheme': 'Dark+',
        'workbench.iconTheme': 'idris-icons',
        'workbench.hover.delay': 3000,
        'files.autoSave': 'afterDelay',
        'editor.semanticHighlighting.enabled': true,
      },
      productConfiguration: {
        nameShort: 'Idris 2 Playground',
        nameLong: 'Idris 2 WebAssembly Playground (VS Code)',
      },
    },
  )

  await registerIdrisLanguageExtension()

  let lspHandle: IdrisLspHandle | null = null
  const panelController = await registerPlaygroundExtension({
    workspaceRoot: WORKSPACE_ROOT,
    getLsp: () => lspHandle,
    onResetProject: async () => {
      await resetWorkspaceToSamples()
      leaveAndReload()
    },
  })

  const workspaceFiles = await readWorkspaceIdrisFiles()
  const build = __PLAYGROUND_BUILD__
  const distUrl = import.meta.env.DEV
    ? undefined
    : new URL(`idris2-wasm/${build.runtimeDir}/`, document.baseURI).href

  const toMB = (bytes: number) => (bytes / 1048576).toFixed(1)

  lspHandle = await startIdrisLsp({
    rootUri: `${WORKSPACE_ROOT.toString(true)}/`,
    files: workspaceFiles,
    distUrl,
    onDownloadProgress: ({ loaded, total }) => {
      if (hasFailed) return
      loadingBar.max = total
      loadingBar.value = loaded
      if (loaded < total) {
        loadingTitle.textContent = `正在下载 Idris：${toMB(loaded)} / ${toMB(total)} MB`
        loadingDetail.textContent = '首次打开需要下载约 40 MB 的运行时和标准库，之后浏览器会缓存。'
      } else {
        loadingTitle.textContent = '正在启动 Idris…'
        loadingDetail.textContent = '下载完成，正在初始化 WebAssembly 运行时…'
      }
    },
    onServerError: (msg) => {
      if (isReady) {
        panelController.setStatus(`$(error) Idris 出错：${msg}`)
      } else {
        showStartupFailure(msg)
      }
    },
    onDiagnostics: () => {
      if (!isReady) {
        isReady = true
        loadingRoot.hidden = true
        document.body.dataset.ready = 'true'
      }
      panelController.setStatus('$(check) Idris 2 · 已检查')
    },
  })

  getSession()
    .start()
    .then(() => {
      if (hasFailed || isReady) return
      loadingTitle.textContent = '正在加载标准库并检查…'
      loadingDetail.textContent = '正在读取 Prelude / base 标准库并执行首次类型检查，请稍候…'
      loadingBar.removeAttribute('value')
      panelController.setStatus('$(sync~spin) Idris 2 · 检查中…')
    })
    .catch((err) => showStartupFailure(err instanceof Error ? err.message : String(err)))

  const editorService = await getService(IEditorService)
  const initialFile =
    ['src/Main.idr', 'Main.idr'].find((f) => f in workspaceFiles) ??
    Object.keys(workspaceFiles).find((f) => f.endsWith('.idr')) ??
    Object.keys(workspaceFiles)[0]
  if (initialFile) {
    await editorService.openEditor({
      resource: URI.joinPath(WORKSPACE_ROOT, initialFile),
    })
  }
  await panelController.revealPanel()

  ;(window as unknown as Record<string, unknown>).idrisPlayground = {
    monaco,
    lsp: lspHandle,
    timings,
    workspaceRoot: WORKSPACE_ROOT,
    openFile: (relPath: string) =>
      editorService.openEditor({
        resource: URI.joinPath(WORKSPACE_ROOT, relPath),
      }),
  }
}

void bootstrap()
