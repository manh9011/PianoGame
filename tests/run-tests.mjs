import { readdir, mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { rolldown } from 'rolldown'

const testsDir = resolve('tests')
const tmpDir = join(testsDir, '.tmp')

async function main() {
  const entries = await readdir(testsDir, { withFileTypes: true })
  const testFiles = entries
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.ts'))
    .map(entry => entry.name)
    .sort()

  if (!testFiles.length) {
    console.log('No test files found in tests/*.test.ts')
    return
  }

  await rm(tmpDir, { recursive: true, force: true })
  await mkdir(tmpDir, { recursive: true })

  const outputPaths = []
  try {
    for (const fileName of testFiles) {
      const inputPath = join(testsDir, fileName)
      const outputPath = join(tmpDir, fileName.replace(/\.test\.ts$/, '.test.mjs'))
      const bundle = await rolldown({
        input: inputPath,
        platform: 'node',
        external: [/^node:/],
        plugins: [{
          name: 'stub-browser-wasm',
          resolveId(source) {
            if (source === 'webmscore') return '\0stub:webmscore'
          },
          load(id) {
            if (id === '\0stub:webmscore') return 'export default {}'
          },
        }],
      })
      try {
        await bundle.write({ file: outputPath, format: 'esm', codeSplitting: false })
      } finally {
        await bundle.close()
      }
      outputPaths.push(outputPath)
    }

    const result = spawnSync(process.execPath, ['--test', ...outputPaths], {
      stdio: 'inherit',
    })
    process.exitCode = result.status ?? 1
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
