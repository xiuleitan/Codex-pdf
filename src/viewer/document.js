import * as pdfjs from 'pdfjs-dist'
import { PDFDocument, degrees, rgb } from 'pdf-lib'
import { decode, rpc } from './host.js'
import { DEFAULT_MARGIN, noteStart, noteWidth, sheetFactor } from '../margins.js'

let workerUrl
async function initWorker() {
  if (workerUrl) return
  const compressed = decode(document.getElementById('worker').textContent.trim())
  const code = await new Response(
    new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')),
  ).arrayBuffer()
  workerUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
}
class BinaryDataFactory {
  async fetch({ kind, filename }) {
    const { bytes } = await rpc('asset', { kind, filename })
    return decode(bytes)
  }
}
export async function loadDocument(data) {
  await initWorker()
  const task = pdfjs.getDocument({
    data,
    BinaryDataFactory,
    useWorkerFetch: false,
    useSystemFonts: false,
    cMapPacked: true,
    cMapUrl: 'cmaps/',
    standardFontDataUrl: 'standard_fonts/',
    wasmUrl: 'wasm/',
    isEvalSupported: false,
    enableXfa: false,
  })
  try {
    return await task.promise
  } catch (error) {
    await task.destroy()
    throw error
  }
}
export async function getOutline(pdf) {
  const rows = []
  async function visit(nodes, depth) {
    for (const node of nodes || []) {
      let page
      try {
        const dest = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest
        if (dest) page = (typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0])) + 1
      } catch {
        /* Some PDFs have dangling destinations. */
      }
      if (page && page <= pdf.numPages) rows.push({ title: node.title, page, depth })
      if (node.items?.length) await visit(node.items, depth + 1)
    }
  }
  await visit(await pdf.getOutline(), 0)
  return rows
}

const running = new WeakMap()
export function cancelPage(leaf) {
  const old = running.get(leaf)
  old?.render?.cancel()
  old?.text?.cancel()
  running.delete(leaf)
  leaf.querySelector('.words').replaceChildren()
  const canvas = leaf.querySelector('.pdf')
  canvas.width = canvas.height = 1
  old?.page?.cleanup()
  leaf.removeAttribute('data-page')
  leaf.removeAttribute('data-ready')
}
export function resizeText(leaf) {
  const state = running.get(leaf)
  if (state?.width)
    leaf.style.setProperty(
      '--total-scale-factor',
      String(leaf.getBoundingClientRect().width / state.width),
    )
}
export async function showPage(leaf, pdf, num) {
  const old = running.get(leaf)
  if (old?.pdf === pdf && old.num === num) return old.promise
  cancelPage(leaf)
  const job = { pdf, num }
  running.set(leaf, job)
  leaf.dataset.page = String(num)
  const canvas = leaf.querySelector('.pdf'),
    text = leaf.querySelector('.words')
  canvas.style.visibility = 'hidden'
  canvas.setAttribute('aria-label', 'PDF 第 ' + num + ' 页')
  job.promise = (async () => {
    try {
      const page = await pdf.getPage(num)
      if (running.get(leaf) !== job) return
      job.page = page
      const view = page.getViewport({ scale: 1 })
      job.width = view.width
      const scale = Math.min(
        Math.max(1280, Math.min(2050, leaf.clientWidth * Math.max(2, window.devicePixelRatio || 1))) /
          view.width,
        3200 / view.height,
        Math.sqrt(6500000 / (view.width * view.height)),
      )
      const viewport = page.getViewport({ scale })
      // Render offscreen before committing to avoid stale frames on fast paging.
      const surface = document.createElement('canvas')
      surface.width = Math.round(viewport.width)
      surface.height = Math.round(viewport.height)
      leaf.dataset.ratio = String(view.height / view.width)
      resizeText(leaf)
      job.render = page.render({ canvas: surface, viewport })
      const layer = new pdfjs.TextLayer({
        viewport: view,
        container: text,
        textContentSource: page.streamTextContent(),
      })
      job.text = layer
      await Promise.all([
        job.render.promise,
        layer.render().catch(() => {
          if (running.get(leaf) === job) text.replaceChildren()
        }),
      ])
      if (running.get(leaf) !== job) return
      canvas.width = surface.width
      canvas.height = surface.height
      canvas.getContext('2d').drawImage(surface, 0, 0)
      surface.width = surface.height = 1
      canvas.style.visibility = 'visible'
      leaf.dataset.ready = 'true'
      resizeText(leaf)
      job.render = job.text = null
    } catch (e) {
      if (running.get(leaf) === job) {
        running.delete(leaf)
        throw e
      }
    }
  })()
  return job.promise
}

