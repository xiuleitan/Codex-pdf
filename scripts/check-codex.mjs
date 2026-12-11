import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'

const home = await mkdtemp(join(tmpdir(), 'codex-pdf-smoke-'))
const env = { ...process.env, CODEX_HOME: home }
for (const k of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'CODEX_PDF_ROOT']) delete env[k]
const cli = (...args) =>
  JSON.parse(execFileSync('codex', [...args, '--json'], { env, encoding: 'utf8' }))
let proc
try {
  const { marketplaceName } = cli('plugin', 'marketplace', 'add', process.cwd())
  const installed = cli('plugin', 'add', 'codex-pdf@' + marketplaceName)
  const entry = cli('mcp', 'list').find((s) => s.name === 'codex-pdf')
  assert(entry?.enabled)
  assert.equal(
    entry.transport.args[0],
    join(process.cwd(), 'plugins', 'codex-pdf', 'dist', 'server.cjs'),
  )
  assert.equal(entry.transport.cwd ?? null, null)
  console.log('Local install OK', installed.pluginId)
  proc = spawn('codex', ['app-server', '--stdio'], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  proc.stderr.resume()
  const pending = new Map()
  let serial = 0
  createInterface({ input: proc.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    const pair = pending.get(message.id)
    if (!pair) return
    pending.delete(message.id)
    clearTimeout(pair.deadline)
    if (message.error) pair.reject(Error(message.error.message))
    else pair.resolve(message.result)
  })
  const send = (body) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n')
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++serial
      const deadline = setTimeout(() => reject(Error('Timed out: ' + method)), 14000)
      pending.set(id, { resolve, reject, deadline })
      send({ id, method, params })
    })
  await call('initialize', {
    clientInfo: { name: 'codex_pdf_test', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  })
  send({ method: 'initialized', params: {} })
  const init = await call('thread/start', {
    cwd: process.cwd(),
    ephemeral: true,
    sandbox: 'read-only',
    approvalPolicy: 'never',
  })
  const threadId = init.thread.id,
    server = 'codex-pdf'
  const list = await call('mcpServerStatus/list', { threadId, serverName: server })
  const inventory = list.data.find((t) => t.name === server)
  assert(inventory, Object.keys(list))
  console.log('Codex tool inventory', Object.keys(inventory.tools))
  assert(inventory.tools.open_pdf)
  const result = await call('mcpServer/tool/call', {
    threadId,
    server,
    tool: 'open_pdf',
    arguments: {},
  })
  assert(!result.isError, JSON.stringify(result.content))
  assert(result._meta?.launch?.session, 'No local reader session returned')
  const launch = result._meta.launch
  assert.equal(launch.file, null)
  assert.equal(launch.name, process.cwd().split('/').at(-1))
  const sample = launch.entries.find((e) => !e.dir)
  if (sample) {
    const name = sample.name
    const start = await call('mcpServer/tool/call', {
      threadId,
      server,
      tool: 'pdf_reader_data',
      arguments: { op: 'begin', fileEntry: true },
      _meta: { 'openai/resource': { path: join(process.cwd(), name) } },
    })
    assert.equal(start.structuredContent?.file, name, JSON.stringify(start.content))
    const meta = await call('mcpServer/tool/call', {
      threadId,
      server,
      tool: 'pdf_reader_data',
      arguments: { op: 'load', session: start.structuredContent.session, file: name },
    })
    assert(meta.structuredContent.size > 0)
    console.log('Host-authorized PDF file entrypoint OK', meta.structuredContent.size, 'bytes')
  }
  const another = await mkdtemp(join(home, 'different-workspace-'))
  await writeFile(join(another, 'second.pdf'), '%PDF-1.7\n%%EOF')
  const alt = await call('thread/start', {
    cwd: another,
    ephemeral: true,
    sandbox: 'read-only',
    approvalPolicy: 'never',
  })
  const fallback = await call('mcpServer/tool/call', {
    threadId: alt.thread.id,
    server,
    tool: 'pdf_reader_data',
    arguments: { op: 'begin' },
  })
  assert.deepEqual(
    fallback.structuredContent.entries.map((e) => e.name),
    ['second.pdf'],
  )
  assert.equal(fallback.structuredContent.file, null)
  console.log('Manual PDF chooser follows two different Codex workspaces')
  const uri = inventory.tools.open_pdf._meta.ui.resourceUri
  const html = await call('mcpServer/resource/read', { threadId, server, uri })
  assert(html.contents[0].text.includes('paper-studio'))
  console.log('Resource OK', html.contents[0].mimeType, html.contents[0].text.length, 'chars')
  console.log('Launch metadata', !!result._meta?.launch, Boolean(result.structuredContent))
} finally {
  if (proc) {
    proc.stdin.end()
    proc.kill()
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  await rm(home, { recursive: true, force: true, maxRetries: 3 })
}
