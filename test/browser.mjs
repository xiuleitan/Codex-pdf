import { chromium } from 'playwright'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { preview } from '../scripts/preview.mjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { PDFDocument } from 'pdf-lib'
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-pdf-test-'))
const sample = process.env.PDF_SAMPLE || (await fs.readdir('.')).find((n) => n.endsWith('.pdf'))
const file = '阅读样例.pdf'
await fs.copyFile(sample, path.join(folder, file))
await fs.mkdir(path.join(folder, '子目录'))
const second = await PDFDocument.create()
second.addPage([460, 640]).drawText('A second paper', { x: 58, y: 506 })
second.addPage([460, 640])
await fs.writeFile(path.join(folder, '子目录', 'second.pdf'), await second.save())
const artifacts = process.env.SHOTS
if (artifacts) await fs.mkdir(artifacts, { recursive: true })
const service = await preview(folder)
let browser, client
try {
  browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || 'chrome',
    headless: true,
    args: [
      '--disable-background-networking',
      '--no-first-run',
      '--disable-sync',
      '--disable-extensions',
    ],
  })
  const p = await browser.newPage({ viewport: { width: 1180, height: 850 }, colorScheme: 'light' })
  p.setDefaultTimeout(7000)
  const errors = []
  p.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message.slice(0, 230), e.stack?.slice(0, 260))
  })
  p.on('console', (msg) => {
    if (['warning', 'error'].includes(msg.type())) console.log('console', msg.text().slice(0, 210))
  })
  await p.route('**/*', (r) =>
    r.request().url().startsWith('http://127.0.0.1:') ? r.continue() : r.abort(),
  )
  const $ = (s) => p.locator(s).first(),
    act = (a) => $('[data-action="' + a + '"]:visible'),
    btn = (k) => $('[data-mark="' + k + '"]')
  const shot = async (name) => {
    if (artifacts) await p.screenshot({ path: path.join(artifacts, name + '.png') })
  }
  const loaded = async (n) => {
    await $('.leaf[data-page="' + n + '"][data-ready]').waitFor()
  }
  const chooseSample = async () => {
    const row = $('.picker-pdfs .picker-row[data-path="阅读样例.pdf"]')
    await row.waitFor()
    assert.equal(await p.locator('.leaf[data-page]').count(), 0)
    await row.click()
  }
  const jump = async (n) => {
    await $('.page-menu select').selectOption(String(n))
    await loaded(n)
  }
  const point = async (sel, x, y) => {
    const a = await $(sel === '.leaf' ? '.leaf[data-page="7"]' : sel).boundingBox()
    return [a.x + x * a.width, a.y + y * a.height]
  }
  async function drag(sel, x, y, z, w) {
    const a = await point(sel, x, y),
      b = await point(sel, z, w)
    await p.mouse.move(...a)
    await p.mouse.down()
    await p.mouse.move(...b, { steps: 10 })
    await p.mouse.up()
  }
  const saved = async () => {
    await p.waitForFunction(() => document.querySelector('.sync').textContent.includes('已保存'), null, {
      timeout: 4000,
    })
  }
  const divider = $('[data-handle="notes"]')
  const panes = async () => {
    const [paper, notes] = await Promise.all([$('.reader').boundingBox(), $('.notes').boundingBox()])
    const width = paper.width + notes.width
    assert(Math.abs(paper.x + paper.width - notes.x) < 1, 'PDF 和笔记之间没有遮挡或空隙')
    return { width, ratio: notes.width / width, paper, notes }
  }
  async function splitAt(ratio) {
    const { width, paper } = await panes()
    const handle = await divider.boundingBox()
    const center = handle.y + handle.height / 2
    await p.mouse.move(handle.x + handle.width / 2, center)
    await p.mouse.down()
    await p.mouse.move(paper.x + (1 - ratio) * width, center, { steps: 7 })
    await p.mouse.up()
    const actual = await panes()
    assert(Math.abs(actual.ratio - ratio) * width < 2, '分隔线应跟随指针，实际比例 ' + actual.ratio)
  }
  await p.goto(service.url)
  await p.waitForTimeout(1200)
  await shot('start')
  console.log(
    'Preview',
    await $('.name').textContent(),
    await $('.picker-dir').textContent(),
    await $('.problem span').textContent(),
    await $('.notice').textContent(),
  )
  await shot('picker')
  await $('.picker-folders summary').click()
  await $('.picker-dirs .picker-row').click()
  await $('.picker-pdfs [data-path="子目录/second.pdf"]').waitFor()
  await act('up').click()
  await chooseSample()
  await loaded(1)
  await act('close').click()
  await chooseSample()
  await loaded(1)
  assert.equal(await $('.files').isVisible(), false)
  assert.equal(await $('.notes').isVisible(), true)
  assert.equal(await $('.desk').getAttribute('data-mode'), 'single')
  await $('button[data-mode=double]').click()
  await loaded(2)
  assert.equal(await $('.counter').textContent(), '1–2 / 23')
  await shot('first-pair')
  await $('button[data-mode=single]').click()
  await jump(7)
  await shot('paper')
  console.log(
    'Text layer',
    await $('.leaf[data-page="7"] .words').evaluate((e) => [
      e.querySelectorAll('span').length,
      e.textContent.slice(0, 140),
    ]),
  )
  await drag('.leaf', 0.12, 0.373, 0.69, 0.373)
  console.log('selection', await p.evaluate(() => window.getSelection().toString().slice(0, 150)))
  await shot('palette')
  await $('.palette').waitFor()
  // Exercise standalone preview without touching the system clipboard.
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        async write([item]) {
          const text = await (await item.getType('text/plain')).text()
          const image = await item.getType('image/png')
          window.copiedQuote = { text, size: image.size }
        },
      },
    })
  })
  await act('ask').click()
  await p.waitForFunction(() => window.copiedQuote)
  const copiedQuote = await p.evaluate(() => {
    delete navigator.clipboard
    return window.copiedQuote
  })
  assert(copiedQuote.text.includes('agent') && copiedQuote.text.includes('第 7 页'))
  assert(copiedQuote.size > 4000)
  await drag('.leaf', 0.12, 0.373, 0.69, 0.373)
  await $('[data-style="line"]').click()
  await $('[data-color="2"]').click()
  await $('.stroke.line').waitFor()
  await act('text-ink').click()
  await $('[data-ink="#d42e3d"]').click()
  await btn('text').click()
  await p.mouse.click(...(await point('.leaf', 0.117, 0.407)))
  await $('.writing').fill('先选任务，再分配节点。')
  await $('.writing').press('Enter')
  await $('.bound-text').fill('**智能体**作出选择')
  const label = $('.scribble')
  assert.equal(await label.evaluate((e) => getComputedStyle(e).color), 'rgb(212, 46, 61)')
  const moveBy = async (selector, x, y) => {
    const [sx, sy] = await point(selector, 0.5, 0.5)
    await p.mouse.move(sx, sy)
    await p.mouse.down()
    await p.mouse.move(sx + x, sy + y, { steps: 10 })
    await p.mouse.up()
  }
  const before = await label.boundingBox()
  await moveBy('.scribble', 82, 15)
  const moved = await label.boundingBox()
  assert(Math.abs(moved.x - before.x - 82) < 2 && Math.abs(moved.y - before.y - 15) < 2, '文字拖动')
  await $('.memo-resize').waitFor()
  await moveBy('.memo-resize', 55, 13)
  const scaled = await label.boundingBox()
  assert(scaled.height > moved.height + 3, '文字缩放')
  const memoStyle = await label.evaluate((e) => [
    e.style.fontSize,
    e.style.color,
    e.parentElement.style.left,
    e.parentElement.style.top,
  ])
  await shot('resize')
  await act('text-ink').click()
  await $('[data-ink="#117550"]').click()
  assert.equal(
    await label.evaluate((e) => getComputedStyle(e).color),
    'rgb(212, 46, 61)',
    '设置默认色不改变现有批注',
  )
  await $('.free').fill('## 阅读笔记\n- 一条**重点**')
  await saved()
  assert.equal(await $('.free strong').textContent(), '重点')
  await shot('notes')
  const initialRatio = (await panes()).ratio
  await splitAt(0.7)
  await saved()
  await shot('wide-notes')
  await p.reload()
  await chooseSample()
  await loaded(7)
  assert(Math.abs((await panes()).ratio - 0.7) < 0.002, '重开后恢复分栏比例')
  await act('tree').click()
  assert(Math.abs((await panes()).ratio - 0.7) < 0.002, '目录不参与 PDF 和笔记的比例计算')
  const fileWidth = (await $('.files').boundingBox()).width
  await splitAt(0.62)
  assert.equal((await $('.files').boundingBox()).width, fileWidth)
  await shot('wide-notes-tree')
  await act('tree').click()
  await splitAt(0.96)
  await splitAt(0.08)
  await divider.dblclick()
  assert(Math.abs((await panes()).ratio - 0.5) < 0.002, '双击平分')
  const even = (await panes()).notes.width
  await divider.press('ArrowLeft')
  assert(Math.abs((await panes()).notes.width - even - 12) < 1)
  await p.setViewportSize({ width: 620, height: 850 })
  await splitAt(0.6)
  await p.setViewportSize({ width: 1180, height: 850 })
  assert(Math.abs((await panes()).ratio - 0.6) < 0.002)
  await splitAt(initialRatio)
  await saved()
  assert.equal(await $('.page-menu select').inputValue(), '7')
  assert.equal(await $('.free strong').textContent(), '重点')
  console.log('Unrestricted note split, folder rail, persisted ratio, keyboard and reset passed')
  await btn('region').click()
  await drag('.leaf', 0.21, 0.077, 0.785, 0.28)
  await $('.capture-tools').waitFor()
  await drag('[data-edge="se"]', 0.5, 0.5, 1.25, 1.6)
  await $('button[data-pen=line]').click()
  await drag('.capture', 0.4, 0.34, 0.64, 0.34)
  await $('button[data-pen=draw]').click()
  await drag('.capture', 0.39, 0.53, 0.68, 0.56)
  await shot('region')
  await act('discard').click()
  assert.equal(await p.locator('.capture, .stroke.region, .ink-layer').count(), 0)
  await $('button[data-mode=double]').click()
  await loaded(7)
  await loaded(8)
  const pair = await Promise.all(
    [7, 8, 9].map((n) => $('.page-slot[data-number="' + n + '"]').boundingBox()),
  )
  assert.equal(pair[0].y, pair[1].y)
  assert(pair[1].x > pair[0].x && pair[2].y > pair[0].y)
  assert.equal(await $('.counter').textContent(), '7–8 / 23')
  await shot('double')
  await $('button[data-mode=single]').click()
  await loaded(7)
  await act('tree').click()
  await shot('tree')
  await $('.folder').click()
  await $('.file-row[data-path="子目录/second.pdf"]').click()
  await p.waitForFunction(() => document.querySelector('.name').textContent === 'second.pdf')
  await loaded(1)
  assert.equal(await $('#ink-options input').inputValue(), '#117550')
  assert.equal(await $('.free').textContent(), '')
  await act('tree').click()
  await $('.file-row[data-path="阅读样例.pdf"]').click()
  await loaded(7)
  assert.equal(await $('.bound-text').textContent(), '**智能体**作出选择')
  assert.equal(await $('.free strong').textContent(), '重点')
  const download = p.waitForEvent('download')
  await act('export').click()
  const copy = await download
  const output = await fs.readFile(await copy.path())
  assert.equal((await PDFDocument.load(output)).getPageCount(), 23)
  if (artifacts) await fs.writeFile(path.join(artifacts, 'export.pdf'), output)
  await p.reload()
  await chooseSample()
  await loaded(7)
  assert.equal(await $('.stroke.line').isVisible(), true)
  assert.deepEqual(
    await label.evaluate((e) => [
      e.style.fontSize,
      e.style.color,
      e.parentElement.style.left,
      e.parentElement.style.top,
    ]),
    memoStyle,
  )
  assert.equal(await $('#ink-options input').inputValue(), '#117550')
  const region = await $('.paper-area').boundingBox()
  await p.mouse.move(region.x + region.width * 0.5, region.y + region.height * 0.45)
  const leafBox = await $('.leaf[data-page="7"]').boundingBox()
  await p.mouse.wheel(0, Math.floor(leafBox.height - region.height * 0.45))
  await p.waitForTimeout(300)
  await loaded(8)
  const boundary = await $('.leaf[data-page="8"]').boundingBox()
  assert(
    boundary.y > region.y + 40 && boundary.y < region.y + region.height - 40,
    '连续滚动时同屏显示前后两页',
  )
  await shot('continuous')
  await p.mouse.wheel(0, 400)
  await p.waitForTimeout(450)
  assert.equal(await $('.page-menu select').inputValue(), '8')
  const scrollState = await $('.paper-area').evaluate((a) => a.scrollTop)
  await saved()
  await p.reload()
  await chooseSample()
  await loaded(8)
  assert(
    Math.abs(scrollState - (await $('.paper-area').evaluate((a) => a.scrollTop))) < 4,
    '重开后保留页内位置',
  )
  assert((await p.locator('.leaf').count()) < 9, '未渲染全部页面')
  await jump(7)
  await loaded(7)
  assert.equal(await $('.free strong').textContent(), '重点')
  await act('find').click()
  await $('.find-box input').fill('scheduler')
  await p.waitForFunction(() => document.querySelector('.matches').textContent.includes('/'))
  await act('find-close').click()
  await jump(7)
  const widthPicker = $('.margin-control select')
  const body7 = '.leaf[data-page="7"]'
  const left = body7 + ' .margin-left',
    right = body7 + ' .margin-right'
  const marginNote = (side) => body7 + ' .memo-object[data-side="' + side + '"] .scribble'
  assert.equal(await widthPicker.inputValue(), '20')
  const initialBox = await $(body7).boundingBox()
  for (const side of [left, right])
    assert(Math.abs((await $(side).boundingBox()).width - initialBox.width * 0.2) < 1)
  await p.mouse.dblclick(...(await point(left, 0.2, 0.23)))
  await $('.writing').fill('左侧笔记：调度器怎样选择节点？')
  await $('.writing').press('Enter')
  await btn('text').click()
  await p.mouse.click(...(await point(right, 0.45, 0.44)))
  await $('.writing').fill('右侧笔记：结合图 2 理解')
  await $('.writing').press('Enter')
  await p.keyboard.press('Escape')
  await saved()
  assert.equal(await p.locator('.bound-text').count(), 3)
  const checkMargins = async () => {
    const paper = await $(body7).boundingBox(),
      sheet = await $('.page-slot[data-number="7"]').boundingBox()
    const lhs = await $(marginNote('left')).boundingBox(),
      rhs = await $(marginNote('right')).boundingBox()
    assert(lhs.x >= sheet.x - 1 && lhs.x + lhs.width <= paper.x + 1, '左侧文字超出留白')
    assert(
      rhs.x >= paper.x + paper.width - 1 && rhs.x + rhs.width <= sheet.x + sheet.width + 1,
      '右侧文字超出留白',
    )
    const existing = await $(marginNote('page')).evaluate((e) => [
      e.style.fontSize,
      e.style.color,
      e.parentElement.style.left,
      e.parentElement.style.top,
    ])
    assert.deepEqual(existing, memoStyle)
  }
  await checkMargins()
  await shot('margins')
  await widthPicker.selectOption('30')
  await checkMargins()
  await shot('wider')
  await $('button[data-mode=double]').click()
  await loaded(7)
  await loaded(8)
  await checkMargins()
  await shot('paired-margins')
  await $('button[data-mode=single]').click()
  await loaded(7)
  await widthPicker.selectOption('0')
  assert.equal(await p.locator(body7 + ' .memo-object').count(), 1)
  assert.equal(await p.locator('.bound-text').count(), 3)
  await p.getByRole('button', { name: '第 7 页 · 左侧' }).click()
  await checkMargins()
  await jump(7)
  await widthPicker.selectOption('25')
  await saved()
  await p.reload()
  await chooseSample()
  await loaded(7)
  assert.equal(await widthPicker.inputValue(), '25')
  await checkMargins()
  const rightBox = await $(marginNote('right')).boundingBox()
  await moveBy(marginNote('right'), -rightBox.width - 65, 13)
  assert.equal(await p.locator(marginNote('page')).count(), 2, '从右侧拖回正文')
  await act('undo').click()
  await checkMargins()
  await saved()
  const annotated = p.waitForEvent('download')
  await act('export').click()
  const widened = await fs.readFile(await (await annotated).path())
  if (artifacts) await fs.writeFile(path.join(artifacts, 'margins.pdf'), widened)
  const pdfCopy = await PDFDocument.load(widened)
  const pdfSource = await PDFDocument.load(await fs.readFile(sample))
  for (const num of [0, 6, 22]) {
    const old = pdfSource.getPage(num).getCropBox(),
      now = pdfCopy.getPage(num).getCropBox()
    assert(Math.abs(now.width - old.width * 1.5) < 0.01)
    assert.equal(now.height, old.height)
  }
  console.log('Both gutters / body anchors / Markdown / widened PDF passed')
  await p.emulateMedia({ colorScheme: 'dark' })
  for (const width of [945, 736, 420, 320]) {
    await p.setViewportSize({ width, height: 760 })
    await p.waitForTimeout(90)
    await shot('width-' + width)
    assert(await p.evaluate(() => document.body.scrollWidth <= innerWidth))
  }
  console.log('Local reader / persistence / export passed')
  // Run the packaged MCP server. Only the parent UI host is simulated here.
  client = new Client({ name: 'test-ui', version: '1.0.0' })
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ['plugins/codex-pdf/dist/server.cjs'] }),
  )
  const tool = (await client.listTools()).tools.find((item) => item.name === 'open_pdf')
  const resource = (await client.readResource({ uri: tool._meta.ui.resourceUri })).contents[0].text
  const result = await client.callTool({ name: 'open_pdf', arguments: { path: folder, page: 7 } })
  const host = await browser.newPage({ viewport: { width: 1120, height: 820 } })
  host.on('crash', () => console.error('Test host renderer crashed'))
  await host.route('**/*', (route) =>
    route.request().url() === 'http://127.0.0.1:39999/reader'
      ? route.fulfill({
          contentType: 'text/html; charset=utf-8',
          // Match Codex's image policy. A preview that accepts blob: URLs
          // would miss failures in the desktop reader.
          headers: { 'Content-Security-Policy': "img-src 'self' data:" },
          body: resource,
        })
      : route.abort(),
  )
  host.setDefaultTimeout(6500)
  host.on('pageerror', (e) => {
    errors.push(e.message)
    console.error('frame error', e.message.slice(0, 160))
  })
  host.on('console', (msg) => {
    if (msg.type() === 'error') console.log('Host', msg.text().slice(0, 150))
  })
  await host.exposeFunction('callMcp', (params) => client.callTool(params))
  await host.setContent(
    '<style>*{margin:0;border:0}iframe{width:100%;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>',
  )
  await host.evaluate(
    ({ result }) => {
      const f = document.querySelector('iframe')
      window.requests = []
      window.sent = []
      window.addEventListener('message', async (e) => {
        if (e.source !== f.contentWindow || !e.data?.method) return
        const { method, id, params } = e.data
        const send = (msg) => f.contentWindow.postMessage({ jsonrpc: '2.0', ...msg }, '*')
        window.requests.push(method)
        if (method === 'ui/initialize')
          send({
            id,
            result: {
              protocolVersion: params.protocolVersion,
              hostInfo: { name: 'local-harness', version: '1.0.0' },
              hostCapabilities: {
                serverTools: {},
                experimental: { 'openai/message': {} },
                message: { text: {}, image: {} },
              },
              hostContext: { theme: 'light', displayMode: 'fullscreen' },
            },
          })
        else if (method === 'ui/notifications/initialized') {
          send({ method: 'ui/notifications/tool-input', params: { arguments: {} } })
          send({ method: 'ui/notifications/tool-result', params: result })
        } else if (method === 'tools/call') send({ id, result: await window.callMcp(params) })
        else if (method === 'ui/message') {
          window.sent.push(params)
          send({ id, result: {} })
        } else if (id != null) send({ id, result: {} })
      })
      f.src = 'http://127.0.0.1:39999/reader'
    },
    { result },
  )
  const app = host.frameLocator('iframe')
  await host.waitForTimeout(1200)
  console.log(
    'MCP bridge',
    await host.evaluate(() => window.requests.slice(0, 10)),
    await app.locator('.problem span').textContent(),
  )
  await app.locator('.picker-pdfs .picker-row[data-path="阅读样例.pdf"]').waitFor()
  assert.equal(await app.locator('.leaf[data-page]').count(), 0)
  if (artifacts) await host.screenshot({ path: path.join(artifacts, 'plugin-picker.png') })
  await app.locator('.picker-pdfs .picker-row[data-path="阅读样例.pdf"]').click()
  await app.locator('.leaf[data-page="7"][data-ready]').waitFor()
  await app.locator('[data-mark=region]').click()
  const rect = await app.locator('.leaf[data-page="7"]').boundingBox()
  const pt = (x, y) => [rect.x + rect.width * x, rect.y + rect.height * y]
  await host.mouse.move(...pt(0.215, 0.08))
  await host.mouse.down()
  await host.mouse.move(...pt(0.78, 0.27), { steps: 8 })
  await host.mouse.up()
  await app.locator('button[data-pen=line]').click()
  await host.mouse.move(...pt(0.475, 0.145))
  await host.mouse.down()
  await host.mouse.move(...pt(0.58, 0.145), { steps: 6 })
  await host.mouse.up()
  assert.equal(await host.evaluate(() => window.sent.length), 0)
  await app.locator('[data-action=to-chat]').click()
  await host.waitForFunction(() => window.sent.length > 0)
  assert.equal(
    await app.locator('.capture, .stroke.region, .ink-layer').count(),
    0,
    '发送后不保留选框或截图画线',
  )
  assert.equal(await app.locator('.capture-tools').isVisible(), false)
  const payload = await host.evaluate(() => window.sent[0])
  assert.equal(payload._meta['openai/message'].send, false)
  assert.equal(payload._meta['openai/message'].target, 'active')
  assert.equal(payload.content[1].mimeType, 'image/png')
  const png = Buffer.from(payload.content[1].data, 'base64')
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  assert(png.length > 4000)
  if (artifacts) await fs.writeFile(path.join(artifacts, 'selection.png'), png)
  const askForQuote = async (number, page, name) => {
    const leaf = app.locator('.leaf[data-page="' + page + '"]')
    const canvas = leaf.locator('canvas.pdf')
    const before = await canvas.evaluate((node) => node.toDataURL())
    const quote = await leaf.evaluate((node) => {
      const sel = window.getSelection()
      const bounds = node.getBoundingClientRect()
      const range = sel.isCollapsed ? node.querySelector('.stroke.line') : sel.getRangeAt(0)
      const box = range.getBoundingClientRect()
      return {
        text: sel.toString().trim(),
        top: (box.top - bounds.top) / bounds.height,
        bottom: (box.bottom - bounds.top) / bounds.height,
      }
    })
    assert.equal(await host.evaluate(() => window.sent.length), number - 1, '选择文字不应自动发送')
    await app.locator('[data-action=ask]').click()
    await host.waitForFunction((n) => window.sent.length === n, number)
    const message = await host.evaluate(() => window.sent.at(-1))
    assert.deepEqual(message._meta['openai/message'], { target: 'active', send: false })
    assert.deepEqual(
      message.content.map((c) => c.type),
      ['text', 'image'],
    )
    const [caption, attachment] = message.content
    assert(caption.text.includes('阅读样例.pdf · 第 ' + page + ' 页'))
    assert(caption.text.includes(quote.text || 'agent'))
    assert.equal(attachment.mimeType, 'image/png')
    assert(attachment.data.length < 4 * 1024 * 1024)
    assert(
      await canvas.evaluate((node, original) => node.toDataURL() === original, before),
      '提问不能修改阅读器中的 PDF 画布',
    )
    const check = await canvas.evaluate(async (node, data) => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + data
      await image.decode()
      const { width, height } = image
      const temp = document.createElement('canvas')
      temp.width = width
      temp.height = height
      const ctx = temp.getContext('2d', { willReadFrequently: true })
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(node, 0, 0, width, height)
      const original = ctx.getImageData(0, 0, width, height).data
      ctx.drawImage(image, 0, 0)
      const actual = ctx.getImageData(0, 0, width, height).data
      let top = height,
        bottom = 0,
        yellow = 0
      for (let i = 0; i < actual.length; i += 4) {
        if (
          actual[i] === original[i] &&
          actual[i + 1] === original[i + 1] &&
          actual[i + 2] === original[i + 2]
        )
          continue
        const y = Math.floor(i / 4 / width)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
        if (actual[i] > 245 && actual[i + 1] > 200 && actual[i + 2] < 140) yellow++
      }
      return {
        width,
        height,
        ratio: node.width / node.height,
        top: top / height,
        bottom: bottom / height,
        yellow,
      }
    }, attachment.data)
    assert(Math.abs(check.width / check.height - check.ratio) < 0.001, '截图须仅含一张原比例页面')
    assert(check.yellow > 60, '选中文本应有可见的黄色定位标记')
    assert(
      Math.abs(check.top - quote.top) < 0.006 && Math.abs(check.bottom - quote.bottom) < 0.006,
      '仅所选行应与原始页面有差异，不能带入其他批注或笔记 ' + JSON.stringify({ check, quote }),
    )
    if (artifacts)
      await fs.writeFile(path.join(artifacts, name + '.png'), Buffer.from(attachment.data, 'base64'))
    console.log('Quote draft', name, check.width, check.height, check.yellow)
  }
  await host.mouse.move(...pt(0.12, 0.376))
  await host.mouse.down()
  await host.mouse.move(...pt(0.68, 0.376), { steps: 9 })
  await host.mouse.up()
  await askForQuote(2, 7, 'text-page')
  assert((await host.evaluate(() => window.sent[1].content[0].text)).includes('agent'))
  await app.locator('[data-mark=region]').click()
  await host.mouse.move(...pt(-0.24, 0.18))
  await host.mouse.down()
  await host.mouse.move(...pt(0.03, 0.4), { steps: 8 })
  await host.mouse.up()
  await app.locator('[data-action=to-chat]').click()
  await host.waitForFunction(() => window.sent.length === 3)
  const marginPng = Buffer.from(await host.evaluate(() => window.sent[2].content[1].data), 'base64')
  assert(marginPng.length > 1500, '左侧白边截图应含笔记文字')
  if (artifacts) await fs.writeFile(path.join(artifacts, 'left-margin.png'), marginPng)
  console.log('MCP server and embedded UI passed, PNG attachment bytes', png.length)
  const mode = app.locator('.workflow-picker select')
  const changeMode = async (value) => {
    await mode.selectOption(value)
    await app.locator('.desk[data-workflow="' + value + '"]:not(.switching)').waitFor()
  }
  const pastePNG = async (editor) => {
    await editor.evaluate((node, source) => {
      const dt = new DataTransfer()
      const bytes = Uint8Array.from(atob(source), (c) => c.charCodeAt(0))
      dt.items.add(new File([bytes], 'test-clipboard.png', { type: 'image/png' }))
      node.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }),
      )
    }, png.toString('base64'))
    await editor.locator('.journal-image img').first().waitFor()
    await editor
      .locator('.journal-image img')
      .first()
      .evaluate((img) => img.decode())
  }
  await changeMode('writing')
  const splitHandle = await app.locator('[data-handle=notes]').boundingBox()
  await host.mouse.move(splitHandle.x + splitHandle.width / 2, splitHandle.y + splitHandle.height / 2)
  await host.mouse.down()
  await host.mouse.move(380, 410, { steps: 8 })
  await host.mouse.up()
  assert(Math.abs((await app.locator('.notes').boundingBox()).width - 740) < 2)
  await app.locator('[data-handle=notes]').dblclick()
  for (const q of [
    '.linked-block',
    '[data-mark=text]',
    '[data-action=undo]',
    '.margin-control',
    '.memo-object',
    '.stroke',
    '.page-margin',
  ]) {
    assert.equal(await app.locator(q).first().isVisible(), false, q + ' should be hidden')
  }
  assert.equal(await app.locator('[data-mark=region]').isVisible(), true)
  const writingRect = await app.locator('.leaf[data-page="7"]').boundingBox()
  const coords = (x, y) => [
    writingRect.x + x * writingRect.width,
    writingRect.y + y * writingRect.height,
  ]
  await host.mouse.move(...coords(0.28, 0.375))
  await host.mouse.down()
  await host.mouse.move(...coords(0.57, 0.392), { steps: 7 })
  await host.mouse.up()
  await app.locator('[data-action=ask]').waitFor()
  assert.equal(await app.locator('.colors').isVisible(), false)
  await askForQuote(4, 7, 'writing-multiline')
  const twoLines = await host.evaluate(() => window.sent[3].content[0].text)
  assert(twoLines.includes('evaluates') && twoLines.includes('appropriate next action'))
  assert(!twoLines.includes('Environment'), '选两行不应带入下一段文字')
  await app.locator('[data-mark=region]').click()
  await host.mouse.move(...coords(0.21, 0.075))
  await host.mouse.down()
  await host.mouse.move(...coords(0.78, 0.28), { steps: 7 })
  await host.mouse.up()
  await app.locator('[data-action=to-chat]').click()
  await host.waitForFunction(() => window.sent.length === 5)
  assert.equal(await host.evaluate(() => window.sent[4].content[1].mimeType), 'image/png')
  await app.locator('.tree-switch').click()
  assert(await app.locator('.files').isVisible())
  assert((await app.locator('#ps-links button').count()) > 5)
  await app.locator('.files .file-row').first().waitFor()
  const rail = await app.locator('.files').boundingBox()
  const notesPane = await app.locator('.notes').boundingBox()
  assert(rail.width > 120 && rail.x >= notesPane.x + notesPane.width - 1 && rail.x + rail.width <= 1121)
  await host.waitForTimeout(150)
  if (artifacts) await host.screenshot({ path: path.join(artifacts, 'writing-tree.png') })
  await app.locator('.tree-switch').click()
  const journal = app.locator('.free')
  assert((await journal.textContent()).includes('一条'))
  await journal.fill('## 方法部分\n图 2 里需要补充信息流的解释。')
  await journal.press('Meta+End')
  await pastePNG(journal)
  await host.keyboard.insertText('检查箭头的说明')
  await app.locator('.journal-image img').waitFor()
  await app.getByText('已保存到本机', { exact: true }).waitFor()
  console.log('Journal after paste', await journal.textContent())
  if (artifacts) await host.screenshot({ path: path.join(artifacts, 'writing.png') })
  await app.locator('.journal-image img').click()
  await app.locator('.picture-viewer[open]').waitFor()
  await app.locator('.picture-viewer[open] img').evaluate((img) => img.decode())
  await app.locator('[data-action=close-picture]').click()
  await changeMode('reading')
  assert.equal(await app.locator('.linked-list .note-entry').count(), 3)
  assert.equal(await app.locator('.margin-control select').inputValue(), '25')
  const line = await app.locator('.leaf[data-page="7"] .stroke.line').first().boundingBox()
  await host.mouse.click(line.x + line.width / 2, line.y + line.height / 2)
  await app.locator('[data-action=erase]').waitFor()
  await askForQuote(6, 7, 'saved-line')
  await app.locator('button[data-mode=double]').click()
  const rightPage = app.locator('.leaf[data-page="8"][data-ready]')
  await rightPage.waitFor()
  await rightPage
    .locator('.words span')
    .filter({ hasText: /[a-zA-Z]{6}/ })
    .first()
    .selectText()
  await app.locator('[data-action=ask]').waitFor()
  await askForQuote(7, 8, 'right-page')
  await app.locator('button[data-mode=single]').click()
  await app.locator('.page-menu select').selectOption('7')
  await app.locator('.leaf[data-page="7"][data-ready]').waitFor()
  assert((await journal.textContent()).includes('检查箭头的说明'))
  await journal.press('Meta+End')
  await pastePNG(journal)
  await app.locator('.journal-image').nth(1).waitFor()
  await journal.press('Meta+z')
  assert.equal(await app.locator('.journal-image').count(), 1)
  await changeMode('writing')
  await app.locator('.tree-switch').click()
  await app.locator('.folder').click()
  await app.locator('.file-row[data-path="子目录/second.pdf"]').click()
  await app.locator('.desk[data-workflow=reading] .leaf[data-ready]').first().waitFor()
  assert.equal(await journal.textContent(), '')
  const imagesDir = path.join(folder, '.codex-pdf', 'images')
  const [imageFile] = await fs.readdir(imagesDir)
  const storedImage = path.join(imagesDir, imageFile)
  // Simulate a missing local file on reopen, then restore it and retry
  // without touching the Markdown or reloading the whole document.
  await fs.rename(storedImage, storedImage + '.offline')
  await app.locator('.tree-switch').click()
  await app.locator('.file-row[data-path="阅读样例.pdf"]').click()
  const retry = journal.getByRole('button', { name: '截图加载失败，点击重试' })
  await retry.waitFor()
  const offlineDraft = await journal.textContent()
  assert(offlineDraft.includes(imageFile) && !offlineDraft.includes('重试'))
  await fs.rename(storedImage + '.offline', storedImage)
  await retry.click()
  await app.locator('.desk[data-workflow=writing] .journal-image img').waitFor()
  await app.locator('.journal-image img').evaluate((img) => img.decode())
  const draft = await journal.textContent()
  assert.equal(draft, offlineDraft)
  const noteFile = await fs.readFile(path.join(folder, '阅读样例.md'), 'utf8')
  assert(noteFile.includes('![截图](.codex-pdf/images/'))
  assert(!noteFile.includes('data:image') && !noteFile.includes('blob:'))
  assert(noteFile.includes('智能体'))
  assert.equal((await fs.readdir(path.join(folder, '.codex-pdf', 'images'))).length, 1)
  await fs.writeFile(path.join(folder, file), await second.save())
  await app.locator('[data-action=refresh-pdf]').click()
  await app
    .getByText(/2 \/ 2/)
    .first()
    .waitFor()
  assert.equal(await mode.inputValue(), 'writing')
  assert.equal(await journal.textContent(), draft)
  await app.locator('.journal-image img').evaluate((img) => img.decode())
  await p.reload()
  await chooseSample()
  await p.setViewportSize({ width: 1060, height: 780 })
  await $('.desk[data-workflow=writing] .free img').waitFor()
  await $('.free img').evaluate((img) => img.decode())
  assert.equal(await $('.free').textContent(), draft)
  await $('.free img').click()
  await act('remove-picture').click()
  assert.equal(await p.locator('.free img').count(), 0)
  await $('.free').press('Meta+z')
  await $('.free img').waitFor()
  console.log('Persistent writing mode, both question paths, recompilation, paste and reopen passed')
  assert.deepEqual(errors, [])
} finally {
  await client?.close()
  await browser?.close()
  service.close()
  await fs.rm(folder, { recursive: true, force: true })
}
