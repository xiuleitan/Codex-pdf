import { cancelPage, resizeText } from './document.js'
import { sheetFactor } from '../margins.js'

// Paper slots stay in document flow. Only the pages around the viewport own
// a bitmap, a selectable text layer and annotation controls.
export function createPageStream({ area, spread, mount, pin, onRead, onLayout }) {
  const template = document.querySelector('#paper-page')
  const mounted = new Map()
  const pages = [],
    rows = [],
    ratios = new Map()
  let count = 0,
    columns = 1,
    estimate = 1.414,
    tick = 0,
    width = 0,
    margin = 0,
    lastTop = 0
  let anchor = { number: 1, offset: 0 }
  const sizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) resizeText(entry.target)
    onLayout()
  })
  const rowFor = (number) => rows[Math.floor((number - 1) / columns)]
  const topOf = (row) => row.offsetTop - rows[0].offsetTop
  const rowHeight = (row) => Math.max(1, row.offsetHeight)
  function rowAt(y) {
    let i = 0,
      j = rows.length
    while (i + 1 < j) {
      const mid = (i + j) >> 1
      if (topOf(rows[mid]) <= y) i = mid
      else j = mid
    }
    return i
  }
  function remove(number, leaf) {
    mounted.delete(number)
    sizeObserver.unobserve(leaf)
    cancelPage(leaf)
    leaf.remove()
  }
  function clear() {
    cancelAnimationFrame(tick)
    tick = 0
    for (const [number, leaf] of mounted) remove(number, leaf)
    rows.length = pages.length = 0
    spread.replaceChildren()
  }
  function close() {
    clear()
    count = 0
    ratios.clear()
    anchor = { number: 1, offset: 0 }
  }
  function open(length, firstRatio) {
    close()
    count = length
    estimate = firstRatio
  }
  function build() {
    clear()
    const fragment = document.createDocumentFragment()
    let row
    for (let number = 1; number <= count; number++) {
      if ((number - 1) % columns === 0) {
        row = document.createElement('div')
        row.className = 'paper-row'
        rows.push(row)
        fragment.append(row)
      }
      const slot = document.createElement('div')
      slot.className = 'page-slot'
      slot.dataset.number = String(number)
      slot.style.aspectRatio = sheetFactor(margin) + ' / ' + (ratios.get(number) || estimate)
      row.append(slot)
      pages[number] = slot
    }
    spread.replaceChildren(fragment)
  }
  function visit(number) {
    if (mounted.has(number)) return
    const slot = pages[number]
    if (!slot) return
    const leaf = template.content.firstElementChild.cloneNode(true)
    slot.append(leaf)
    mounted.set(number, leaf)
    sizeObserver.observe(leaf)
    mount(leaf, number)
  }
  function update() {
    if (!rows.length || !area.clientHeight) return
    const h = area.clientHeight
    const first = rowAt(area.scrollTop - h * 0.62)
    const last = rowAt(area.scrollTop + h * 1.62)
    const low = first * columns + 1,
      high = Math.min(count, (last + 1) * columns)
    for (const [number, leaf] of mounted) {
      if ((number < low || number > high) && !pin(number, leaf)) remove(number, leaf)
    }
    visit(anchor.number)
    for (let n = low; n <= high; n++) visit(n)
    onLayout()
  }
  function place(number, offset = 0) {
    if (!pages[number]) return
    const row = rowFor(number)
    area.scrollTop = topOf(row) + offset * rowHeight(row)
    lastTop = area.scrollTop
    anchor = { number, offset: (lastTop - topOf(row)) / rowHeight(row) }
    update()
  }
  function layout(mode, zoom, number, offset, reset = false, padding = 0) {
    if (!count) return
    const next = mode === 'double' ? 2 : 1
    const swap = !rows.length || columns !== next
    const widthBefore = width
    const changed = margin !== padding
    if (changed) {
      margin = padding
      const fraction = 1 / sheetFactor(margin)
      spread.style.setProperty('--body-width', fraction * 100 + '%')
      spread.style.setProperty('--body-inset', (1 - fraction) * 50 + '%')
      spread.style.setProperty('--gutter', margin + '%')
      if (!swap)
        for (let n = 1; n <= count; n++) {
          pages[n].style.aspectRatio = sheetFactor(margin) + ' / ' + (ratios.get(n) || estimate)
        }
    }
    if (swap) {
      columns = next
      build()
    }
    spread.style.width = zoom + '%'
    width = spread.clientWidth
    if (reset) area.scrollLeft = 0
    if (swap || reset || changed || width !== widthBefore) place(number, offset)
    else update()
  }
  function measured(leaf, ratio) {
    const n = Number(leaf.dataset.page)
    if (!n || mounted.get(n) !== leaf || Math.abs((ratios.get(n) || estimate) - ratio) < 0.0001) return
    read()
    ratios.set(n, ratio)
    pages[n].style.aspectRatio = sheetFactor(margin) + ' / ' + ratio
    // A newly measured page above the viewport must not move the paragraph
    // under the reader's eyes, even with mixed landscape/portrait documents.
    place(anchor.number, anchor.offset)
  }
  function read() {
    if (!rows.length || Math.abs(area.scrollTop - lastTop) < 0.5) return
    const i = rowAt(area.scrollTop + area.clientHeight * 0.34)
    const row = rows[i]
    const number = rowFor(anchor.number) === row ? anchor.number : i * columns + 1
    lastTop = area.scrollTop
    anchor = { number, offset: (lastTop - topOf(row)) / rowHeight(row) }
    onRead(number, anchor.offset)
  }
  function schedule() {
    if (tick) return
    tick = requestAnimationFrame(() => {
      tick = 0
      read()
      update()
    })
  }
  area.addEventListener('scroll', schedule, { passive: true })
  new ResizeObserver(() => {
    if (!rows.length || !spread.clientWidth) return
    if (width !== spread.clientWidth) {
      width = spread.clientWidth
      place(anchor.number, anchor.offset)
    } else schedule()
  }).observe(spread)
  new ResizeObserver(schedule).observe(area)
  return {
    open,
    close,
    layout,
    measured,
    get: (number) => mounted.get(number),
    visible: () => mounted.values(),
    focus(number) {
      if (!pages[number]) return
      const row = rowFor(number)
      anchor = { number, offset: (area.scrollTop - topOf(row)) / rowHeight(row) }
      onRead(number, anchor.offset)
    },
  }
}
