import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { getSession } from '@lsby/idris2-wasm'
import { createNativeSession } from '@lsby/idris2-wasm/node/native-session'
import { 创建Node会话 } from '@lsby/idris2-wasm/node/session'

// IDRIS2_TEST_RUNTIME=native 时整套用例改用原生 Chez 会话运行（见 tests/native-session.ts）。
let 原生 = process.env.IDRIS2_TEST_RUNTIME === 'native'
let 新建会话 = (选项?: { timeoutMs: number }): ReturnType<typeof 创建Node会话> =>
  原生 === true ? createNativeSession(选项) : 创建Node会话(选项)

export let 会话结果: string[] = []
export let 会话耗时: Record<string, number> = {}

async function 计时<T>(名称: string, 任务: () => Promise<T>): Promise<T> {
  let 开始 = performance.now()
  let 结果 = await 任务()
  会话耗时[名称] = Math.round(performance.now() - 开始)
  return 结果
}

let 辅助 = (增量: number): string => `module Lib.Helper\n\npublic export\nhelper : Nat -> Nat\nhelper n = n + ${增量}\n`
let 主模块 = (长度: number): string =>
  `module Main\nimport Lib.Helper\nimport Data.Vect\n\nvalue : Vect ${长度} Nat\nvalue = [helper 1, 2]\n`

let 会话 = 原生 === true ? createNativeSession() : getSession()
if (原生 === false) assert.equal(getSession(), 会话, 'getSession 应返回同一个实例')
await 计时('启动', (): Promise<void> => 会话.start())
await 会话.setFiles({ 'Lib/Helper.idr': 辅助(1), 'Main.idr': 主模块(2) })

let 首次 = await 计时('首次加载', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))
assert.deepEqual(首次.diagnostics, [])
assert.match(首次.output, /Building Lib\.Helper/)
会话结果.push('加载多模块项目')

let 再次 = await 计时('再次加载', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))
assert.deepEqual(再次.diagnostics, [])
assert.doesNotMatch(再次.output, /Building Lib\.Helper/, '未改动的依赖不应重建')
会话结果.push('未改动的依赖复用 TTC')

await 会话.setFiles({ 'Main.idr': 主模块(3) })
let 类型错误 = await 计时('入口有错', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))
assert.equal(类型错误.diagnostics.length, 1)
assert.equal(类型错误.diagnostics[0]?.location?.file, 'Main.idr')
assert.equal(类型错误.diagnostics[0]?.location?.line, 6)
assert.match(类型错误.output, /Error:/)
会话结果.push('入口错误带位置')

await 会话.setFiles({
  'Main.idr': 主模块(2),
  'Lib/Helper.idr': 'module Lib.Helper\n\npublic export\nhelper : Nat -> Nat\nhelper n = "x"\n',
})
let 依赖错误 = await 会话.load('Main.idr')
assert.equal(依赖错误.diagnostics[0]?.location?.file, 'Lib/Helper.idr')
会话结果.push('依赖错误定位到依赖文件')

await 会话.setFiles({ 'Lib/Helper.idr': 辅助(2) })
let 修复 = await 计时('修复依赖后加载', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))
assert.deepEqual(修复.diagnostics, [])
assert.match(修复.output, /Building Lib\.Helper/)
会话结果.push('依赖改动后重建')

await 会话.setFiles({ '中文/模块.idr': 'module 中文.模块\n\n值 : String\n值 = "你好 😀"\n' })
assert.deepEqual((await 会话.load('中文/模块.idr')).diagnostics, [])
会话结果.push('非 ASCII 路径与内容')

await 会话.removeFiles(['Lib/Helper.idr'])
let 缺少依赖 = await 会话.load('Main.idr')
assert.ok(缺少依赖.diagnostics.length > 0, '删除依赖后应报错')
会话结果.push('删除文件生效')

await assert.rejects(会话.load('Missing.idr'), /Unknown source file/)
await assert.rejects(会话.setFiles({ '../x.idr': '' }), /Invalid virtual path/)
await assert.rejects(会话.setFiles({ 'x.txt': '' }), /Invalid source file/)
会话结果.push('拒绝非法请求')