export function readSelection(leaf, range) {
  const words = leaf.querySelector('.words')
  if (!words.contains(range.endContainer)) return null
  const selected = range.toString().trim()
  if (!selected) return null
  const bounds = leaf.getBoundingClientRect(),
    boxes = []
  const pct = (v, dim) => Math.max(0, Math.min(100, Math.round((v / dim) * 100000) / 1000))
  for (const span of words.querySelectorAll('span:not(.markedContent)')) {
    if (!range.intersectsNode(span) || !span.textContent.trim()) continue
    const intersection = document.createRange()
    intersection.selectNodeContents(span)
    if (intersection.compareBoundaryPoints(Range.START_TO_START, range) < 0)
      intersection.setStart(range.startContainer, range.startOffset)
    if (intersection.compareBoundaryPoints(Range.END_TO_END, range) > 0)
      intersection.setEnd(range.endContainer, range.endOffset)
    for (const r of intersection.getClientRects()) {
      if (r.width < 0.4 || r.height < 0.4) continue
      const left = pct(r.left - bounds.left, bounds.width),
        top = pct(r.top - bounds.top, bounds.height)
      const width = pct(r.width, bounds.width),
        height = pct(r.height, bounds.height)
      const previous = boxes.at(-1)
      if (
        previous &&
        Math.abs(previous[1] - top) < height * 0.22 &&
        left >= previous[0] &&
        left < previous[0] + previous[2] + 1
      ) {
        previous[2] = Math.min(100, Math.max(previous[2], left + width - previous[0]))
      } else boxes.push([left, top, width, height])
    }
  }
  return boxes.length
    ? {
        page: Number(leaf.dataset.page),
        text: window.getSelection().toString().trim() || selected,
        boxes,
      }
    : null
}

function addOverlay(canvas, num, state, colors, margin) {
  const ctx = canvas.getContext('2d'),
    W = canvas.width / sheetFactor(margin),
    H = canvas.height
  ctx.save()
  ctx.translate((canvas.width - W) / 2, 0)
  for (const a of state.marks.filter((a) => a.page === num)) {
    ctx.fillStyle = colors[a.color]
    ctx.globalAlpha = a.kind === 'line' ? 1 : 0.4
    for (const [x, y, w, h] of a.boxes) {
      const thickness = a.kind === 'line' ? Math.max(2, W * 0.002) : (h * H) / 100
      ctx.fillRect((x * W) / 100, ((y + h) * H) / 100 - thickness, (w * W) / 100, thickness)
    }
  }
  ctx.globalAlpha = 1
  ctx.textBaseline = 'top'
  for (const n of state.memos.filter((n) => n.page === num)) {
    if (n.side && !margin) continue
    const font = W * 0.026 * (n.scale ?? 1)
    ctx.font = '500 ' + font + 'px sans-serif'
    ctx.fillStyle = n.color || '#255dad'
    const available = (noteWidth(n, margin) * W) / 100,
      lines = []
    let line = ''
    for (const c of n.text.replaceAll('**', '') + '\n') {
      if (c === '\n' || (line && ctx.measureText(line + c).width > available)) {
        lines.push(line)
        line = ''
      }
      if (c !== '\n') line += c
    }
    const width = lines.reduce((w, s) => Math.max(w, ctx.measureText(s).width), 0)
    const x = (noteStart(n, margin, (width / W) * 100) * W) / 100
    const spacing = font * 1.36
    const top = Math.max(0, Math.min((n.top * H) / 100, H * 0.9975 - spacing * lines.length))
    lines.forEach((str, i) => ctx.fillText(str, x, top + i * spacing, available))
  }
  ctx.restore()
}

// Selection boxes are percentages of the original page, independent of
// screen zoom, extra writing space and the other page in a spread.
export function selectionPageImage(leaf, { page, boxes }) {
  if (!leaf?.dataset.ready || Number(leaf.dataset.page) !== page)
    throw Error('请等待所选文字所在页加载完成。')
  if (!boxes?.length) throw Error('请重新选择要提问的原文。')
  const source = leaf.querySelector('canvas.pdf')
  // Draw only the PDF and this selection. Never paint on the viewer canvas
  // or include the reader's annotations, notes or controls in the attachment.
  const sheet = document.createElement('canvas')
  const ctx = sheet.getContext('2d')
  let scale = Math.min(1, 2400 / Math.max(source.width, source.height))
  try {
    for (;;) {
      const width = (sheet.width = Math.max(1, Math.round(source.width * scale)))
      const height = (sheet.height = Math.max(1, Math.round(source.height * scale)))
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(source, 0, 0, width, height)
      // Fill overlapping text runs once. Multiply keeps black glyphs sharp.
      ctx.globalCompositeOperation = 'multiply'
      ctx.fillStyle = '#ffe36a'
      ctx.beginPath()
      for (const [x, y, w, h] of boxes) {
        const pad = Math.max(1, (h * height) / 1200)
        ctx.rect(
          (x * width) / 100 - pad,
          (y * height) / 100 - pad,
          (w * width) / 100 + 2 * pad,
          (h * height) / 100 + 2 * pad,
        )
      }
      ctx.fill()
      const png = sheet.toDataURL('image/png')
      if (png === 'data:,') throw Error('整页截图生成失败，请重试。')
      // Keep image-heavy pages under 4 MiB including base64. Re-render from
      // the original each time so the selection never accumulates or blurs.
      const limit = 4 * 1024 * 1024
      if (png.length <= limit) return png
      scale *= Math.min(0.8, Math.sqrt(limit / png.length) * 0.94)
    }
  } finally {
    sheet.width = sheet.height = 1
  }
}

