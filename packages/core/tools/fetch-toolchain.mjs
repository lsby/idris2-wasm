import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, mkdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const DEFAULT_BASE_URL =
  'https://github.com/lsby/idris2-wasm/releases/download/toolchain-backup-2026-12-03'
const MAX_RETRIES = 3

const toolsDir = path.dirname(fileURLToPath(import.meta.url))
const coreDir = path.resolve(toolsDir, '..')
const repoRoot = path.resolve(coreDir, '..', '..')
const targetDir = path.join(repoRoot, '.toolchain', 'offline-x86_64')
const baseUrl = (process.env.IDRIS2_WASM_TOOLCHAIN_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '')

async function fileExists(filePath) {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function sha256File(filePath) {
  const hash = createHash('sha256')
  const content = await readFile(filePath)
  hash.update(content)
  return hash.digest('hex')
}

async function downloadOnce(url, destPath, expectedSha256) {
  console.log(`正在下载 ${url} ...`)
  const response = await fetch(url, { redirect: 'follow' })
  if (response.ok === false || response.body === null) {
    throw new Error(`下载失败 (${response.status} ${response.statusText}): ${url}`)
  }

  const totalBytes = Number(response.headers.get('content-length') ?? 0)
  const fileName = path.basename(destPath)
  let loadedBytes = 0
  let lastReportAt = 0
  let printedProgress = false
  const startAt = Date.now()
  const samples = [{ time: startAt, bytes: 0 }]

  const renderProgress = (force = false) => {
    const now = Date.now()
    if (force === false && now - lastReportAt < 200) return
    lastReportAt = now
    printedProgress = true
    samples.push({ time: now, bytes: loadedBytes })
    while (samples.length > 2 && now - samples[0].time > 1500) {
      samples.shift()
    }
    const base = samples[0]
    const deltaSec = Math.max((now - base.time) / 1000, 0.001)
    const speedMb = ((loadedBytes - base.bytes) / 1048576 / deltaSec).toFixed(1)
    const loadedMb = (loadedBytes / 1048576).toFixed(1)
    if (totalBytes > 0) {
      const percent = ((loadedBytes * 100) / totalBytes).toFixed(1)
      const totalMb = (totalBytes / 1048576).toFixed(1)
      process.stdout.write(`\r  ${fileName}: ${percent}% (${loadedMb} / ${totalMb} MB, ${speedMb} MB/s)   `)
    } else {
      process.stdout.write(`\r  ${fileName}: ${loadedMb} MB (${speedMb} MB/s)   `)
    }
  }

  const reader = response.body.getReader()
  const stream = new Readable({
    async read() {
      try {
        const { done, value } = await reader.read()
        if (done === true) {
          renderProgress(true)
          this.push(null)
          return
        }
        loadedBytes += value.byteLength
        renderProgress(totalBytes > 0 && loadedBytes >= totalBytes)
        this.push(value)
      } catch (error) {
        this.destroy(error instanceof Error ? error : new Error(String(error)))
      }
    },
  })

  const tmpPath = `${destPath}.tmp`
  await rm(tmpPath, { force: true })
  try {
    await pipeline(stream, createWriteStream(tmpPath))
    if (printedProgress) process.stdout.write('\n')
    if (expectedSha256 !== undefined) {
      const actual = await sha256File(tmpPath)
      if (actual !== expectedSha256) {
        throw new Error(`SHA-256 校验失败: ${fileName} (期望 ${expectedSha256}, 实际 ${actual})`)
      }
    }
    await rename(tmpPath, destPath)
  } catch (error) {
    if (printedProgress) process.stdout.write('\n')
    await rm(tmpPath, { force: true })
    throw error
  }
}

async function downloadFile(url, destPath, expectedSha256) {
  if ((await fileExists(destPath)) && expectedSha256 !== undefined) {
    const actual = await sha256File(destPath)
    if (actual === expectedSha256) {
      console.log(`已缓存且校验通过: ${path.basename(destPath)}`)
      return
    }
    console.log(`本地缓存校验不一致，重新下载: ${path.basename(destPath)}`)
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      await downloadOnce(url, destPath, expectedSha256)
      return
    } catch (error) {
      if (attempt >= MAX_RETRIES) throw error
      const delaySec = (attempt + 1) * 2
      const msg = error instanceof Error ? error.message : String(error)
      console.warn(`下载出错（${msg}），${delaySec} 秒后进行第 ${attempt + 1}/${MAX_RETRIES} 次重试...`)
      await new Promise((resolve) => setTimeout(resolve, delaySec * 1000))
    }
  }
}

async function readVersions() {
  const raw = await readFile(path.join(coreDir, 'scripts', 'versions.sh'), 'utf8')
  const versions = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq !== -1) versions[trimmed.slice(0, eq)] = trimmed.slice(eq + 1)
  }
  return versions
}

async function main() {
  await mkdir(targetDir, { recursive: true })
  const manifestPath = path.join(targetDir, 'manifest.json')
  await downloadFile(`${baseUrl}/manifest.json`, manifestPath)

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const versions = await readVersions()
  const checks = [
    ['idrisRevision', 'IDRIS_REVISION'],
    ['chezRevision', 'CHEZ_REVISION'],
    ['emsdkRevision', 'EMSDK_REVISION'],
    ['emscriptenVersion', 'EMSCRIPTEN_VERSION'],
  ]
  for (const [field, key] of checks) {
    if (manifest[field] !== versions[key]) {
      throw new Error(
        `离线工具链版本与 scripts/versions.sh 不一致 (${field}: ${manifest[field]} !== ${versions[key]})`,
      )
    }
  }

  const files = [...(manifest.archives ?? []), manifest.sdkFilesManifest].filter(Boolean)
  for (const entry of files) {
    const dest = path.join(targetDir, entry.path)
    await mkdir(path.dirname(dest), { recursive: true })
    await downloadFile(`${baseUrl}/${entry.path}`, dest, entry.sha256)
  }

  console.log(`离线工具链已就绪: ${targetDir}`)
  console.log('接下来请在 WSL 中执行: wsl bash -lc "pnpm run build:wasm"')
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