await 会话.setFiles({ 'Lib/Helper.idr': 辅助(1) })
await 会话.restart()
assert.deepEqual((await 计时('重启后加载', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))).diagnostics, [])
会话结果.push('重启后自动恢复文件')

// 并发请求按顺序执行，结果各自对应。
await 会话.setFiles({ 'A.idr': 'module A\n\nx : Nat\nx = 1\n', 'B.idr': 'module B\n\nx : Nat\nx = "b"\n' })
let [甲, 乙] = await Promise.all([会话.load('A.idr'), 会话.load('B.idr')])
assert.equal(甲.diagnostics.length, 0)
assert.equal(乙.diagnostics[0]?.location?.file, 'B.idr')
会话结果.push('并发请求排队执行')

// 查询：悬停、跳转定义、洞、语义高亮。
let 查询源码 = `module Query
import Data.Vect

||| 把两个向量拼起来 😀
||| 第二行
public export
joinV : Vect n a -> Vect m a -> Vect (n + m) a
joinV xs ys = xs ++ ys

double : Nat -> Nat
double k = k + k

名字 : String
名字 = "😀" ++ "x"

todo : Vect 3 String -> Nat
todo v = ?rest
`
await 会话.setFiles({ 'Query.idr': 查询源码 })
let 声明处 = await 计时('首次查询（含加载）', (): ReturnType<typeof 会话.typeAt> =>
  会话.typeAt('Query.idr', { line: 7, column: 1 }),
)
assert.ok(声明处 !== null)
assert.equal(声明处.name, 'Query.joinV')
assert.equal(声明处.local, false)
assert.equal(声明处.type.text, 'joinV : Vect n a -> Vect m a -> Vect (n + m) a')
assert.deepEqual(声明处.range, { line: 7, column: 1, endLine: 7, endColumn: 6 })
assert.equal(声明处.docs?.text, '把两个向量拼起来 😀\n第二行')
let 首个区间 = 声明处.type.spans.find((区间): boolean => 区间.kind === 'type')
assert.equal(首个区间?.name, 'Data.Vect.Vect')
assert.equal(声明处.type.text.slice(首个区间?.start, 首个区间?.end), 'Vect')
会话结果.push('悬停给出类型、文档和语义区间')

let 运算符 = await 计时('再次查询', (): ReturnType<typeof 会话.typeAt> =>
  会话.typeAt('Query.idr', { line: 8, column: 18 }),
)
assert.equal(运算符?.name, 'Data.Vect.(++)')
assert.match(运算符?.docs?.text ?? '', /Append two vectors/)
let 局部 = await 会话.typeAt('Query.idr', { line: 11, column: 12 })
assert.equal(局部?.local, true)
assert.equal(局部?.type.text, 'k : Nat')
assert.equal(await 会话.typeAt('Query.idr', { line: 9, column: 1 }), null)
// 码点列：中文名字后面的运算符。
assert.equal((await 会话.typeAt('Query.idr', { line: 14, column: 10 }))?.name, 'Prelude.Types.String.(++)')
// 左侧绑定处：隐式参数要显示成解出后的名字，而不是 ?_。
assert.equal((await 会话.typeAt('Query.idr', { line: 8, column: 7 }))?.type.text, 'xs : Vect n a')
会话结果.push('悬停区分局部、全局与空白位置')

let 定义 = await 会话.definition('Query.idr', { line: 11, column: 1 })
assert.deepEqual(
  定义.map((项): string | null | undefined => 项.location?.file),
  ['Query.idr'],
)
// 范围是声明里的名字本身，不是从文档注释开始的整个声明。
assert.deepEqual(定义[0]?.location, { file: 'Query.idr', line: 10, column: 1, endLine: 10, endColumn: 7 })
assert.equal(定义[0]?.librarySource, null)
let 带文档 = await 会话.definition('Query.idr', { line: 8, column: 1 })
assert.deepEqual(带文档[0]?.location, { file: 'Query.idr', line: 7, column: 1, endLine: 7, endColumn: 6 })
let 库定义 = await 会话.definition('Query.idr', { line: 8, column: 18 })
assert.equal(库定义[0]?.name, 'Data.Vect.(++)')
assert.equal(库定义[0]?.location?.file, null)
assert.equal(库定义[0]?.librarySource, 'src/base-0.8.0/Data/Vect.idr')
会话结果.push('跳转到定义（名字范围；库定义给出发行包里的源码）')

