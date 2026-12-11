import { build } from 'esbuild'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { prepareDesktop } from './desktop.mjs'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const base = 'plugins/codex-pdf',
  dist = base + '/dist'
await fs.mkdir(dist, { recursive: true })
const read = (p) => fs.readFile(p, 'utf8')
const json = async (p) => JSON.parse(await read(p))
const save = (p, v) => fs.writeFile(p, JSON.stringify(v, null, 2) + '\n')
const [manifest, mcp, html, css, worker, server, web] = await Promise.all([
  json(base + '/plugin.json'),
  json(base + '/mcp.json'),
  read('src/viewer/index.html'),
  read('src/viewer/style.css'),
  fs.readFile('node_modules/pdfjs-dist/build/pdf.worker.min.mjs'),
  build({
    entryPoints: ['src/server/server.mjs'],
    platform: 'node',
    target: 'node22',
    bundle: true,
    format: 'cjs',
    outfile: dist + '/server.cjs',
    minify: true,
    metafile: true,
  }),
  build({
    entryPoints: ['src/viewer/main.js'],
    platform: 'browser',
    target: 'chrome126',
    bundle: true,
    format: 'iife',
    write: false,
    minify: true,
    metafile: true,
    define: { 'import.meta.url': 'location.href' },
  }),
  ...['cmaps', 'standard_fonts', 'wasm'].map((k) =>
    fs.cp('node_modules/pdfjs-dist/' + k, dist + '/' + k, {
      recursive: true,
      filter: (f) => !f.includes('quickjs'),
    }),
  ),
])
const app = web.outputFiles[0].text
const script = app.replace(/<\/script/gi, '<\\/script')
const text = html
  .replace('/*STYLE*/', () => css)
  .replace('WORKER_BYTES', () => gzipSync(worker).toString('base64'))
  .replace('/*SCRIPT*/', () => script)
if (text.includes('WORKER_BYTES') || !text.includes('application/gzip'))
  throw Error('Worker not embedded')
const { extensions, $schema, ...info } = manifest
const { type, ...stdio } = mcp.mcpServers['codex-pdf']
const dependencies = [
  ...new Set(
    [...Object.keys(web.metafile.inputs), ...Object.keys(server.metafile.inputs)].flatMap((f) => {
      const match = f.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)
      return match ? [match[1]] : []
    }),
  ),
].sort()
const licenses = []
for (const folder of dependencies) {
  const files = await fs.readdir(folder)
  const license = files.find((f) => /^licen[cs]e(?:\..+)?$/i.test(f))
  if (license)
    licenses.push(
      folder.slice(folder.lastIndexOf('node_modules/') + 13) +
        '\n' +
        (await read(path.join(folder, license))),
    )
}
await Promise.all([
  fs.writeFile(dist + '/reader.html', text),
  fs.writeFile(dist + '/NOTICE.txt', licenses.join('\n\n')),
  save(base + '/.codex-plugin/plugin.json', {
    ...info,
    interface: extensions['com.openai'].interface,
    mcpServers: './.mcp.json',
    skills: './skills/',
  }),
  save(base + '/.mcp.json', { mcpServers: { 'codex-pdf': stdio } }),
])
await prepareDesktop()
console.log(
  'Codex PDF ' +
    manifest.version +
    ' · ' +
    Math.round(Buffer.byteLength(text) / 1024) +
    ' KiB · ' +
    createHash('sha256').update(text).digest('hex').slice(0, 12),
)
