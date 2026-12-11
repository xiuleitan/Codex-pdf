import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { readFileSync } from 'node:fs'
import { join, resolve, parse } from 'node:path'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createService } from './service.mjs'

const name = 'codex-pdf'
const view = 'ui://codex-pdf/reader-v3.html'
const mimeType = 'text/html;profile=mcp-app'
const description = '在对话旁打开本地 PDF 阅读器，选择文字或框选图片提问，并编辑 Markdown 笔记。'
const server = new Server({ name, version: '0.6.1' }, { capabilities: { tools: {}, resources: {} } })
const string = { type: 'string' },
  page = { type: 'integer', minimum: 1 },
  position = { type: 'number', minimum: 0, maximum: 100 }
const object = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
const ui = (entry, visibility) => ({
  ui: { resourceUri: view, visibility },
  'openai/ui': { entrypoints: [entry] },
})
const tools = [
  {
    name: 'open_pdf',
    title: '打开 PDF 阅读器',
    description:
      description +
      ' 打开插件或目录时列出 PDF 供用户选择。仅在用户指定文件时传 PDF 绝对路径直接打开。可选 page 从 1 开始。',
    annotations: read,
    inputSchema: object({ path: string, page }),
    _meta: ui({ type: 'thread' }, ['model', 'app']),
  },
  {
    name: 'open_pdf_file',
    title: 'Codex PDF',
    description,
    annotations: read,
    inputSchema: object(
      { file: object({ name: string, resourceUri: string }, ['name', 'resourceUri']) },
      ['file'],
    ),
    _meta: ui({ type: 'file', extensions: ['.pdf'] }, ['app']),
  },
  ...(process.platform === 'darwin'
    ? [
        {
          name: 'choose_pdf_file',
          title: '选择本机 PDF',
          description: '仅在用户点击选择文件按钮时显示 macOS 文件选择窗口。',
          inputSchema: object({ session: string }),
          annotations: read,
          _meta: { ui: { visibility: ['app'] } },
        },
      ]
    : []),
  {
    name: 'pdf_reader_data',
    title: '读取本地 PDF 和笔记',
    description: '阅读器内部按需读取目录、分块文件与字体。',
    annotations: read,
    inputSchema: object(
      {
        op: { enum: ['begin', 'list', 'load', 'bytes', 'asset', 'image'], type: 'string' },
        id: string,
        fileEntry: { type: 'boolean' },
        session: string,
        page,
        dir: string,
        file: string,
        offset: { type: 'integer', minimum: 0 },
        key: string,
        kind: string,
        filename: string,
      },
      ['op'],
    ),
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'save_pdf_notes',
    title: '保存阅读笔记',
    description: '保存这份 PDF 的标记、页边文字和阅读进度，不写入 PDF。',
    annotations: write,
    inputSchema: object(
      { session: string, file: string, key: string, revision: string, state: { type: 'object' } },
      ['session', 'file', 'key', 'revision', 'state'],
    ),
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'set_pdf_mode',
    title: '保存当前论文模式',
    description: '按本地 PDF 路径记住阅读或写作模式。',
    annotations: write,
    inputSchema: object(
      {
        session: string,
        file: string,
        key: string,
        revision: string,
        workflow: { type: 'string', enum: ['reading', 'writing'] },
      },
      ['session', 'file', 'key', 'revision', 'workflow'],
    ),
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'save_note_image',
    title: '保存随手记截图',
    description: '将用户粘贴的 PNG 截图在本地保存为笔记附件。',
    annotations: write,
    inputSchema: object({ session: string, file: string, bytes: string }, ['session', 'file', 'bytes']),
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'pdf_notes',
    title: '查看论文笔记',
    description: '读取指定本地 PDF 已保存的随手记、文字笔记和高亮，可按物理页码筛选。',
    annotations: read,
    inputSchema: object({ path: string, page }, ['path']),
  },
  {
    name: 'append_pdf_note',
    title: '在 PDF 页边记笔记',
    description:
      '仅在用户要求记录时，向 PDF 的指定物理页添加文字。side 可选 left 或 right，表示左右新增白边。left 按所在区域的宽度计算，top 按整页高度计算，均为百分比。',
    annotations: write,
    inputSchema: object(
      {
        path: string,
        page,
        text: string,
        left: position,
        top: position,
        side: { type: 'string', enum: ['left', 'right'] },
      },
      ['path', 'page', 'text'],
    ),
  },
]
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }))
server.setRequestHandler(ListResourcesRequestSchema, () => ({
  resources: [{ uri: view, name: 'PDF 阅读器', mimeType }],
}))
server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
  if (params.uri !== view) throw Error('未知的阅读器资源。')
  return {
    contents: [
      {
        uri: view,
        mimeType,
        text: readFileSync(join(__dirname, 'reader.html'), 'utf8'),
        _meta: {
          ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } },
          'openai/ui': { availableDisplayModes: ['fullscreen'], preferredDisplayMode: 'fullscreen' },
        },
      },
    ],
  }
})
let service
// A native picker returns an authorized file path, unlike an HTML file
// input, so Markdown and screenshots can still live beside the document.
async function pickPDF(folder) {
  const program = [
    'on run argv',
    'try',
    'set baseFolder to POSIX file (item 1 of argv) as alias',
    'set chosen to choose file with prompt "选择要阅读的 PDF" of type {"com.adobe.pdf"} default location baseFolder',
    'return POSIX path of chosen',
    'on error number -128',
    'return ""',
    'end try',
    'end run',
  ].join('\n')
  const { stdout } = await promisify(execFile)(
    '/usr/bin/osascript',
    ['-e', program, folder || homedir()],
    { timeout: 115000 },
  )
  return stdout.replace(/[\r\n]+$/, '')
}
async function library() {
  if (service) return service
  let root = process.env.CODEX_PDF_ROOT || process.cwd()
  if (!process.env.CODEX_PDF_ROOT && server.getClientCapabilities()?.roots) {
    try {
      const { roots } = await server.listRoots(undefined, { timeout: 1800 })
      const first = roots.find((r) => r.uri.startsWith('file:'))
      if (first) root = fileURLToPath(first.uri)
    } catch {
      /* Clients need not implement roots. */
    }
  }
  const missingRoot =
    [resolve(__dirname, '..'), homedir(), parse(root).root].includes(resolve(root)) &&
    !process.env.CODEX_PDF_ROOT
  return (service ??= createService({
    root,
    dist: __dirname,
    missingRoot,
    canPick: process.platform === 'darwin',
  }))
}
const content = (text) => [{ type: 'text', text }]
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const { name, arguments: a = {}, _meta = {} } = params
  try {
    const api = await library()
    if (name === 'choose_pdf_file' && process.platform === 'darwin') {
      const file = await pickPDF(api.pickerFolder(a.session))
      if (file && !/\.pdf$/i.test(file)) throw Error('请选择 PDF 文件。')
      return { content: [], structuredContent: file ? api.begin(file) : { cancelled: true } }
    }
    if (name === 'open_pdf') {
      const launch = api.begin(a.path, a.page)
      if (launch.needsLocation)
        return {
          content: content('请用用户当前项目或 PDF 的绝对路径再次调用 open_pdf。'),
          _meta: { launch },
        }
      return {
        content: content(launch.file ? '已打开 ' + launch.file : '请选择要阅读的 PDF。'),
        structuredContent: { name: launch.name, file: launch.file },
        _meta: { launch },
      }
    }
    if (name === 'open_pdf_file')
      return { content: content('已打开 PDF 阅读器。'), _meta: { fileEntry: true } }
    const writes = { save_pdf_notes: 'save', set_pdf_mode: 'workflow', save_note_image: 'saveImage' }
    if (name === 'pdf_reader_data' || Object.hasOwn(writes, name)) {
      if (
        name === 'pdf_reader_data' &&
        !['begin', 'list', 'load', 'bytes', 'asset', 'image'].includes(a.op)
      )
        throw Error('只读工具不支持保存。')
      const data = api.dispatch(name === 'pdf_reader_data' ? a : { ...a, op: writes[name] }, _meta)
      return { content: [], structuredContent: data }
    }
    if (name === 'append_pdf_note' || name === 'pdf_notes') {
      const result = api.agent(name, a)
      return { content: content(JSON.stringify(result)), structuredContent: result }
    }
    throw Error('工具不存在。')
  } catch (e) {
    return { isError: true, content: content(e.message) }
  }
})
server.connect(new StdioServerTransport()).catch((e) => {
  console.error(e)
  process.exitCode = 1
})
