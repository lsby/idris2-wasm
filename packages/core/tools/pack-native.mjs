// 把 dist/chez-native/<机器类型>/ 打成平台包 @lsby/idris2-wasm-native-<平台>，版本与 @lsby/idris2-wasm 相同。
// 用法：node tools/pack-native.mjs <输出目录>
// 平台包只含运行时文件与许可证，没有代码；使用方解析它的 package.json 得到目录，交给 createNativeSession。
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

let 核心目录 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let [输出目录] = process.argv.slice(2)
if (输出目录 === undefined) throw new Error('Usage: node tools/pack-native.mjs <output-directory>')

let 平台表 = {
  ta6le: { 平台: 'linux-x64', os: 'linux', cpu: 'x64' },
  tarm64le: { 平台: 'linux-arm64', os: 'linux', cpu: 'arm64' },
  ta6nt: { 平台: 'win32-x64', os: 'win32', cpu: 'x64' },
}
let 核心包 = JSON.parse(readFileSync(path.join(核心目录, 'package.json'), 'utf8'))
let 运行时列表 = Object.keys(平台表).filter((机器) => existsSync(path.join(核心目录, 'dist', 'chez-native', 机器)))
if (运行时列表.length !== 1)
  throw new Error(`Expected exactly one runtime in dist/chez-native, found ${运行时列表.length}`)
let 机器 = 运行时列表[0]
let 信息 = 平台表[机器]
let 构建信息 = JSON.parse(readFileSync(path.join(核心目录, 'dist', 'chez-native', 机器, 'build-info.json'), 'utf8'))
if (构建信息.machine !== 机器) throw new Error(`Runtime directory ${机器} holds a ${构建信息.machine} build`)

let 包目录 = mkdtempSync(path.join(tmpdir(), 'idris2-native-pack-'))
try {
  cpSync(path.join(核心目录, 'dist', 'chez-native', 机器), path.join(包目录, 'runtime'), { recursive: true })
  for (let 许可证 of ['ChezScheme-LICENSE', 'ChezScheme-NOTICE', 'Idris2-LICENSE', 'Nanopass-Copyright', 'lz4-LICENSE', 'lz4-lib-LICENSE', 'zlib-LICENSE', 'Zuo-LICENSE'])
    cpSync(path.join(核心目录, 'dist', 'licenses', 许可证), path.join(包目录, 'licenses', 许可证))
  cpSync(path.join(核心目录, '..', '..', 'LICENSE'), path.join(包目录, 'LICENSE'))
  writeFileSync(
    path.join(包目录, 'README.md'),
    `# @lsby/idris2-wasm-native-${信息.平台}\n\n` +
      `Native Chez Scheme build of the Idris 2 checker used by [@lsby/idris2-wasm](https://github.com/lsby/idris2-wasm) ${核心包.version} on ${信息.平台}${信息.os === 'linux' ? ' (glibc 2.28 or newer)' : ''}.\n\n` +
      'It has no code of its own. Resolve this package\'s `package.json` and pass the `runtime` directory next to it to ' +
      '`createNativeSession({ runtimeDirectory })` from `@lsby/idris2-wasm/node/native-session`. The session verifies every file ' +
      'and that the Idris and Chez revisions match the Wasm runtime of the same version.\n',
  )
  writeFileSync(
    path.join(包目录, 'package.json'),
    JSON.stringify(
      {
        name: `@lsby/idris2-wasm-native-${信息.平台}`,
        version: 核心包.version,
        description: `Native Chez Scheme Idris 2 checker for @lsby/idris2-wasm on ${信息.平台}`,
        license: 'MIT',
        repository: 核心包.repository,
        os: [信息.os],
        cpu: [信息.cpu],
        ...(信息.os === 'linux' ? { libc: ['glibc'] } : {}),
        exports: { './package.json': './package.json' },
        files: ['runtime', 'licenses', 'README.md', 'LICENSE'],
      },
      null,
      2,
    ) + '\n',
  )
  // Windows 上 npm 是 npm.cmd，需要经由 shell 启动；路径加引号以容纳空格。
  let 文件名 = execFileSync('npm', ['pack', '--pack-destination', JSON.stringify(path.resolve(输出目录))], {
    cwd: 包目录,
    encoding: 'utf8',
    shell: true,
  }).trim()
  console.log(path.join(path.resolve(输出目录), 文件名.split('\n').at(-1)))
} finally {
  rmSync(包目录, { recursive: true, force: true })
}
