import { rpc, decode } from './host.js'

const link = /^!\[截图\]\(\.codex-pdf\/images\/([0-9a-f]{64})\.png\)$/
const limit = 8 * 1024 * 1024
// The Codex image policy permits data: images but blocks blob: URLs.
// Only the view uses this representation. Markdown keeps the relative link.
const pngURL = (base64) => 'data:image/png;base64,' + base64

// Normalize clipboard bitmaps locally. Keep full resolution for ordinary
// screenshots and reduce only very large images before crossing the bridge.
async function pngBytes(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw Error('支持 PNG、JPEG 或 WebP 图片。')
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    let scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height))
    for (;;) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const encoded = canvas.toDataURL('image/png').split(',')[1]
      if (!encoded) throw Error('图片无法解码。')
      if ((encoded.length * 3) / 4 <= limit) return encoded
      scale *= 0.75
    }
  } finally {
    bitmap.close()
  }
}

async function loadImage(file, id) {
  const chunks = []
  let offset = 0
  for (;;) {
    const result = await rpc('image', { file, id, offset })
    const chunk = decode(result.bytes)
    if (!chunk.length || result.size > limit || offset + chunk.length > result.size)
      throw Error('截图无效')
    chunks.push(chunk)
    offset += chunk.length
    if (offset === result.size) break
  }
  // Encode only after joining the binary chunks, regardless of base64 padding.
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(new Blob(chunks, { type: 'image/png' }))
  })
}
export function createPictures({ one, free, documentInfo, toast, status }) {
  const filePicker = one('.picture-file'),
    dialog = one('.picture-viewer')
  const cache = new Map()
  let pending = null,
    shown = null,
    gen = 0,
    insertAt = null
  function reset() {
    gen++
    dialog.close()
    dialog.querySelector('img').removeAttribute('src')
    shown = null
    insertAt = null
    cache.clear()
  }
  function render(row, line, start) {
    const id = link.exec(line)?.[1]
    if (!id) return false
    const doc = documentInfo()
    if (!doc) return false
    const raw = document.createElement('span')
    raw.textContent = line
    raw.hidden = true
    row.classList.add('journal-image')
    row.contentEditable = 'false'
    const token = gen
    async function show() {
      row.replaceChildren(raw)
      row.setAttribute('aria-busy', 'true')
      if (!cache.has(id)) cache.set(id, loadImage(doc.file, id))
      const request = cache.get(id)
      try {
        const url = await request
        if (token !== gen || !row.isConnected) return
        const img = new Image()
        img.alt = '随手记截图'
        img.title = '点击放大截图'
        img.draggable = false
        img.src = url
        // Do not show a broken image icon while local bytes are still loading.
        await img.decode()
        if (token === gen && row.isConnected) row.append(img)
      } catch {
        if (token !== gen) return
        if (cache.get(id) === request) cache.delete(id)
        // Keep the retry label out of the editor's Markdown and caret offsets.
        const retry = document.createElement('button')
        retry.type = 'button'
        retry.className = 'picture-retry'
        retry.setAttribute('aria-label', '截图加载失败，点击重试')
        row.append(retry)
      } finally {
        row.removeAttribute('aria-busy')
      }
    }
    show()
    row.addEventListener('mousedown', (e) => e.preventDefault())
    row.addEventListener('click', (e) => {
      e.stopPropagation()
      if (token !== gen) return
      if (e.target.closest('.picture-retry')) return show()
      const img = row.querySelector('img')
      if (!img?.naturalWidth) return
      shown = { line, start }
      dialog.querySelector('img').src = img.src
      dialog.showModal()
    })
    return true
  }
  function add(files, range, replace) {
    const doc = documentInfo()
    if (!doc || !files.length) return
    const text = free.source
    const previous = pending
    status('正在保存截图…')
    const task = (async () => {
      await previous
      const links = []
      for (const file of files) {
        const bytes = await pngBytes(file)
        const { id } = await rpc('saveImage', { file: doc.file, bytes })
        if (documentInfo() !== doc) throw Error('文档已切换，请重新粘贴。')
        cache.set(id, Promise.resolve(pngURL(bytes)))
        links.push('![截图](.codex-pdf/images/' + id + '.png)')
      }
      const [start, end] = text === free.source ? range : [free.source.length, free.source.length]
      const prefix = start && free.source[start - 1] !== '\n' ? '\n' : ''
      const insert = prefix + links.join('\n') + '\n'
      free.focus({ preventScroll: true })
      replace(free, start, end, insert)
    })().catch((e) => {
      status('截图未插入')
      toast('插入图片失败。' + e.message, 6000)
    })
    pending = task
    task.finally(() => {
      if (pending === task) pending = null
    })
  }
  function connect(offsets, replace) {
    const choose = one('[data-action=picture]')
    choose.addEventListener('mousedown', (e) => e.preventDefault())
    choose.addEventListener('click', () => {
      insertAt = offsets(free)
      filePicker.click()
    })
    filePicker.addEventListener('change', () => {
      add([...filePicker.files], insertAt || offsets(free), replace)
      filePicker.value = ''
    })
    one('[data-action=close-picture]').addEventListener('click', () => dialog.close())
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close()
    })
    one('[data-action=remove-picture]').addEventListener('click', () => {
      dialog.close()
      if (!shown || !free.source.startsWith(shown.line, shown.start)) return
      const { line, start } = shown,
        end = start + line.length
      free.focus({ preventScroll: true })
      replace(free, start, end + (free.source[end] === '\n' ? 1 : 0), '')
      shown = null
    })
    free.addEventListener(
      'paste',
      (e) => {
        if (!e.clipboardData) return
        const files = [...e.clipboardData.items]
          .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
          .map((i) => i.getAsFile())
          .filter(Boolean)
        if (!files.length)
          files.push(...[...e.clipboardData.files].filter((file) => file.type.startsWith('image/')))
        if (!files.length) return
        e.preventDefault()
        e.stopImmediatePropagation()
        add(files, offsets(free), replace)
      },
      true,
    )
  }
  function removeAdjacent(text, at, backwards) {
    const pos = backwards && text[at - 1] === '\n' ? at - 1 : at
    const start = text.slice(0, pos).lastIndexOf('\n') + 1
    const stop = text.indexOf('\n', pos),
      end = stop < 0 ? text.length : stop
    if (!link.test(text.slice(start, end))) return null
    if (backwards ? pos !== end : pos !== start) return null
    return [start, end + (stop < 0 ? 0 : 1)]
  }
  return {
    connect,
    render,
    reset,
    removeAdjacent,
    busy: () => !!pending,
    wait: async () => {
      while (pending) await pending
    },
  }
}
