import { anchorX, noteStart, noteWidth, setAnchor } from '../margins.js'
const originalInk = '#255dad'
const palette = [
  ['蓝色', originalInk],
  ['黑色', '#18181b'],
  ['红色', '#d42e3d'],
  ['橙色', '#c45e00'],
  ['绿色', '#117550'],
  ['紫色', '#7844be'],
  ['粉色', '#be3178'],
  ['灰色', '#63666d'],
]
const clamp = (x, min, max) => Math.min(Math.max(min, x), Math.max(min, max))
const round = (x) => Math.round(x * 1000) / 1000

// Positions are percentages of the PDF viewport. The scale multiplies the
// original 2.6% page-width font, so zoom and column changes preserve geometry.
export function createTextNotes({
  root,
  desk,
  area,
  one,
  cmd,
  getNote,
  getLeaf,
  margin,
  renderMD,
  rememberUndo,
  edit,
  remove,
  focus,
  changed,
  setDefault,
}) {
  const toolbar = one('.memo-tools'),
    color = toolbar.querySelector('input')
  const picker = one('#ink-options'),
    custom = picker.querySelector('input'),
    toggle = cmd('text-ink')
  let defaultColor = originalInk,
    selected = null,
    drag = null
  function setInk(value) {
    defaultColor = value || originalInk
    custom.value = defaultColor
    toggle.style.setProperty('--memo-ink', defaultColor)
    picker
      .querySelectorAll('[data-ink]')
      .forEach((b) => b.setAttribute('aria-pressed', b.dataset.ink === defaultColor))
  }
  function hidePicker() {
    picker.hidden = true
    toggle.setAttribute('aria-expanded', 'false')
  }
  function changeDefault(value) {
    setInk(value)
    hidePicker()
    setDefault(value)
  }
  for (const [title, value] of palette) {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.ink = value
    b.setAttribute('aria-label', title)
    b.title = title
    b.style.setProperty('--memo-ink', value)
    b.addEventListener('click', () => changeDefault(value))
    picker.querySelector('.ink-presets').append(b)
  }
  custom.addEventListener('change', () => changeDefault(custom.value))
  toggle.addEventListener('click', (e) => {
    e.stopPropagation()
    if (!picker.hidden) return hidePicker()
    picker.hidden = false
    toggle.setAttribute('aria-expanded', 'true')
    position()
  })
  setInk(originalInk)

  function selectedElement() {
    const n = getNote(selected)
    if (!n) return null
    return Array.from(getLeaf(n.page)?.querySelectorAll('.memo-object') || []).find(
      (o) => o.dataset.id === selected,
    )
  }
  function clear() {
    selectedElement()?.classList.remove('selected')
    selected = null
    toolbar.hidden = true
    hidePicker()
  }
  function position() {
    const bounds = desk.getBoundingClientRect()
    if (!picker.hidden) {
      const t = toggle.getBoundingClientRect()
      picker.style.left =
        clamp(
          t.left - bounds.left - picker.offsetWidth / 2 + 12,
          5,
          bounds.width - picker.offsetWidth - 5,
        ) + 'px'
      picker.style.top = t.bottom - bounds.top + 8 + 'px'
    }
    if (!selected) return
    const obj = selectedElement()
    if (!obj) {
      clear()
      return
    }
    const note = getNote(selected),
      r = obj.getBoundingClientRect(),
      view = area.getBoundingClientRect()
    const hidden =
      r.bottom < view.top || r.top > view.bottom || r.left > view.right || r.right < view.left
    toolbar.hidden = hidden || !!drag
    if (toolbar.hidden) return
    const pct = Math.round((note.scale ?? 1) * 100)
    toolbar.querySelector('.memo-percent').textContent = pct + '%'
    toolbar.querySelector('[data-note=smaller]').disabled = pct <= 40
    toolbar.querySelector('[data-note=larger]').disabled = pct >= 400
    color.value = note.color || originalInk
    const w = toolbar.offsetWidth,
      h = toolbar.offsetHeight
    const x = clamp(r.left + (r.width - w) / 2, view.left + 5, view.right - w - 5)
    const y = r.top - h - 10 >= view.top ? r.top - h - 10 : r.bottom + 12
    toolbar.style.left = clamp(x - bounds.left, 4, bounds.width - w - 4) + 'px'
    toolbar.style.top = clamp(y, view.top + 3, view.bottom - h - 3) - bounds.top + 'px'
  }
  function select(id) {
    if (id !== selected) clear()
    selected = id
    const obj = selectedElement()
    if (obj) obj.classList.add('selected')
    position()
  }
  function apply(obj, n) {
    const leaf = getLeaf(n.page)
    const padding = margin()
    obj.dataset.side = n.side || 'page'
    obj.style.maxWidth = noteWidth(n, padding) + '%'
    const b = obj.querySelector('.scribble')
    b.style.color = n.color || originalInk
    b.style.fontSize = 2.6 * (n.scale ?? 1) + 'cqw'
    const width = n.side ? (100 * obj.offsetWidth) / Math.max(leaf.clientWidth, 1) : 0
    obj.style.left = noteStart(n, padding, width) + '%'
    obj.style.top =
      Math.max(0, Math.min(n.top, 99.75 - (100 * obj.offsetHeight) / Math.max(leaf.clientHeight, 1))) +
      '%'
  }
  function constrain(obj, n) {
    const leaf = getLeaf(n.page)
    const xMax = 100 - (obj.offsetWidth / leaf.clientWidth) * 100
    const yMax = 100 - (obj.offsetHeight / leaf.clientHeight) * 100
    n.left = n.side ? round(clamp(n.left, 0, 100)) : round(clamp(n.left, 0.25, xMax - 0.25))
    n.top = round(clamp(n.top, 0.25, yMax - 0.25))
    apply(obj, n)
  }
  function modify(fn) {
    const n = getNote(selected),
      obj = selectedElement()
    if (!n || !obj) return
    rememberUndo()
    fn(n)
    apply(obj, n)
    constrain(obj, n)
    position()
    changed()
  }
  function updateScale(n, value) {
    n.scale = round(clamp(value, 0.4, 4))
    n.color ??= originalInk
  }
  toolbar.addEventListener('click', (e) => {
    e.stopPropagation()
    const action = e.target.closest('button')?.dataset.note
    const n = getNote(selected)
    if (!n || !action) return
    if (action === 'edit') {
      clear()
      edit(n)
      return
    }
    if (action === 'remove') {
      clear()
      remove(n.id)
      return
    }
    modify((n) =>
      updateScale(n, action === 'reset' ? 1 : (n.scale ?? 1) + (action === 'larger' ? 0.1 : -0.1)),
    )
  })
  color.addEventListener('change', () =>
    modify((n) => {
      n.color = color.value
      n.scale ??= 1
    }),
  )

  function draw(target, n) {
    const obj = document.createElement('div')
    obj.className = 'memo-object'
    obj.dataset.id = n.id
    obj.classList.toggle('selected', selected === n.id)
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'scribble'
    b.dataset.id = n.id
    b.setAttribute('aria-label', '页边文字 ' + n.text)
    b.title = '拖动移动，双击编辑，拖动右下角调整文字大小'
    renderMD(b, n.text || '…')
    b.querySelectorAll('.syntax').forEach((el) => el.remove())
    const handle = document.createElement('button')
    handle.type = 'button'
    handle.className = 'memo-resize'
    handle.setAttribute('aria-label', '拖动缩放文字')
    handle.title = '拖动调整字号'
    obj.append(b, handle)
    target.append(obj)
    apply(obj, n)
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      select(n.id)
    })
    b.addEventListener('dblclick', (e) => {
      e.stopPropagation()
      clear()
      edit(n)
    })
    obj.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || drag) return
      e.preventDefault()
      e.stopPropagation()
      focus(n.page)
      select(n.id)
      const leaf = getLeaf(n.page),
        rect = leaf.getBoundingClientRect(),
        r = obj.getBoundingClientRect()
      drag = {
        pointer: e.pointerId,
        box: obj,
        n,
        scale: handle.contains(e.target),
        x: e.clientX,
        y: e.clientY,
        original: { ...n },
        startLeft: (100 * (r.left - rect.left)) / rect.width,
        startTop: (100 * (r.top - rect.top)) / rect.height,
        pageLeft: rect.left,
        w: rect.width,
        h: rect.height,
        bw: r.width,
        bh: r.height,
        changed: false,
      }
      obj.setPointerCapture(e.pointerId)
    })
    obj.addEventListener('pointermove', (e) => {
      if (drag?.box !== obj || drag.pointer !== e.pointerId) return
      const dx = e.clientX - drag.x,
        dy = e.clientY - drag.y
      if (!drag.changed) {
        if (Math.hypot(dx, dy) < 3) return
        rememberUndo()
        drag.changed = true
        toolbar.hidden = true
        obj.classList.add('moving')
      }
      if (drag.scale) {
        const factor = 1 + (dx * drag.bw + dy * drag.bh) / Math.max(1, drag.bw ** 2 + drag.bh ** 2)
        updateScale(n, (drag.original.scale ?? 1) * factor)
        apply(obj, n)
        constrain(obj, n)
      } else {
        const pointer = ((e.clientX - drag.pageLeft) * 100) / drag.w
        setAnchor(n, margin(), drag.startLeft + (dx * 100) / drag.w, pointer)
        n.top = round(clamp(drag.startTop + (dy * 100) / drag.h, 0.25, 99.75))
        apply(obj, n)
        constrain(obj, n)
      }
    })
    const finish = (e) => {
      if (drag?.box !== obj || drag.pointer !== e.pointerId) return
      const g = drag
      drag = null
      obj.classList.remove('moving')
      if (e.type === 'pointercancel') {
        delete n.scale
        delete n.color
        delete n.side
        Object.assign(n, g.original)
        apply(obj, n)
      } else if (g.changed) changed()
      position()
    }
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
      obj.addEventListener(event, finish)
    obj.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        clear()
        edit(n)
        return
      }
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
      e.stopPropagation()
      e.preventDefault()
      select(n.id)
      const inc = e.shiftKey ? 1 : 0.2
      modify((note) => {
        if (e.target === handle)
          updateScale(note, (note.scale ?? 1) + (['ArrowRight', 'ArrowUp'].includes(e.key) ? 0.1 : -0.1))
        else {
          const step = e.key === 'ArrowLeft' ? -inc : e.key === 'ArrowRight' ? inc : 0
          if (step) setAnchor(note, margin(), anchorX(note, margin()) + step)
          note.top += e.key === 'ArrowUp' ? -inc : e.key === 'ArrowDown' ? inc : 0
        }
      })
    })
  }
  root.addEventListener(
    'pointerdown',
    (e) => {
      if (!picker.contains(e.target) && !toggle.contains(e.target)) hidePicker()
      if (!toolbar.contains(e.target) && !e.target.closest('.memo-object') && selected) clear()
    },
    true,
  )
  root.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && (selected || !picker.hidden)) {
        e.stopPropagation()
        clear()
      }
    },
    true,
  )
  area.addEventListener('scroll', position, { passive: true })
  return {
    setInk,
    defaultInk: () => defaultColor,
    draw,
    clear,
    select,
    position,
    dragging: () => !!drag,
    pinned: (page) => drag?.n.page === page,
  }
}
