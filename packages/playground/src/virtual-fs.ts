import { getService, IFileService } from '@codingame/monaco-vscode-api/services'
import { VSBuffer } from '@codingame/monaco-vscode-api/vscode/vs/base/common/buffer'
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri'
import { createIndexedDBProviders, initFile } from '@codingame/monaco-vscode-files-service-override'
import { SAMPLE_FILES } from './project/sample'

export const WORKSPACE_ROOT = URI.file('/workspace')

const INIT_MARKER_KEY = `idris2-wasm-playground:${__PLAYGROUND_BUILD__.channel}:vfs-initialized`

async function writeSampleFilesViaFileService(fileService: IFileService): Promise<void> {
  try {
    await fileService.createFolder(WORKSPACE_ROOT)
  } catch {
    // 目录已存在时忽略
  }
  for (const [relativePath, content] of Object.entries(SAMPLE_FILES)) {
    const fileUri = URI.joinPath(WORKSPACE_ROOT, relativePath)
    await fileService.writeFile(fileUri, VSBuffer.fromString(content))
  }
  localStorage.setItem(INIT_MARKER_KEY, '1')
}

/**
 * 初始化浏览器持久化文件系统（IndexedDB）。
 * 首次打开时写入示例目录与文件；之后保留用户的全部修改与新建文件/文件夹。
 * 注意：必须在 `initialize()` 之前调用。
 */
export async function setupVirtualFileSystem(): Promise<void> {
  await createIndexedDBProviders()

  if (localStorage.getItem(INIT_MARKER_KEY) === '1') {
    return
  }

  for (const [relativePath, content] of Object.entries(SAMPLE_FILES)) {
    const fileUri = URI.joinPath(WORKSPACE_ROOT, relativePath)
    await initFile(fileUri, content)
  }
  localStorage.setItem(INIT_MARKER_KEY, '1')
}

/**
 * 确保工作区目录存在且至少包含示例文件（防止缓存状态不一致导致 /workspace 不存在），
 * 并递归读取工作区下所有 `.idr` 文件（返回相对路径 -> 内容）。
 */
export async function readWorkspaceIdrisFiles(): Promise<Record<string, string>> {
  const fileService = await getService(IFileService)
  const files: Record<string, string> = {}
  const rootPrefix = WORKSPACE_ROOT.path.endsWith('/') ? WORKSPACE_ROOT.path : `${WORKSPACE_ROOT.path}/`

  async function walk(dirUri: URI): Promise<void> {
    let stat
    try {
      stat = await fileService.resolve(dirUri)
    } catch {
      return
    }
    if (!stat.children) return
    for (const child of stat.children) {
      if (child.isDirectory) {
        await walk(child.resource)
      } else if (child.resource.path.endsWith('.idr') || child.resource.path.endsWith('.ipkg')) {
        const rel = child.resource.path.startsWith(rootPrefix)
          ? child.resource.path.slice(rootPrefix.length)
          : child.name
        const content = await fileService.readFile(child.resource)
        files[rel] = content.value.toString()
      }
    }
  }

  let rootExists = false
  try {
    rootExists = await fileService.exists(WORKSPACE_ROOT)
  } catch {
    rootExists = false
  }

  if (!rootExists) {
    await writeSampleFilesViaFileService(fileService)
  }

  await walk(WORKSPACE_ROOT)

  if (Object.keys(files).length === 0) {
    await writeSampleFilesViaFileService(fileService)
    await walk(WORKSPACE_ROOT)
  }

  return files
}

/**
 * 重置工作区为示例项目。
 */
export async function resetWorkspaceToSamples(): Promise<void> {
  const fileService = await getService(IFileService)
  try {
    const stat = await fileService.resolve(WORKSPACE_ROOT)
    for (const child of stat.children ?? []) {
      await fileService.del(child.resource, { recursive: true })
    }
  } catch {
    // 忽略目录不存在等错误
  }
  localStorage.removeItem(INIT_MARKER_KEY)
  await writeSampleFilesViaFileService(fileService)
}