// 求值：模块里的名字（包括未导出的 double）和导入的名字都可用，只规约不执行。
let 求值 = await 会话.evaluate('Query.idr', 'double 21')
assert.deepEqual([求值.value.text, 求值.type?.text], ['42', 'Nat'])
assert.equal(求值.type?.spans[0]?.kind, 'type')
let 拼接 = await 会话.evaluate('Query.idr', 'joinV [1, 2]\n  [3]')
assert.deepEqual([拼接.value.text, 拼接.type?.text], ['[1, 2, 3]', 'Vect 3 Integer'])
await assert.rejects(会话.evaluate('Query.idr', 'double "x"'), /Mismatch|String/)
await assert.rejects(会话.evaluate('Query.idr', ':t double'), /Expected an expression/)
await assert.rejects(会话.evaluate('Query.idr', '   '), /Expected an expression/)
会话结果.push('求值表达式')

// 编译：main 编译成浏览器用的 JavaScript，输出经 console.log；之后的查询照常工作。
await 会话.setFiles({
  'Run.idr': 'module Run\n\nmain : IO ()\nmain = do\n  putStr "a"\n  printLn (the Nat 21 * 2)\n',
})
let 程序 = await 会话.compile('Run.idr')
let 运行输出 = ''
new Function('console', 程序)({ log: (文本: unknown): void => void (运行输出 += String(文本)) })
assert.equal(运行输出, 'a42\n')
await assert.rejects(会话.compile('Query.idr'), /Undefined name main/)
await 会话.setFiles({ 'Run.idr': 'module Run\n\nmain : IO ()\nmain = putStrLn 1\n' })
await assert.rejects(会话.compile('Run.idr'), /Run.idr has errors/)
assert.deepEqual((await 会话.evaluate('Query.idr', 'double 2')).value.text, '4')
会话结果.push('编译 main 为 JavaScript')

let 洞 = await 会话.holes('Query.idr')
assert.equal(洞.length, 1)
assert.equal(洞[0]?.name, 'Query.rest')
assert.equal(洞[0]?.type.text, 'Nat')
assert.deepEqual(洞[0]?.location, { file: 'Query.idr', line: 17, column: 10, endLine: 17, endColumn: 15 })
assert.deepEqual(
  洞[0]?.context.map((项): [string, string, string] => [项.name, 项.type.text, 项.multiplicity]),
  [['v', 'Vect 3 String', 'many']],
)
会话结果.push('洞的目标类型与上下文')

let 高亮 = await 会话.highlight('Query.idr')
assert.ok(高亮.some((项): boolean => 项.kind === 'comment' && 项.range.line === 4))
assert.ok(高亮.some((项): boolean => 项.kind === 'function' && 项.name === '名字' && 项.range.endColumn === 3))
assert.ok(高亮.some((项): boolean => 项.kind === 'type' && 项.name === 'Data.Vect.Vect'))
assert.ok(高亮.every((项): boolean => 项.kind !== 'bound' || 项.name === null))
会话结果.push('语义高亮')

