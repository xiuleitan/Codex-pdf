import { App } from '@modelcontextprotocol/ext-apps'
import { OpenAIExtensions } from '@openai/mcp-extensions/app'

let app, extensions, session
const preview = window.parent === window
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function theme(data = {}) {
  const doc = document.documentElement
  if (['dark', 'light'].includes(data.theme)) doc.style.colorScheme = data.theme
  const safe = data.safeAreaInsets || {}
  for (const side of ['top', 'left', 'bottom', 'right']) {
    let px = Number(safe[side]) || 0
    if (side === 'bottom')
      for (const rect of data['openai/occludingRects'] || []) {
        if (rect.y + rect.height > innerHeight - 80) px = Math.max(px, innerHeight - rect.y + 6)
      }
    doc.style.setProperty('--inset-' + side, Math.max(0, px) + 'px')
  }
}

export async function connect(flush) {
  if (preview) {
    const launch = await rpc('begin')
    session = launch.session
    return launch
  }
  app = new App({ name: 'codex-pdf', version: '0.6.1' }, {}, { autoResize: false })
  extensions = new OpenAIExtensions(app)
  let resolveLaunch,
    gotFile = false,
    explicitPath,
    explicitPage
  const launch = new Promise((resolve) => {
    resolveLaunch = resolve
  })
  app.ontoolinput = (params) => {
    if (params.arguments?.file?.resourceUri) gotFile = true
    explicitPath = params.arguments?.path
    explicitPage = params.arguments?.page
  }
  app.ontoolresult = (result) => {
    if (result._meta?.launch) resolveLaunch(result._meta.launch)
    if (result._meta?.fileEntry) resolveLaunch({ fileEntry: true })
  }
  app.onhostcontextchanged = theme
  app.onteardown = async () => {
    await flush()
    return {}
  }
  await app.connect()
  theme(app.getHostContext())
  let info = await Promise.race([launch, wait(1200).then(() => ({ fileEntry: gotFile }))])
  if (!info.session && explicitPath) return chooseLocation(explicitPath, explicitPage)
  if (!info.session && !info.needsLocation)
    info = await rpc('begin', { fileEntry: Boolean(info.fileEntry), page: explicitPage })
  session = info.session
  return info
}
export async function chooseLocation(path, page) {
  if (!app) throw Error('请在 Codex 中指定文件路径。')
  const res = await app.callServerTool({ name: 'open_pdf', arguments: { path, page } })
  if (res.isError || !res._meta?.launch?.session)
    throw Error(res.content?.[0]?.text || '无法打开此路径。')
  session = res._meta.launch.session
  return res._meta.launch
}
export async function pickLocalPDF() {
  if (!app) throw Error('请从当前文件列表选择 PDF。')
  const res = await app.callServerTool(
    { name: 'choose_pdf_file', arguments: session ? { session } : {} },
    { timeout: 120000 },
  )
  if (res.structuredContent?.cancelled) return null
  if (res.isError || !res.structuredContent?.session)
    throw Error(res.content?.[0]?.text || '文件选择窗口未能打开，请重试。')
  session = res.structuredContent.session
  return res.structuredContent
}
export async function rpc(op, values = {}) {
  const args = { session, ...values }
  if (preview) {
    const response = await fetch('/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Reader': location.pathname.slice(1) },
      body: JSON.stringify({ ...args, op }),
    })
    const result = await response.json()
    if (!response.ok) throw Error(result.error || '本地服务不可用。')
    return result
  }
  const writes = { save: 'save_pdf_notes', workflow: 'set_pdf_mode', saveImage: 'save_note_image' }
  const result = await app.callServerTool(
    Object.hasOwn(writes, op)
      ? { name: writes[op], arguments: args }
      : { name: 'pdf_reader_data', arguments: { ...args, op } },
  )
  if (result.isError) throw Error(result.content?.[0]?.text || '本地工具调用失败。')
  if (!result.structuredContent) throw Error('未收到阅读器的数据，请重新打开。')
  return result.structuredContent
}
export function decode(s) {
  const b = atob(s),
    out = new Uint8Array(b.length)
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i)
  return out
}
export async function getBytes(file, meta) {
  const data = new Uint8Array(meta.size)
  let next = 0
  async function read() {
    while (next < meta.size) {
      const offset = next
      next += 512 * 1024
      const result = await rpc('bytes', { file, key: meta.key, offset })
      const buf = decode(result.bytes)
      if (buf.length !== Math.min(512 * 1024, meta.size - offset))
        throw Error('PDF 传输不完整，请重新加载。')
      data.set(buf, offset)
    }
  }
  await Promise.all([read(), read(), read()])
  return data
}
export async function sendToComposer({ title, text, png, imageTitle = title }) {
  if (preview) return false
  const caption = { type: 'text', text, _meta: { 'openai/title': title } }
  const content = [caption]
  if (png)
    content.push({
      type: 'image',
      data: png.split(',')[1],
      mimeType: 'image/png',
      _meta: { 'openai/title': imageTitle },
    })
  const capabilities = app.getHostCapabilities()
  if (extensions.message && (!png || !capabilities?.message?.text || capabilities.message.image)) {
    const result = await extensions.message.send({
      role: 'user',
      content,
      _meta: { 'openai/message': { target: 'active', send: false } },
    })
    if (result.isError) throw Error('客户端未接受草稿。')
    return true
  }
  if (capabilities?.updateModelContext?.text && (!png || capabilities.updateModelContext.image)) {
    const result = await app.updateModelContext({ content })
    if (result?.isError) throw Error('客户端未接受附件。')
    return true
  }
  return false
}