export function regionImage(leaf, info, trace, state, colors) {
  const source = leaf.querySelector('canvas.pdf')
  if (!leaf.dataset.ready) throw Error('请等待当前页加载完成。')
  const sheet = document.createElement('canvas')
  const margin = state.margin ?? 0
  sheet.width = Math.round(source.width * sheetFactor(margin))
  sheet.height = source.height
  const base = sheet.getContext('2d')
  base.fillStyle = 'white'
  base.fillRect(0, 0, sheet.width, sheet.height)
  base.drawImage(source, (sheet.width - source.width) / 2, 0)
  addOverlay(sheet, info.page, state, colors, margin)
  const [x, y, w, h] = info.box
  const tile = document.createElement('canvas')
  const scale = Math.min(1, 1700 / Math.max((w * source.width) / 100, (h * sheet.height) / 100))
  tile.width = Math.max(1, Math.round(((w * source.width) / 100) * scale))
  tile.height = Math.max(1, Math.round(((h * sheet.height) / 100) * scale))
  const ctx = tile.getContext('2d')
  ctx.drawImage(
    sheet,
    ((x + margin) * source.width) / 100,
    (y * sheet.height) / 100,
    (w * source.width) / 100,
    (h * sheet.height) / 100,
    0,
    0,
    tile.width,
    tile.height,
  )
  trace(ctx, info)
  sheet.width = sheet.height = 1
  return tile.toDataURL('image/png')
}

export async function annotatedPDF(pdf, state, colors) {
  const doc = await PDFDocument.load(await pdf.getData(), { updateMetadata: false })
  const targets = new Set([...state.marks, ...state.memos].map((a) => a.page))
  // "Original width" is a reading mode. Even when those notes are hidden
  // keep them on the exported sheet. Never shift the original text stream.
  const margin = state.margin || (state.memos.some((n) => n.side) ? DEFAULT_MARGIN : 0)
  for (let num = 1; num <= doc.getPageCount(); num++) {
    const page = doc.getPage(num - 1)
    const rotation = ((page.getRotation().angle % 360) + 360) % 360
    const sideways = rotation === 90 || rotation === 270
    const old = page.getCropBox()
    const W = sideways ? old.height : old.width
    const pad = (W * margin) / 100
    if (pad) {
      const media = page.getMediaBox()
      const x = old.x - (sideways ? 0 : pad),
        y = old.y - (sideways ? pad : 0)
      const width = old.width + (sideways ? 0 : 2 * pad),
        height = old.height + (sideways ? 2 * pad : 0)
      const mx = Math.min(media.x, x),
        my = Math.min(media.y, y)
      page.setMediaBox(
        mx,
        my,
        Math.max(media.x + media.width, x + width) - mx,
        Math.max(media.y + media.height, y + height) - my,
      )
      page.setCropBox(x, y, width, height)
      // Hide any bleed in the added strips of an already cropped source.
      for (const far of [false, true]) {
        page.drawRectangle({
          x: !sideways && far ? old.x + old.width : x,
          y: sideways && far ? old.y + old.height : y,
          width: sideways ? width : pad,
          height: sideways ? pad : height,
          color: rgb(1, 1, 1),
          borderWidth: 0,
        })
      }
    }
    if (!targets.has(num)) continue
    const { x, y, width, height } = page.getCropBox()
    const fullWidth = sideways ? height : width,
      H = sideways ? width : height
    const sheet = document.createElement('canvas')
    const scale = Math.min(1850 / W, 3000 / H, 3200 / fullWidth)
    sheet.width = Math.round(fullWidth * scale)
    sheet.height = Math.round(H * scale)
    addOverlay(sheet, num, state, colors, margin)
    const png = await doc.embedPng(sheet.toDataURL('image/png'))
    const dx = rotation === 90 || rotation === 180 ? width : 0
    const dy = rotation === 180 || rotation === 270 ? height : 0
    page.drawImage(png, { x: x + dx, y: y + dy, width: fullWidth, height: H, rotate: degrees(rotation) })
    sheet.width = sheet.height = 1
  }
  return await doc.save()
}
