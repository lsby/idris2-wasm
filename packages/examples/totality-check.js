import { check } from '@lsby/idris2-wasm'

async function main() {
  const result = await check({
    entry: 'TotalExample.idr',
    files: {
      'TotalExample.idr': `module TotalExample

%default total

partialLoop : Nat -> Nat
partialLoop n = partialLoop (S n)
`,
    },
  })

  console.log('accepted:', result.accepted)
  console.log('exitCode:', result.exitCode)
  if (result.stdout) console.log('stdout:\n' + result.stdout)
  if (result.stderr) console.log('stderr:', result.stderr)
}

main().catch((err) => {
  console.error('运行示例失败:', err)
  process.exitCode = 1
})
