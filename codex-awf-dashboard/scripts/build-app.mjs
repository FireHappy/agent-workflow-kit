import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'

const root = resolve(new URL('..', import.meta.url).pathname)
const outfile = resolve(root, 'app/dist/app.js')

await mkdir(dirname(outfile), { recursive: true })
await build({
  entryPoints: [resolve(root, 'app/src/main.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  outfile,
  sourcemap: false,
})

const html = await readFile(resolve(root, 'app/index.html'), 'utf8')
await writeFile(resolve(root, 'app/dist/index.html'), html, 'utf8')
console.log(`built ${outfile}`)
