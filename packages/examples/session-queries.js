import { getSession } from '@lsby/idris2-wasm'

// 常驻会话的查询：悬停类型、跳转定义、洞、语义高亮。
// 类型和文档是带语义区间的富文本，这里按区间种类着色后打印到终端。
const 颜色 = { type: 34, constructor: 31, function: 32, bound: 35, keyword: 33, hole: 36, pragma: 90 }

function 着色(rich) {
  let 结果 = ''
  let 位置 = 0
  // 区间可能嵌套，这里只取最外层，足够演示。
  for (const span of [...rich.spans].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (span.start < 位置) continue
    结果 += rich.text.slice(位置, span.start)
    结果 += `\x1b[${颜色[span.kind] ?? 0}m${rich.text.slice(span.start, span.end)}\x1b[0m`
    位置 = span.end
  }
  return 结果 + rich.text.slice(位置)
}

const source = `module Main
import Data.Vect

||| Append two vectors, keeping track of the length.
public export
joinV : Vect n a -> Vect m a -> Vect (n + m) a
joinV xs ys = xs ++ ys

lengths : Vect 3 String -> Nat
lengths v = ?todo
`

async function main() {
  const session = getSession()
  await session.setFiles({ 'Main.idr': source })

  // 查询会在需要时自动加载文件；位置的行列从 1 开始。
  for (const [label, position] of [
    ['joinV 的声明', { line: 6, column: 1 }],
    ['++ 运算符', { line: 7, column: 18 }],
    ['局部变量 xs', { line: 7, column: 7 }],
  ]) {
    const hover = await session.typeAt('Main.idr', position)
    console.log(`--- 悬停：${label}`)
    if (hover === null) continue
    console.log('  ' + 着色(hover.type))
    if (hover.docs !== null) console.log('  ' + hover.docs.text.split('\n').join('\n  '))
  }

  const [target] = await session.definition('Main.idr', { line: 7, column: 1 })
  console.log(`--- 跳转定义：${target.name} → ${target.location?.file}:${target.location?.line}`)

  for (const hole of await session.holes('Main.idr')) {
    console.log(`--- 洞 ${hole.name}（第 ${hole.location?.line} 行）`)
    for (const premise of hole.context) console.log(`  ${premise.name} : ${着色(premise.type)}`)
    console.log('  ' + '-'.repeat(20))
    console.log('  ' + 着色(hole.type))
  }

  const tokens = await session.highlight('Main.idr')
  console.log(`--- 语义高亮：${tokens.length} 个区间，例如第 6 行：`)
  for (const token of tokens.filter((t) => t.range.line === 6))
    console.log(`  ${token.range.column}-${token.range.endColumn} ${token.kind}${token.name ? ' ' + token.name : ''}`)
}

main().catch((err) => {
  console.error('运行示例失败:', err)
  process.exitCode = 1
})
