import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { OpenAIUiToolMetadataSchema } from '@openai/mcp-extensions'

test('Packaged plugin advertises desktop entrypoints, reads its UI and performs real stdio operations', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-stdio-'))
  const file = '示例.pdf'
  const payload = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1024 * 1024 + 67)])
  fs.writeFileSync(path.join(tmp, file), payload)
  const client = new Client({ name: 'reader-test', version: '1.0.0' })
  t.after(async () => {
    await client.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('plugins/codex-pdf/dist/server.cjs')],
      cwd: tmp,
    }),
  )
  const call = (name, args) => client.callTool({ name, arguments: args })
  const { tools } = await client.listTools()
  for (const t of tools.filter((t) => t._meta?.['openai/ui']))
    OpenAIUiToolMetadataSchema.parse(t._meta['openai/ui'])
  const uiTools = tools.filter((t) => t._meta?.ui?.resourceUri)
  assert.equal(uiTools.length, 2)
  assert.deepEqual(uiTools[1]._meta['openai/ui'].entrypoints, [{ type: 'file', extensions: ['.pdf'] }])
  const {
    contents: [resource],
  } = await client.readResource({ uri: uiTools[0]._meta.ui.resourceUri })
  assert.equal(resource.mimeType, 'text/html;profile=mcp-app')
  assert(!resource.text.includes('Lopez-2025-JSC-InEPS.pdf'))
  assert(!resource.text.includes('pdf-study-desk.html'))
  assert(!resource.text.includes('<script src='))
  const opened = await call('open_pdf', { path: tmp })
  assert.equal(opened._meta.launch.file, null)
  assert.deepEqual(
    opened._meta.launch.entries.map((x) => x.name),
    [file],
  )
  const explicit = await call('open_pdf', { path: path.join(tmp, file), page: 7 })
  assert.equal(explicit._meta.launch.file, file)
  assert.equal(explicit._meta.launch.page, 7)
  const session = opened._meta.launch.session
  const data = async (args) =>
    (await call('pdf_reader_data', { session, file, ...args })).structuredContent
  const { size, key } = await data({ op: 'load' })
  assert.equal(size, payload.length)
  let bytes = Buffer.alloc(0)
  while (bytes.length < size) {
    const part = await data({ op: 'bytes', offset: bytes.length, key })
    bytes = Buffer.concat([bytes, Buffer.from(part.bytes, 'base64')])
  }
  assert.equal(createHash('sha256').update(bytes).digest('hex'), key)
  assert.equal((await call('pdf_reader_data', { session, op: 'save' })).isError, true)
  assert.equal(
    (await call('append_pdf_note', { path: file, page: 6, text: '第六页' })).structuredContent.page,
    6,
  )
  assert.equal((await call('pdf_notes', { path: file })).structuredContent.memos[0].text, '第六页')
})
