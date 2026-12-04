import { check } from '@lsby/idris2-wasm'

async function main() {
  const result = await check({
    entry: 'Main.idr',
    files: {
      'Helper.idr': `module Helper

public export
double : Nat -> Nat
double n = n + n
`,
      'Main.idr': `module Main
import Helper

four : Nat
four = double 2
`,
    },
  })

  console.log('accepted:', result.accepted)
  console.log('exitCode:', result.exitCode)
  if (result.stdout) console.log('stdout:', result.stdout)
  if (result.stderr) console.log('stderr:', result.stderr)
}

main().catch((err) => {
  console.error('运行示例失败:', err)
  process.exitCode = 1
})