// 局部变量的类型由上下文决定，并随依赖模式匹配收窄。
let 收窄源码 = `module Narrow
import Data.Vect

x : String
x = "global"

pick : (b : Bool) -> (if b then Nat else String) -> String
pick True x = show (x + 1)
pick False x = x ++ "!"

byProof : (n : Nat) -> n = 3 -> Vect n Nat -> Nat
byProof _ Refl v = sum v

data Tag = I | S

Payload : Tag -> Type
Payload I = Int
Payload S = String

describe : (t : Tag) -> Payload t -> String
describe I p = show (p + 1)
describe S p = p

zipV : Vect n a -> Vect n b -> Vect n (a, b)
zipV [] [] = []
zipV (y :: ys) (z :: zs) = (y, z) :: zipV ys zs

unusedV : Vect n a -> Maybe b -> Nat
unusedV xs (Just v) = 0
unusedV xs Nothing = 1
`
await 会话.setFiles({ 'Narrow.idr': 收窄源码 })
let 收窄行 = 收窄源码.split('\n')
async function 局部类型(
  行: number,
  词: string,
  第几个: number,
): Promise<[string | undefined, string | null | undefined]> {
  let 列 = -1
  for (let 次 = 0; 次 < 第几个; 次++) 列 = (收窄行[行 - 1] ?? '').indexOf(词, 列 + 1)
  let 结果 = await 会话.typeAt('Narrow.idr', { line: 行, column: 列 + 1 })
  return [结果?.type.text, 结果?.unreduced === undefined ? undefined : (结果.unreduced?.text ?? null)]
}
assert.deepEqual(await 局部类型(5, 'x', 1), ['x : String', null])
assert.deepEqual(await 局部类型(8, 'x', 2), ['x : Nat', 'x : if True then Nat else String'])
assert.deepEqual(await 局部类型(9, 'x', 2), ['x : String', 'x : if False then Nat else String'])
assert.deepEqual((await 局部类型(12, 'v', 2))[0], 'v : Vect 3 Nat')
assert.deepEqual(await 局部类型(21, 'p', 2), ['p : Int', 'p : Payload I'])
assert.deepEqual(await 局部类型(22, 'p', 2), ['p : String', 'p : Payload S'])
assert.deepEqual((await 局部类型(26, 'ys', 2))[0], 'ys : Vect len a')
// 右侧没有用到的模式变量：类型取自检查后保存的子句环境。
assert.deepEqual(await 局部类型(29, 'xs', 1), ['xs : Vect n a', null])
assert.deepEqual(await 局部类型(29, 'v', 1), ['v : b', null])
assert.deepEqual(await 局部类型(30, 'xs', 1), ['xs : Vect n a', null])
会话结果.push('局部类型随上下文与依赖模式匹配收窄（含未使用的模式变量）')

// Idris 元数据里没有的位置：签名里的 Pi 绑定名、原始类型。
assert.deepEqual(await 局部类型(7, 'b', 1), ['b : Bool', null])
assert.deepEqual(await 局部类型(11, 'n', 1), ['n : Nat', null])
let 原始 = await 会话.typeAt('Narrow.idr', { line: 4, column: 5 })
assert.deepEqual([原始?.type.text, 原始?.range], [
  'String : Type',
  { line: 4, column: 5, endLine: 4, endColumn: 11 },
])
会话结果.push('签名里的绑定名与原始类型')

// 警告：签名里隐式绑定的小写名字遮蔽了全局的 elem。模块照常通过。
await 会话.setFiles({ 'Warn.idr': 'module Warn\n\ncount : List elem -> Nat\ncount xs = length xs\n' })
let 警告 = (await 会话.load('Warn.idr')).diagnostics
assert.deepEqual(
  警告.map((项): [string, number | undefined] => [项.severity, 项.location?.line]),
  [['warning', 3]],
)
assert.match(警告[0]?.message ?? '', /elem/)
assert.deepEqual((await 会话.load('Warn.idr')).diagnostics.length, 1, '重复加载不累积警告')
会话结果.push('警告作为结构化诊断返回')

