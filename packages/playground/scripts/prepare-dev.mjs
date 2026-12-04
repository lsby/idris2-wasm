// 为 Pages 部署准备 /dev/ 的内容，写到 <输出目录>/dev.zip 和 dev.json（{ run, runId, sha, digest }）：
//   - 这次部署由 dev 的 CI 触发：用那次运行的构建（artifact playground-dev）。
//   - 否则用 dev 最近一次通过 CI、构建还没过期的运行，前提是它比线上的新（排队中的 dev 部署可能被顶掉）。
//   - 否则沿用线上站点当前的 /dev/：从 preview-builds/ 取回上次部署存下的 zip，核对 sha256。
//     线上没有记录：第一次部署，或上一次部署来自不存这些文件的旧工作流。
//   - 都没有时不写文件，站点上 /dev/ 放说明页。
// 旧的 CI 运行不会覆盖更新的：只有运行编号比线上的大才替换。任何下载或校验失败都直接报错，
// 让这次部署失败，线上站点保持原样，而不是用说明页顶替。
//
//   node prepare-dev.mjs <输出目录>   （需要 GitHub Actions 的事件文件、GITHUB_REPOSITORY 和 gh）
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

let 工作流名 = 'Deploy playground'
let 部署作业名 = 'Deploy site'
let 产物名 = 'playground-dev'

let [输出目录] = process.argv.slice(2)
let { GITHUB_REPOSITORY: 仓库, GITHUB_EVENT_PATH: 事件路径 } = process.env
if (!输出目录 || !仓库 || !事件路径)
  throw new Error('Usage: prepare-dev.mjs <out> (requires GITHUB_REPOSITORY and GITHUB_EVENT_PATH)')

let gh = (...参数) => execFileSync('gh', 参数, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
let api = (端点, ...参数) => JSON.parse(gh('api', `repos/${仓库}/${端点}`, ...参数))
let 摘要 = (数据) => createHash('sha256').update(数据).digest('hex')

let 站点 = new URL(api('pages').html_url.replace(/\/?$/, '/'))
async function 从站点取(文件) {
  let 响应 = await fetch(new URL(`preview-builds/${文件}`, 站点), { signal: AbortSignal.timeout(120_000) })
  if (!响应.ok) throw new Error(`Could not restore published preview-builds/${文件}: HTTP ${响应.status}`)
  return 响应
}

// 线上当前的 /dev/：最近一次成功的 github-pages 部署所在的运行存下的记录。null 表示没有。
async function 线上的() {
  let 部署列表 = api('deployments?environment=github-pages&per_page=100', '--paginate', '--slurp').flat()
  for (let 部署 of 部署列表) {
    let 成功 = api(`deployments/${部署.id}/statuses`).find((状态) => 状态.state === 'success')
    if (!成功) continue
    let 作业号 = /\/actions\/runs\/\d+\/job\/(\d+)(?:[/?#]|$)/.exec(成功.log_url)?.[1]
    if (!作业号) throw new Error('The last successful Pages deployment has no Actions job')
    let 作业 = api(`actions/jobs/${作业号}`)
    if (作业.workflow_name !== 工作流名) throw new Error(`Unrecognized Pages workflow '${作业.workflow_name}'`)
    // 旧工作流的部署作业叫 deploy，那时还不存 preview-builds。
    if (作业.name === 'deploy') return null
    if (作业.name !== 部署作业名) throw new Error(`Unrecognized Pages job '${作业.name}'`)
    let 记录 = await (await 从站点取(`${作业.run_id}-${作业.run_attempt}.json`)).json()
    let dev = 记录?.dev ?? null
    if (dev !== null && (!Number.isSafeInteger(dev.run) || dev.run < 1 || !/^[0-9a-f]{64}$/.test(dev.digest)))
      throw new Error('Invalid metadata for the published dev preview')
    return dev
  }
  return null
}

function 最近通过的dev运行() {
  let 运行 = api('actions/workflows/ci.yml/runs?branch=dev&event=push&status=success&per_page=1').workflow_runs[0]
  if (!运行) return null
  let 有产物 = api(`actions/runs/${运行.id}/artifacts?name=${产物名}`).artifacts.some((项) => !项.expired)
  return 有产物 ? 运行 : null
}

let 事件 = JSON.parse(await readFile(事件路径, 'utf8'))
let 已发布 = await 线上的()
let 来源 = 事件.workflow_run
// 由 main 触发或手动运行时也看一眼 dev 最近通过的构建：排队中的 dev 部署可能被这次部署顶掉了。
let 候选 = 来源?.head_branch === 'dev' ? 来源 : 最近通过的dev运行()

await mkdir(输出目录, { recursive: true })
let 目标 = path.join(输出目录, 'dev.zip')
let 记录 = null
if (候选 !== null && (已发布 === null || 候选.run_number > 已发布.run)) {
  let 临时 = await mkdtemp(path.join(tmpdir(), 'playground-dev-'))
  gh('run', 'download', String(候选.id), '--repo', 仓库, '--name', 产物名, '--dir', 临时)
  execFileSync('zip', ['-q', '-r', '-X', path.resolve(目标), '.'], { cwd: 临时, stdio: 'inherit' })
  await rm(临时, { recursive: true, force: true })
  记录 = { run: 候选.run_number, runId: 候选.id, sha: 候选.head_sha, digest: 摘要(await readFile(目标)) }
  console.log(`dev: CI run #${记录.run} (${记录.sha.slice(0, 7)})`)
} else if (已发布 !== null) {
  let 数据 = Buffer.from(await (await 从站点取(`dev-${已发布.digest}.zip`)).arrayBuffer())
  if (摘要(数据) !== 已发布.digest) throw new Error('The published dev preview does not match its checksum')
  await writeFile(目标, 数据)
  记录 = 已发布
  console.log(`dev: keeping the published CI run #${记录.run} (${记录.sha.slice(0, 7)})`)
} else {
  console.log('dev: no build yet')
}
if (记录 !== null) await writeFile(path.join(输出目录, 'dev.json'), JSON.stringify(记录) + '\n')