// 交互式编辑：结果是对源码的修改，不写回文件。
let 编辑源码 = [
  'module Edit',
  'import Data.Vect',
  '',
  'data Shape = Circle Double | Rect Double Double',
  '',
  'area : Shape -> Double',
  'area s = ?area_rhs',
  '',
  'append : Vect n a -> Vect m a -> Vect (n + m) a',
  '',
  'sumAll : List Nat -> Nat',
  'sumAll xs = ?t',
  '',
  'pair : a -> b -> (a, b)',
  'pair x y = ?p',
  '',
].join('\n')
await 会话.setFiles({ 'Edit.idr': 编辑源码 })
assert.deepEqual(await 会话.caseSplit('Edit.idr', { line: 7, column: 6 }), [
  {
    range: { line: 7, column: 1, endLine: 7, endColumn: 19 },
    newText: 'area (Circle dbl) = ?area_rhs_0\narea (Rect dbl dbl1) = ?area_rhs_1',
  },
])
await assert.rejects(会话.caseSplit('Edit.idr', { line: 7, column: 1 }), /Can't split on area/)
assert.deepEqual(await 会话.addClause('Edit.idr', { line: 9, column: 2 }), [
  { range: { line: 9, column: 48, endLine: 9, endColumn: 48 }, newText: '\nappend xs ys = ?append_rhs' },
])
let 生成定义 = await 会话.generateDefinition('Edit.idr', { line: 9, column: 1 }, 2)
assert.equal(生成定义.length, 2)
assert.equal(生成定义[0]?.[0]?.newText, '\nappend [] ys = ys\nappend (x :: xs) ys = x :: append xs ys')
会话结果.push('编辑：拆分情况、补子句、生成定义（多个候选）')

assert.deepEqual(await 会话.searchExpression('Edit.idr', { line: 15, column: 13 }), [
  [{ range: { line: 15, column: 12, endLine: 15, endColumn: 14 }, newText: '(x, y)' }],
])
assert.deepEqual(
  (await 会话.intro('Edit.idr', { line: 15, column: 12 })).map((项): string | undefined => 项[0]?.newText),
  ['(?p_0, ?p_1)'],
)
assert.deepEqual(await 会话.makeLemma('Edit.idr', { line: 12, column: 13 }), [
  { range: { line: 10, column: 1, endLine: 10, endColumn: 1 }, newText: '\nt : List Nat -> Nat\n' },
  { range: { line: 12, column: 13, endLine: 12, endColumn: 15 }, newText: 't xs' },
])
assert.match((await 会话.makeCase('Edit.idr', { line: 12, column: 13 }))[0]?.newText ?? '', /^sumAll xs = case _ of\n/)
assert.match((await 会话.makeWith('Edit.idr', { line: 12, column: 13 }))[0]?.newText ?? '', /^sumAll xs with \(_\)\n/)
await assert.rejects(会话.makeCase('Edit.idr', { line: 12, column: 1 }), /No hole at this position/)
会话结果.push('编辑：填洞、细化、提取引理、case/with')

let 全局补全 = await 会话.complete('Edit.idr', { line: 6, column: 10 })
assert.deepEqual(
  全局补全.find((项): boolean => 项.label === 'Shape'),
  { label: 'Shape', name: 'Edit.Shape', kind: 'type', type: 'Type' },
)
assert.ok(全局补全.every((项): boolean => 项.label.startsWith('Sh')))
await 会话.setFiles({ 'Edit.idr': 编辑源码 + 'probe : Nat\nprobe = Vect.len\n' })
let 限定补全 = await 会话.complete('Edit.idr', { line: 17, column: 17 })
assert.ok(限定补全.some((项): boolean => 项.name === 'Data.Vect.length'))
assert.ok(限定补全.every((项): boolean => 项.kind !== 'local'))
await 会话.setFiles({ 'Edit.idr': 编辑源码 })
let 局部补全 = await 会话.complete('Edit.idr', { line: 15, column: 7 })
// x 在右侧没有用到：类型取自检查后保存的子句环境。
assert.deepEqual(局部补全[0], { label: 'x', name: 'x', kind: 'local', type: 'a' })
会话结果.push('补全：全局名字、命名空间限定与局部变量')

// 修改后查询会自动重新加载。
await 会话.setFiles({ 'Query.idr': 'module Query\n\nvalue : Nat\nvalue = 1\n' })
assert.equal((await 会话.typeAt('Query.idr', { line: 4, column: 1 }))?.name, 'Query.value')
assert.deepEqual(await 会话.holes('Query.idr'), [])
// 定义出错的声明不算洞。
await 会话.setFiles({ 'Query.idr': 'module Query\n\nvalue : Nat\nvalue = "x"\n\nother : Nat\nother = ?h\n' })
assert.deepEqual(
  (await 会话.holes('Query.idr')).map((洞): string => 洞.name),
  ['Query.h'],
)
await assert.rejects(会话.typeAt('Query.idr', { line: 0, column: 1 }), /line 1, column 1/)
会话结果.push('改动后查询自动重新加载')

// 发送在等待工作线程取走上一条消息时，进程不能因事件循环空闲而退出。
// 必须在没有任何其他存活句柄的独立进程里运行：测试进程本身另有存活句柄，会掩盖这个问题。
// 未修复时进程带着未完成的顶层 await 以退出码 13 静默退出。
async function 独立进程运行(名称: string, 正文: string): Promise<string> {
  let 目录 = await mkdtemp(path.join(tmpdir(), 'idris2-wasm-keepalive-'))
  try {
    let 文件 = path.join(目录, `${名称}.mjs`)
    let 入口 = pathToFileURL(path.resolve(原生 === true ? 'lib/node/native-session.js' : 'lib/node/session.js')).href
    let 工厂 = 原生 === true ? 'createNativeSession' : '创建Node会话'
    await writeFile(
      文件,
      `import { ${工厂} } from ${JSON.stringify(入口)}\nlet 会话 = ${工厂}()\n${正文}\nawait 会话.dispose()\nconsole.log('完成')\n`,
    )
    return execFileSync(process.execPath, [文件], { encoding: 'utf8', timeout: 120000 })
  } catch (错误: unknown) {
    let 详情 = 错误 as { status?: unknown; stderr?: unknown }
    throw new Error(`${名称}: 独立进程异常结束（退出码 ${String(详情.status)}）\n${String(详情.stderr)}`, {
      cause: 错误,
    })
  } finally {
    await rm(目录, { recursive: true, force: true })
  }
}

// 两次发送之间没有请求：第二条要等工作线程在下一次读 stdin 时取走第一条。时机有随机性，多轮放大。
assert.equal(
  await 独立进程运行(
    'consecutive-sends',
    `await 会话.start()
for (let 轮 = 0; 轮 < 8; 轮++) {
  await 会话.setFiles({ 'A.idr': 'module A\\n\\nx : Nat\\nx = ' + 轮 + '\\n' })
  let 结果 = await 会话.load('A.idr')
  if (结果.diagnostics.length !== 0) throw new Error(JSON.stringify(结果.diagnostics))
  await 会话.removeFiles(['A.idr'])
  await 会话.setFiles({ 'B.idr': 'module B\\n' })
  await 会话.setFiles({ 'A.idr': 'module A\\n' })
}`,
  ),
  '完成\n',
)
会话结果.push('连续发送时进程保持存活')

// 超过通道容量（1 MiB）的消息分块发送，第二块必须等第一块被取走，必然进入异步等待。
assert.equal(
  await 独立进程运行(
    'chunked-send',
    `await 会话.start()
await 会话.setFiles({ 'Big.idr': 'module Big\\n-- ' + 'x'.repeat(1500000) + '\\n' })
let 结果 = await 会话.load('Big.idr')
if (结果.diagnostics.length !== 0) throw new Error(JSON.stringify(结果.diagnostics))`,
  ),
  '完成\n',
)
会话结果.push('分块发送时进程保持存活')

// 超时会丢弃实例，下一个请求重新启动。
let 限时会话 = 新建会话({ timeoutMs: 1 })
await 限时会话.start()
await 限时会话.setFiles({ 'A.idr': 'module A\n\nx : Nat\nx = 1\n' })
await assert.rejects(限时会话.load('A.idr'), /exceeded 1 ms/)
await 限时会话.dispose()
await assert.rejects(限时会话.load('A.idr'), /disposed/)
会话结果.push('超时丢弃实例，关闭后拒绝请求')

console.log(JSON.stringify({ 会话结果, 会话耗时 }))
