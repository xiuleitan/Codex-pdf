import { createEditor } from './editor.js'
import { createPictures } from './pictures.js'
import { createPageStream } from './stream.js'
import { createTextNotes } from './text-notes.js'
import {
  DEFAULT_MARGIN,
  MARGINS,
  anchorX,
  noteOrder,
  noteStart,
  noteWidth,
  setAnchor,
} from '../margins.js'

import { connect, rpc, decode, getBytes, sendToComposer, chooseLocation, pickLocalPDF } from './host.js'
import { createChooser } from './chooser.js'
import {
  loadDocument,
  showPage,
  resizeText,
  getOutline,
  readSelection,
  selectionPageImage,
  regionImage,
  annotatedPDF,
} from './document.js'
import { hydrate as icons } from './icons.js'

const root = document.getElementById('paper-studio')
const one = (q) => root.querySelector(q),
  all = (q) => Array.from(root.querySelectorAll(q))
const cmd = (n) => one('[data-action="' + n + '"]'),
  desk = one('.desk'),
  area = one('.paper-area')
const spread = one('.spread'),
  pop = one('.palette'),
  sel = one('.page-menu select')
const free = one('.free')
const workflowPicker = one('.workflow-picker select')
let paperName = ''
const newline = String.fromCharCode(10)
let count = 0
const colors = ['#ffd627', '#ff696d', '#6bc342', '#4bbaf2', '#ad91ec', '#e27be9', '#ffa039', '#aaaaaa']
const names = ['黄色', '红色', '绿色', '蓝色', '紫色', '粉色', '橙色', '灰色']
const conf = { tree: 181, noteRatio: 0.3 }
const fly = (key) => root.clientWidth <= { tree: 740, notes: 545 }[key]
const panels = ['notes', 'tree']
const model = {
  workflow: 'reading',
  page: 1,
  margin: DEFAULT_MARGIN,
  pageOffset: 0,
  mode: 'single',
  zoom: 100,
  opened: false,
  tool: 'select',
  sub: false,
  tree: false,
  notes: !fly('notes'),
  folder: true,
  outline: true,
  color: 0,
  kind: 'highlight',
  marks: [],
  memos: [],
  journal: '',
}
const m = model,
  history = [],
  clamp = (v, l, h) => Math.max(l, Math.min(v, h))
const element = (tag, className, text) => {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text != null) el.textContent = text
  return el
}
const getLeaf = (n) => stream.get(n)
const activePages = () => {
  const n = m.page
  if (m.mode === 'single') return [n]
  const first = n - ((n - 1) % 2)
  return first < count ? [first, first + 1] : [first]
}
let choice = null,
  activeNote = null,
  drag = null,
  crop = null,
  gesture = null
let beforeFocus = null,
  selectionTimer = 0,
  serial = 0
const uid = () => Date.now().toString(36) + '-' + ++serial
const clone = (x) => JSON.parse(JSON.stringify(x))
const getNote = (id) => m.memos.find((x) => x.id === id)
const noteBox = (id) => all('.bound-text').find((el) => el.dataset.id === id)
let current = null,
  loading = false,
  baseName = '',
  saveTimer,
  toastTimer,
  searchGeneration = 0
const notice = one('.notice'),
  issue = one('.problem'),
  sync = one('.sync')
function toast(text, delay = 3600) {
  clearTimeout(toastTimer)
  notice.textContent = text
  notice.hidden = false
  toastTimer = setTimeout(() => (notice.hidden = true), delay)
}
function report(e) {
  issue.hidden = false
  issue.querySelector('span').textContent = e.message || String(e)
  cmd('reload').hidden = cmd('backup').hidden = !current
}
function stateSnapshot() {
  return clone({
    workflow: m.workflow,
    page: m.page,
    margin: m.margin,
    pageOffset: m.pageOffset,
    ...(current?.inkChange ? { inkPreference: current.inkChange } : {}),
    journal: m.journal,
    memos: m.memos.filter((n) => n.text.trim()),
    marks: m.marks,
    noteRatio: conf.noteRatio,
    treeWidth: conf.tree,
  })
}
function remember() {
  if (!current || !m.opened) return
  current.dirty = true
  sync.textContent = '正在保存…'
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => flush().catch(report), 300)
}
async function flush() {
  if (pictures.busy()) await pictures.wait()
  clearTimeout(saveTimer)
  const doc = current
  if (!doc) return
  if (doc.inFlight) return doc.inFlight
  doc.inFlight = (async () => {
    while (doc.dirty && doc === current) {
      doc.dirty = false
      try {
        const inkChange = doc.inkChange
        const saved = await rpc('save', {
          file: doc.file,
          key: doc.key,
          revision: doc.revision,
          state: stateSnapshot(),
        })
        doc.revision = saved.revision
        if (doc.inkChange === inkChange) doc.inkChange = null
        sync.textContent = '已保存到本机'
        issue.hidden = true
      } catch (e) {
        doc.dirty = true
        sync.textContent = '保存失败'
        throw e
      }
    }
  })()
  try {
    await doc.inFlight
  } finally {
    doc.inFlight = null
  }
}
function download(bytes, type, name) {
  const a = element('a'),
    url = URL.createObjectURL(new Blob([bytes], { type }))
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
function backup() {
  download(JSON.stringify(stateSnapshot(), null, 2), 'application/json', paperName + '.draft.json')
}
async function exportCopy() {
  const doc = current
  if (!doc) return
  cmd('export').disabled = true
  try {
    commitNote()
    await flush()
    const result = await annotatedPDF(doc.pdf, stateSnapshot(), colors)
    download(
      result,
      'application/pdf',
      doc.file
        .split('/')
        .at(-1)
        .replace(/\.pdf$/i, '-批注.pdf'),
    )
  } catch (e) {
    toast('无法导出副本。' + e.message, 6500)
  } finally {
    cmd('export').disabled = false
  }
}
async function reload() {
  if (!current) return
  if (
    current.dirty &&
    !window.confirm('重新载入会丢弃当前窗口未保存的修改。已下载草稿备份并确认重新载入？')
  )
    return
  await openDocument(current.file, m.page, true)
}
// Do not replace the editor while someone is typing. A revision conflict
// will be caught by save even if the file changes between two polls.
async function checkChanges() {
  const doc = current
  const busy = () =>
    loading ||
    !doc ||
    doc !== current ||
    doc.dirty ||
    doc.inFlight ||
    pictures.busy() ||
    activeNote ||
    textNotes.dragging() ||
    document.activeElement?.closest('.live-md') ||
    document.hidden
  if (busy()) return
  const version = doc.revision
  try {
    const data = await rpc('load', { file: doc.file })
    if (busy() || doc.revision !== version) return
    if (data.state.workflow !== m.workflow || (data.key !== doc.key && m.workflow === 'writing')) {
      await refreshPdf()
      return
    }
    if (data.key !== doc.key) {
      report(Error('PDF 已变化，请重新载入。'))
      return
    }
    if (data.revision === version) return
    const { journal, memos, marks } = data.state
    Object.assign(m, { journal, memos, marks })
    doc.revision = data.revision
    history.length = 0
    hidePalette()
    renderNotes()
    showNotes()
    paint()
    toolState()
    sync.textContent = '外部笔记已更新'
  } catch (e) {
    if (!busy()) report(e)
  }
}
function rememberUndo() {
  history.push(clone({ marks: m.marks, memos: m.memos }))
  if (history.length > 50) history.shift()
  cmd('undo').disabled = false
}
function button(label, action, className) {
  const b = element('button', className, label)
  b.type = 'button'
  b.dataset.action = action
  return b
}
function iconButton(icon, label, action) {
  const b = button('', action, 'icon'),
    i = element('i')
  i.dataset.lucide = icon
  i.setAttribute('aria-hidden', 'true')
  b.append(i)
  b.setAttribute('aria-label', label)
  b.dataset.tooltip = label
  return b
}
function fitText(t) {
  if (!t || t.tagName !== 'TEXTAREA' || t.hidden || !t.clientWidth) return
  t.style.height = '0px'
  t.style.height = Math.ceil(t.scrollHeight + 2) + 'px'
}
const pictures = createPictures({
  one,
  free,
  documentInfo: () => current,
  toast,
  status: (value) => {
    sync.textContent = value
  },
})
const {
  format,
  bindMD,
  renderMD,
  reset: resetEditor,
} = createEditor({ root, one, element, free, pictures })
function noteList() {
  const box = one('.linked-list')
  box.replaceChildren()
  if (m.workflow === 'writing') return
  one('.no-memos').hidden = m.memos.length > 0
  one('.note-count').textContent = '按页码排列'
  for (const n of [...m.memos].sort(noteOrder)) {
    const entry = element('div', 'note-entry'),
      head = element('div', 'note-head'),
      body = element('div', 'note-body')
    entry.dataset.page = n.page
    entry.classList.toggle('current', activePages().includes(n.page))
    const sideLabel = n.side === 'left' ? ' · 左侧' : n.side === 'right' ? ' · 右侧' : ''
    const go = button('第 ' + n.page + ' 页' + sideLabel, 'locate', 'note-anchor')
    go.dataset.id = n.id
    go.dataset.tooltip = '回到 PDF 原位置'
    const link = element('i')
    link.dataset.lucide = 'arrow-up-right'
    link.setAttribute('aria-hidden', 'true')
    go.append(link)
    const remove = iconButton('trash-2', '删除这条页边笔记', 'remove')
    remove.dataset.id = n.id
    head.append(go, remove)
    const t = element('div', 'bound-text live-md')
    t.dataset.id = n.id
    t.setAttribute('aria-label', '第 ' + n.page + ' 页的页边笔记')
    t.dataset.placeholder = '在此编辑页边文字…'
    bindMD(t, n.text, (value) => {
      if (t.dataset.first === 'y') {
        rememberUndo()
        t.dataset.first = 'n'
      }
      n.text = value
      showNotes()
      remember()
    })
    body.append(t)
    entry.append(head, body)
    box.append(entry)
  }
  icons()
}
function renderNotes() {
  if (free.source !== m.journal)
    bindMD(free, m.journal, (text) => {
      m.journal = text
      remember()
    })
  noteList()
}
function showNotes(targets = stream.visible()) {
  for (const leaf of targets) {
    if (leaf.hidden) continue
    const target = leaf.querySelector('.labels')
    target.querySelectorAll('.memo-object').forEach((el) => el.remove())
    for (const note of m.memos) {
      if (note.page !== Number(leaf.dataset.page) || activeNote?.note.id === note.id) continue
      if (note.side && !m.margin) continue
      textNotes.draw(target, note)
    }
  }
  textNotes.position()
}
function commitNote(cancel = false, select = false) {
  if (!activeNote) return
  const a = activeNote
  activeNote = null
  a.field.remove()
  if (cancel) a.note.text = a.original
  if (!a.note.text.trim() && (a.fresh || !cancel)) {
    m.memos = m.memos.filter((x) => x.id !== a.note.id)
  }
  noteList()
  showNotes()
  if (select && !cancel && getNote(a.note.id)) textNotes.select(a.note.id)
  remember()
}
function editNote(page, left, top, id) {
  if (m.workflow === 'writing') return
  hidePalette()
  commitNote()
  textNotes.clear()
  const leaf = getLeaf(page)
  if (!leaf) return
  const fresh = !id
  const n = fresh
    ? {
        id: uid(),
        page,
        left: clamp(left, 1, 86),
        top: clamp(top, 0.5, 95),
        text: '',
        color: textNotes.defaultInk(),
        scale: 1,
      }
    : getNote(id)
  if (!n) return
  if (fresh && (left < 0 || left > 100)) setAnchor(n, m.margin, left)
  const field = element('textarea', 'writing')
  field.style.color = n.color || '#255dad'
  field.style.fontSize = 'max(13px,' + 2.6 * (n.scale ?? 1) + 'cqw)'
  field.value = n.text
  field.rows = 1
  field.placeholder = '输入文字…'
  field.setAttribute('aria-label', '编辑 PDF 页边文字')
  const x = n.side
    ? noteStart(n, m.margin, noteWidth(n, m.margin))
    : Math.min(n.left, Math.max(1, 99 - (140 / leaf.clientWidth) * 100))
  field.style.left = x + '%'
  field.style.top = Math.min(n.top, 88) + '%'
  field.style.width =
    (n.side ? noteWidth(n, m.margin) : Math.min(98 - x, Math.max(50, (155 / leaf.clientWidth) * 100))) +
    '%'
  activeNote = { note: n, field, original: n.text, fresh, changed: false }
  if (fresh) m.memos.push(n)
  if (!fly('notes')) m.notes = true
  stream.focus(n.page)
  m.tool = 'select'
  sidebars()
  toolState()
  renderNotes()
  showNotes()
  leaf.querySelector('.labels').append(field)
  fitText(field)
  field.addEventListener('input', () => {
    if (!activeNote) return
    if (!activeNote.changed) {
      rememberUndo()
      if (fresh) history.at(-1).memos = history.at(-1).memos.filter((x) => x.id !== n.id)
      activeNote.changed = true
    }
    n.text = field.value
    const box = noteBox(n.id)
    if (box) renderMD(box, n.text)
    fitText(field)
    remember()
  })
  field.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
      commitNote(event.key === 'Escape', true)
    }
  })
  field.addEventListener('blur', () => {
    if (activeNote?.field === field) commitNote()
  })
  field.focus({ preventScroll: true })
  field.setSelectionRange(n.text.length, n.text.length)
  const target = noteBox(n.id)?.closest('.note-entry'),
    scroller = one('.note-scroll')
  if (target && target.getBoundingClientRect().bottom > scroller.getBoundingClientRect().bottom)
    scroller.scrollTop +=
      target.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 15
}
const textNotes = createTextNotes({
  root,
  desk,
  area,
  one,
  cmd,
  getNote,
  getLeaf,
  margin: () => m.margin,
  renderMD,
  rememberUndo,
  edit: (note) => editNote(note.page, note.left, note.top, note.id),
  remove: (id) => {
    rememberUndo()
    m.memos = m.memos.filter((note) => note.id !== id)
    showNotes()
    noteList()
    remember()
  },
  focus: (page) => stream.focus(page),
  changed: () => {
    noteList()
    remember()
  },
  setDefault: (color) => {
    if (current) {
      current.inkChange = color
      remember()
    }
  },
})
const stream = createPageStream({
  area,
  spread,
  mount(leaf, number) {
    const pdf = current.pdf
    const rendering = showPage(leaf, pdf, number)
    bindSurface(leaf)
    paint([leaf])
    showNotes([leaf])
    rendering
      .then(() => {
        if (getLeaf(number) !== leaf) return
        stream.measured(leaf, Number(leaf.dataset.ratio))
        if (lastQuery && matches.includes(number)) highlightMatches(leaf, lastQuery)
      })
      .catch((e) => toast('第 ' + number + ' 页无法显示。' + e.message, 6000))
  },
  pin: (n, leaf) =>
    n === activeNote?.note.page ||
    n === crop?.page ||
    n === drag?.page ||
    textNotes.pinned(n) ||
    leaf.contains(window.getSelection()?.anchorNode),
  onRead(number, offset) {
    if (!current || loading) return
    const changed = m.page !== number
    m.page = number
    m.pageOffset = clamp(offset, -10, 2)
    if (changed) indicatePage()
    remember()
  },
  onLayout() {
    positionPalette()
    locateToolbar()
    textNotes.position()
  },
})
function drawBranch(target, entries) {
  target.replaceChildren()
  for (const entry of entries) {
    const b = button('', entry.dir ? 'directory' : 'open', entry.dir ? 'folder' : 'file-row')
    b.dataset.path = entry.path
    b.title = entry.name
    const i = element('i')
    i.dataset.lucide = entry.dir ? 'folder' : 'file-text'
    b.append(i, element('span', '', entry.name))
    target.append(b)
    if (entry.dir) {
      b.setAttribute('aria-expanded', 'false')
      const children = element('div', 'branch')
      children.hidden = true
      target.append(children)
      b.addEventListener('click', async (e) => {
        e.stopPropagation()
        const expanded = b.getAttribute('aria-expanded') === 'true'
        if (!expanded) {
          try {
            drawBranch(children, (await rpc('list', { dir: entry.path })).entries)
            icons()
          } catch (error) {
            toast(error.message)
            return
          }
        }
        b.setAttribute('aria-expanded', !expanded)
        children.hidden = expanded
      })
    } else b.setAttribute('aria-current', m.opened && current?.file === entry.path)
  }
  if (!entries.length) target.append(element('span', 'quiet', '暂无 PDF'))
}
async function refreshTree(entries) {
  const target = one('#ps-docs')
  try {
    entries ??= (await rpc('list', { dir: '' })).entries
    target.replaceChildren()
    const head = element('strong', 'folder-title', baseName)
    const children = element('div', 'branch')
    target.append(head, children)
    drawBranch(children, entries)
    icons()
  } catch (e) {
    toast(e.message)
  }
}
function outline(rows) {
  const holder = one('#ps-links')
  holder.replaceChildren()
  for (const item of rows) {
    const b = button('', 'chapter')
    b.dataset.jump = item.page
    b.style.paddingLeft = Math.min(39, item.depth * 13 + 7) + 'px'
    b.title = item.title
    b.append(element('span', 'chapter-title', item.title), element('span', '', item.page))
    holder.append(b)
  }
  if (!rows.length) holder.append(element('span', 'quiet', '此文档没有书签大纲'))
}
function configureMode(meta) {
  m.workflow = meta.state.workflow || 'reading'
  m.margin = m.workflow === 'writing' ? 0 : (meta.state.margin ?? DEFAULT_MARGIN)
  desk.dataset.workflow = m.workflow
  workflowPicker.value = m.workflow
  one('.workflow-picker span').textContent = m.workflow === 'writing' ? '写作模式' : '阅读模式'
  const select = one('[data-mark=select]')
  select.title = select.dataset.tooltip =
    m.workflow === 'writing' ? '选中文字后问 Codex' : '选中文字后挑选颜色'
  one('.notes .bar strong').dataset.tooltip = meta.notes
  one('.notes .bar strong').title = meta.notes
  one('.notes .bar strong').textContent = meta.notes
}
async function switchWorkflow(target) {
  if (!current || loading || target === m.workflow) {
    workflowPicker.value = m.workflow
    return
  }
  const doc = current
  let reloadNeeded = false
  loading = true
  workflowPicker.disabled = true
  desk.classList.add('switching')
  try {
    commitNote()
    hidePalette()
    textNotes.clear()
    if (crop) endCrop()
    await flush()
    const meta = await rpc('workflow', {
      file: doc.file,
      key: doc.key,
      revision: doc.revision,
      workflow: target,
    })
    doc.revision = meta.revision
    if (meta.key !== doc.key) {
      reloadNeeded = true
    } else {
      history.length = 0
      const { journal, marks, memos } = meta.state
      Object.assign(m, { journal, marks, memos, tool: 'select' })
      configureMode(meta)
      if (!fly('notes')) m.notes = true
      if (free.source !== journal) resetEditor(journal)
      renderNotes()
      display()
      sync.textContent = '已保存到本机'
      if (meta.state.noteRatio !== conf.noteRatio) remember()
      issue.hidden = true
    }
  } catch (e) {
    report(e)
  } finally {
    loading = false
    desk.classList.remove('switching')
    workflowPicker.disabled = false
    workflowPicker.value = m.workflow
  }
  if (reloadNeeded) await refreshPdf()
}
workflowPicker.addEventListener('change', () => switchWorkflow(workflowPicker.value))
async function refreshPdf() {
  if (!current || loading) return
  const { file } = current
  const position = { mode: m.mode, zoom: m.zoom, tree: m.tree, notes: m.notes, pageOffset: m.pageOffset }
  await openDocument(file, m.page, false, position)
}
async function openDocument(file, page, discard = false, position = null) {
  if (loading || !file) return
  loading = true
  desk.classList.add('loading')
  let pdf
  try {
    commitNote()
    if (!discard) await flush()
    else clearTimeout(saveTimer)
    const meta = await rpc('load', { file })
    pdf = await loadDocument(await getBytes(file, meta))
    const [rows, firstPage] = await Promise.all([getOutline(pdf).catch(() => []), pdf.getPage(1)])
    const size = firstPage.getViewport({ scale: 1 })
    const old = current
    if (crop) endCrop()
    hidePalette()
    clearSearch()
    pictures.reset()
    history.length = 0
    textNotes.clear()
    stream.open(pdf.numPages, size.height / size.width)
    textNotes.setInk(meta.defaultInk)
    count = pdf.numPages
    current = { file, pdf, key: meta.key, revision: meta.revision, dirty: false }
    paperName = file.split('/').at(-1)
    Object.assign(m, meta.state, {
      margin: meta.state.margin ?? DEFAULT_MARGIN,
      page: clamp(page || meta.state.page || 1, 1, count),
      pageOffset: page ? 0 : (meta.state.pageOffset ?? 0),
      opened: true,
      tree: false,
      mode: 'single',
      zoom: 100,
      tool: 'select',
      ...position,
    })
    configureMode(meta)
    conf.tree = meta.state.treeWidth || 181
    const legacyWidth = meta.state.noteWidth
    const initialShare =
      legacyWidth > 0 && legacyWidth < root.clientWidth
        ? legacyWidth / root.clientWidth
        : fly('notes')
          ? 0.65
          : 0.3
    setNoteRatio(meta.state.noteRatio ?? initialShare)
    one('.sync').textContent = '笔记自动保存在本机'
    issue.hidden = true
    sel.replaceChildren()
    for (let i = 1; i <= count; i++) sel.add(new Option('第 ' + i + ' 页', i))
    outline(rows)
    // Rebind on document changes so editor undo never crosses PDF boundaries.
    resetEditor(m.journal)
    renderNotes()
    display(true)
    icons()
    if (old) old.pdf.destroy().catch(() => {})
    one('.note-scroll').scrollTop = 0
  } catch (e) {
    if (pdf && current?.pdf !== pdf) pdf.destroy().catch(() => {})
    if (!current) {
      m.tree = false
      sidebars()
      chooser.message('无法打开文档，请选择其他 PDF。')
    }
    report(e)
  } finally {
    loading = false
    desk.classList.remove('loading')
  }
}
async function closeDocument() {
  if (loading || !current) return
  const previousFile = current.file
  commitNote()
  try {
    await flush()
  } catch (e) {
    report(e)
    return
  }
  if (crop) endCrop()
  hidePalette()
  clearSearch()
  textNotes.clear()
  stream.close()
  current.pdf.destroy().catch(() => {})
  pictures.reset()
  current = null
  count = 0
  m.opened = false
  m.tree = false
  sidebars()
  await chooser.back(previousFile)
}

const findBox = one('.find-box'),
  query = one('.find-box input')
let matches = [],
  cursor = -1,
  lastQuery = '',
  findTimer
function clearSearch() {
  searchGeneration++
  clearTimeout(findTimer)
  matches = []
  cursor = -1
  lastQuery = ''
  findBox.hidden = true
  query.value = ''
  one('.matches').textContent = ''
  all('.match-text').forEach((e) => e.classList.remove('match-text'))
}
async function searchCommand(action) {
  if (!current) return
  if (action === 'find-close') return clearSearch()
  if (action === 'find') {
    findBox.hidden = false
    query.focus()
    query.select()
    return
  }
  const q = query.value.trim().toLocaleLowerCase()
  if (!q) {
    lastQuery = ''
    one('.matches').textContent = ''
    return
  }
  const doc = current,
    generation = ++searchGeneration
  if (lastQuery !== q) {
    const results = []
    one('.matches').textContent = '查找中…'
    for (let n = 1; n <= count; n++) {
      if (generation !== searchGeneration) return
      const page = await doc.pdf.getPage(n)
      const content = await page.getTextContent()
      const text = content.items
        .map((o) => o.str || '')
        .join('')
        .toLocaleLowerCase()
      if (text.includes(q)) results.push(n)
    }
    if (generation !== searchGeneration) return
    matches = results
    lastQuery = q
    cursor = -1
  }
  if (!matches.length) {
    one('.matches').textContent = '无结果'
    return
  }
  cursor = (cursor + (action === 'find-prev' ? -1 : 1) + matches.length) % matches.length
  const n = matches[cursor]
  one('.matches').textContent = cursor + 1 + ' / ' + matches.length + ' 页'
  jump(n)
  const leaf = getLeaf(n)
  await showPage(leaf, doc.pdf, n)
  if (generation !== searchGeneration) return
  const first = highlightMatches(leaf, q)
  if (first)
    area.scrollTop +=
      first.getBoundingClientRect().top - area.getBoundingClientRect().top - area.clientHeight * 0.35
}
function highlightMatches(leaf, q) {
  let full = '',
    first = null
  const runs = [...leaf.querySelectorAll('.words span:not(.markedContent)')]
  for (const s of runs) full += s.textContent.toLocaleLowerCase()
  let offset = 0,
    hit = full.indexOf(q)
  for (const s of runs) {
    const end = offset + s.textContent.length
    while (hit !== -1 && hit + q.length <= offset) hit = full.indexOf(q, hit + q.length)
    const show = hit >= 0 && hit < end
    s.classList.toggle('match-text', show)
    if (show) first ??= s
    offset = end
  }
  return first
}
query.addEventListener('input', () => {
  searchGeneration++
  clearTimeout(findTimer)
  findTimer = setTimeout(() => searchCommand('find-next').catch((e) => toast(e.message)), 300)
})
query.addEventListener('keydown', (e) => {
  if (e.isComposing) return
  if (e.key === 'Escape') clearSearch()
  if (e.key === 'Enter') {
    clearTimeout(findTimer)
    searchCommand(e.shiftKey ? 'find-prev' : 'find-next').catch((e) => toast(e.message))
  }
})
function markRect(target, box, kind, color) {
  const e = element('div', 'stroke ' + kind)
  const [x, y, w, h] = box
  Object.assign(e.style, { left: x + '%', top: y + '%', width: w + '%', height: h + '%' })
  if (color != null) e.style.setProperty('--paint', colors[color])
  target.append(e)
  return e
}
function paint(targets = stream.visible()) {
  for (const leaf of targets) {
    const layer = leaf.querySelector('.layer')
    layer.replaceChildren()
    if (leaf.hidden) continue
    const page = Number(leaf.dataset.page)
    for (const mark of m.marks.filter((x) => x.page === page))
      for (const box of mark.boxes) markRect(layer, box, mark.kind, mark.color)
    if (choice && choice.page === page && !choice.id && !window.getSelection()?.toString())
      for (const box of choice.boxes) markRect(layer, box, 'new-range')
  }
}
function positionPalette() {
  if (!choice || pop.hidden) return
  const leaf = getLeaf(choice.page)
  if (!leaf) return hidePalette()
  const r = leaf.getBoundingClientRect(),
    frame = desk.getBoundingClientRect(),
    clip = area.getBoundingClientRect()
  const [x, y, w, h] = choice.boxes.at(-1),
    cx = r.left + ((x + w / 2) * r.width) / 100
  const bottom = r.top + ((y + h) * r.height) / 100,
    top = r.top + (choice.boxes[0][1] * r.height) / 100
  if (bottom < clip.top || top > clip.bottom) return hidePalette()
  const width = pop.offsetWidth,
    height = pop.offsetHeight
  const lower = Math.max(clip.left, frame.left) + 4,
    upper = Math.min(clip.right, frame.right) - width - 4
  const left = clamp(cx - width / 2, Math.min(lower, upper), Math.max(lower, upper))
  const above = bottom + height + 13 > clip.bottom && top - height - 13 >= clip.top
  pop.classList.toggle('above', above)
  pop.style.left = clamp(left - frame.left - 1, 5, frame.width - width - 7) + 'px'
  pop.style.top =
    clamp((above ? top - height - 10 : bottom + 10) - frame.top - 1, 6, frame.height - height - 7) + 'px'
  pop.style.setProperty('--arrow-x', clamp(cx - left, 14, width - 14) + 'px')
}
function showPalette(value) {
  choice = value
  pop.hidden = false
  stream.focus(value.page)
  if (value.id) {
    m.kind = value.kind
    m.color = value.color
  }
  all('[data-style]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.style === m.kind))
  all('[data-color]').forEach((b) => b.setAttribute('aria-pressed', Number(b.dataset.color) === m.color))
  cmd('erase').hidden = !value.id
  positionPalette()
}
function hidePalette() {
  clearTimeout(selectionTimer)
  choice = null
  pop.hidden = true
  const current = window.getSelection()
  if (current?.anchorNode && area.contains(current.anchorNode)) current.removeAllRanges()
}
function applyMark(keepOpen = false) {
  if (!choice || m.workflow === 'writing') return
  rememberUndo()
  const item = { ...choice, id: choice.id || uid(), kind: m.kind, color: m.color }
  m.marks = m.marks.filter((x) => x.id !== item.id)
  m.marks.push(item)
  hidePalette()
  paint()
  remember()
  if (keepOpen) showPalette(item)
}
colors.forEach((color, i) => {
  const b = button('', 'color', 'swatch')
  b.dataset.color = i
  b.style.setProperty('--color', color)
  b.setAttribute('aria-label', names[i])
  b.dataset.tooltip = names[i]
  one('.colors').append(b)
})
pop.addEventListener('pointerdown', (e) => e.preventDefault())
function captureSelection() {
  if (!m.opened || m.tool !== 'select' || activeNote) return false
  const selected = window.getSelection()
  if (!selected || selected.rangeCount === 0 || selected.isCollapsed) return false
  const range = selected.getRangeAt(0)
  const leaf = [...stream.visible()].find((l) =>
    l.querySelector('.words').contains(range.startContainer),
  )
  if (!leaf) return false
  const result = readSelection(leaf, range)
  if (!result) return false
  showPalette(result)
  return true
}
let choosing = false
document.addEventListener(
  'pointerup',
  () => {
    choosing = false
  },
  true,
)
document.addEventListener(
  'pointercancel',
  () => {
    choosing = false
  },
  true,
)
document.addEventListener('selectionchange', () => {
  const s = window.getSelection()
  if (s?.anchorNode && area.contains(s.anchorNode) && !s.isCollapsed) {
    clearTimeout(selectionTimer)
    selectionTimer = setTimeout(() => {
      if (!choosing) captureSelection()
    }, 160)
  }
})
desk.addEventListener(
  'pointerdown',
  (e) => {
    if (!pop.contains(e.target) && choice) hidePalette()
    choosing = !!e.target.closest('.words') && m.tool === 'select'
  },
  true,
)
area.addEventListener('scroll', positionPalette, { passive: true })
function point(e, el) {
  const rect = el.getBoundingClientRect()
  return [
    clamp(((e.clientX - rect.left) / rect.width) * 100, -m.margin, 100 + m.margin),
    clamp(((e.clientY - rect.top) / rect.height) * 100, 0, 100),
  ]
}
const captureBar = one('.capture-tools'),
  frame = element('div', 'capture')
const penCanvas = element('canvas', 'ink-layer')
const inks = ['#e53535', '#096eda', '#198754', '#e18409'],
  inkNames = ['红色', '蓝色', '绿色', '橙色']
let lastInk = 0
frame.setAttribute('role', 'group')
frame.setAttribute('aria-label', '框选范围')
penCanvas.setAttribute('aria-label', '当前框选区域的手绘标注')
frame.append(penCanvas)
for (const [edge, x, y, title] of [
  ['nw', 0, 0, '左上角'],
  ['n', 50, 0, '上边'],
  ['ne', 100, 0, '右上角'],
  ['e', 100, 50, '右边'],
  ['se', 100, 100, '右下角'],
  ['s', 50, 100, '下边'],
  ['sw', 0, 100, '左下角'],
  ['w', 0, 50, '左边'],
]) {
  const dot = button('', 'resize', 'resize-dot')
  dot.dataset.edge = edge
  dot.setAttribute('aria-label', '调整选框' + title)
  dot.style.left = x + '%'
  dot.style.top = y + '%'
  frame.append(dot)
}
function traceInk(pen, data) {
  const [left, top, width, height] = data.box
  const W = pen.canvas.width,
    H = pen.canvas.height
  pen.save()
  pen.lineCap = 'round'
  pen.lineJoin = 'round'
  pen.lineWidth = Math.max(1.5, (W / width) * 0.41)
  for (const mark of data.strokes || []) {
    if (!mark.points.length) continue
    pen.beginPath()
    pen.strokeStyle = inks[mark.ink]
    mark.points.forEach(([x, y], index) => {
      const u = ((x - left) * W) / width,
        v = ((y - top) * H) / height
      if (index) pen.lineTo(u, v)
      else {
        pen.moveTo(u, v)
        if (mark.points.length === 1) pen.lineTo(u + 0.1, v)
      }
    })
    pen.stroke()
  }
  pen.restore()
}
function rasterInk(canvas, data) {
  canvas.width = Math.max(1, Math.round(12 * data.box[2]))
  canvas.height = Math.max(1, Math.round(18.2 * data.box[3]))
  traceInk(canvas.getContext('2d'), data)
}
function locateToolbar() {
  if (!crop || !frame.isConnected) {
    captureBar.hidden = true
    return
  }
  const box = frame.getBoundingClientRect(),
    clip = area.getBoundingClientRect(),
    r = desk.getBoundingClientRect()
  const obscured =
    box.top > clip.bottom || box.bottom < clip.top || box.right < clip.left || box.left > clip.right
  captureBar.hidden = obscured
  if (obscured) return
  const w = captureBar.offsetWidth,
    h = captureBar.offsetHeight
  let x = box.left + (box.width - w) / 2,
    y = box.bottom + 13
  if (clip.width >= w + 8) x = clamp(x, clip.left + 4, clip.right - w - 4)
  x = clamp(x, r.left + 4, r.right - w - 5)
  if (y + h > clip.bottom - 3 && box.top - h - 13 >= clip.top) y = box.top - h - 13
  y = clamp(y, clip.top + 3, clip.bottom - h - 3)
  captureBar.style.top = y - r.top - 1 + 'px'
  captureBar.style.left = x - r.left - 1 + 'px'
}
function ensureToolbar() {
  if (!crop || !frame.isConnected) return
  const box = frame.getBoundingClientRect(),
    clip = area.getBoundingClientRect()
  const right = box.bottom + captureBar.offsetHeight + 19
  if (right > clip.bottom && box.height + 80 < clip.height) area.scrollTop += right - clip.bottom
  locateToolbar()
}
function syncCrop() {
  if (!crop) return
  const parent = getLeaf(crop.page)
  if (!parent || !m.opened) {
    endCrop()
    return
  }
  if (frame.parentElement !== parent) parent.append(frame)
  const [l, t, w, h] = crop.box
  Object.assign(frame.style, { left: l + '%', top: t + '%', width: w + '%', height: h + '%' })
  frame.dataset.pen = crop.pen
  cmd('ink').style.setProperty('--ink-color', inks[crop.ink])
  cmd('ink').setAttribute('aria-label', '当前为' + inkNames[crop.ink] + '，点击换色')
  cmd('ink').dataset.tooltip = inkNames[crop.ink] + '，点击换色'
  all('[data-pen]')
    .filter((b) => b !== frame)
    .forEach((b) => b.setAttribute('aria-pressed', b.dataset.pen === crop.pen))
  cmd('step-back').disabled = !crop.strokes.length
  rasterInk(penCanvas, crop)
  locateToolbar()
}
function beginCrop(info) {
  hidePalette()
  stream.focus(info.page)
  m.tool = 'select'
  crop = {
    page: info.page,
    box: [...info.box],
    ink: lastInk,
    pen: 'move',
    strokes: clone(info.strokes || []),
  }
  desk.classList.add('has-crop')
  toolState()
  paint()
  syncCrop()
  ensureToolbar()
}
function endCrop() {
  crop = null
  gesture = null
  frame.remove()
  captureBar.hidden = true
  captureBar.classList.remove('adjusting')
  desk.classList.remove('has-crop')
  paint()
  toolState()
}
function adjustBox(edge, original, dx, dy) {
  const [l, t, w, h] = original
  const leaf = getLeaf(crop.page)
  const minX = Math.min(w, Math.max(1.2, 2400 / leaf.clientWidth)),
    minY = Math.min(h, Math.max(0.8, 2400 / leaf.clientHeight))
  if (edge === 'move')
    return [clamp(l + dx, -m.margin, 100 + m.margin - w), clamp(t + dy, 0, 100 - h), w, h]
  const x1 = edge.includes('w') ? clamp(l + dx, -m.margin, l + w - minX) : l
  const x2 = edge.includes('e') ? clamp(l + w + dx, l + minX, 100 + m.margin) : l + w
  const y1 = edge.includes('n') ? clamp(t + dy, 0, t + h - minY) : t
  const y2 = edge.includes('s') ? clamp(t + h + dy, t + minY, 100) : t + h
  return [x1, y1, x2 - x1, y2 - y1]
}
function cropPoint(e) {
  const [l, t, w, h] = crop.box
  const [x, y] = point(e, getLeaf(crop.page))
  return [clamp(x, l, l + w), clamp(y, t, t + h)]
}
frame.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !crop || gesture) return
  e.preventDefault()
  e.stopPropagation()
  const edge = e.target.closest('[data-edge]')?.dataset.edge
  const kind = edge || crop.pen
  const from = point(e, getLeaf(crop.page))
  gesture = { pointer: e.pointerId, kind, from, box: [...crop.box] }
  if (kind === 'draw' || kind === 'line') {
    gesture.stroke = { type: kind, ink: crop.ink, points: [cropPoint(e)] }
    crop.strokes.push(gesture.stroke)
    rasterInk(penCanvas, crop)
  } else captureBar.classList.add('adjusting')
  frame.setPointerCapture(e.pointerId)
})
function traceGesture(e) {
  if (!crop || !gesture || gesture.pointer !== e.pointerId) return
  const g = gesture
  if (g.stroke) {
    const p = cropPoint(e),
      row = g.stroke.points,
      tail = row.at(-1)
    if (g.kind === 'line') row[1] = p
    else if (Math.hypot(p[0] - tail[0], p[1] - tail[1]) > 0.09) row.push(p)
    rasterInk(penCanvas, crop)
  } else {
    const p = point(e, getLeaf(crop.page))
    crop.box = adjustBox(g.kind, g.box, p[0] - g.from[0], p[1] - g.from[1])
    syncCrop()
  }
}
frame.addEventListener('pointermove', traceGesture)
function finishGesture(e) {
  if (!gesture || !crop || gesture.pointer !== e.pointerId) return
  if (e.type === 'pointercancel') {
    if (gesture.stroke) crop.strokes.pop()
    else crop.box = gesture.box
  } else if (e.type === 'pointerup') traceGesture(e)
  gesture = null
  captureBar.classList.remove('adjusting')
  syncCrop()
  ensureToolbar()
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
  frame.addEventListener(type, finishGesture)
captureBar.addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b || b.disabled || !crop) return
  e.stopPropagation()
  if (b.dataset.pen) crop.pen = b.dataset.pen
  if (b.dataset.action === 'ink') {
    crop.ink = (crop.ink + 1) % inks.length
    lastInk = crop.ink
  }
  if (b.dataset.action === 'step-back') crop.strokes.pop()
  if (b.dataset.action === 'discard') return endCrop()
  if (b.dataset.action === 'to-chat') {
    const { page, box, strokes } = clone(crop)
    b.disabled = true
    attach({ page, box, strokes })
    return
  }
  syncCrop()
})
area.addEventListener('scroll', locateToolbar, { passive: true })
new ResizeObserver(locateToolbar).observe(frame)
function bindSurface(leaf) {
  for (const surface of leaf.querySelectorAll('.words,.page-margin')) bindTarget(leaf, surface)
}
function bindTarget(leaf, surface) {
  surface.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    if (crop) endCrop()
    const [x, y] = point(e, leaf),
      page = Number(leaf.dataset.page)
    if (m.tool === 'region') {
      e.preventDefault()
      surface.setPointerCapture(e.pointerId)
      const box = [x, y, 0, 0],
        node = markRect(leaf.querySelector('.layer'), box, 'region')
      drag = { surface, x, y, box, node, page }
    } else if (m.tool === 'text') {
      e.preventDefault()
      editNote(page, x, y)
    }
  })
  surface.addEventListener('pointermove', (e) => {
    if (drag?.surface !== surface) return
    const [x, y] = point(e, leaf)
    drag.box = [Math.min(x, drag.x), Math.min(y, drag.y), Math.abs(x - drag.x), Math.abs(y - drag.y)]
    const [l, t, w, h] = drag.box
    Object.assign(drag.node.style, { left: l + '%', top: t + '%', width: w + '%', height: h + '%' })
  })
  surface.addEventListener('pointercancel', () => {
    drag = null
    paint()
  })
  surface.addEventListener('pointerup', (e) => {
    if (drag?.surface === surface) {
      const { page, box } = drag
      drag = null
      if (box[2] > 0.7 && box[3] > 0.7) {
        const w = Math.max(box[2], Math.min(40, 2600 / leaf.clientWidth)),
          h = Math.max(box[3], Math.min(40, 2600 / leaf.clientHeight))
        beginCrop({ page, box: [Math.min(box[0], 100 + m.margin - w), Math.min(box[1], 100 - h), w, h] })
      }
      paint()
      return
    }
    if (m.tool !== 'select' || activeNote) return
    if (captureSelection()) return
    const page = Number(leaf.dataset.page),
      [x, y] = point(e, leaf)
    stream.focus(page)
    const mark = [...m.marks]
      .reverse()
      .find(
        (a) =>
          a.page === page &&
          a.boxes.some(([l, t, w, h]) => x >= l && x <= l + w && y >= t - 0.25 && y <= t + h + 0.25),
      )
    if (mark) showPalette(mark)
  })
  surface.addEventListener('dblclick', (e) => {
    if (e.target === surface && m.tool === 'select' && !activeNote) {
      e.preventDefault()
      editNote(Number(leaf.dataset.page), ...point(e, leaf))
    }
  })
}
async function copyAttachment(png, filename, quote) {
  try {
    const formats = { 'image/png': new Blob([decode(png.split(',')[1])], { type: 'image/png' }) }
    if (quote) formats['text/plain'] = new Blob([quote], { type: 'text/plain' })
    await navigator.clipboard.write([new ClipboardItem(formats)])
    toast(
      quote
        ? '已复制原文和整页截图，粘贴时由目标应用选择格式。'
        : '当前窗口没有对话接口，标注截图已复制，可粘贴到 Codex。',
    )
  } catch {
    let copied = false
    if (quote) {
      try {
        await navigator.clipboard.writeText(quote)
        copied = true
      } catch {}
    }
    const a = element('a')
    a.href = png
    a.download = filename
    a.click()
    toast(copied ? '原文和页码已复制，已请求下载整页截图。' : '无法写入剪贴板，已请求下载截图。')
  }
}
async function attach(info) {
  const title = paperName + ' · 第 ' + info.page + ' 页'
  const filename = paperName + '-p' + info.page + '.png'
  const isQuote = !info.box
  const text = isQuote ? title + '\n选中原文（整页截图中标黄处）\n' + info.text : title + ' · 标注选区'
  const imageTitle = isQuote ? title + ' · 整页截图' : title
  try {
    const leaf = getLeaf(info.page)
    const png = isQuote ? selectionPageImage(leaf, info) : regionImage(leaf, info, traceInk, m, colors)
    // Detach the screenshot UI as soon as the pixels are captured. It is never
    // a PDF annotation, even while the host is still handling the message.
    if (info.box) endCrop()
    hidePalette()
    if (await sendToComposer({ title, text, png, imageTitle })) {
      toast(isQuote ? '原文和标黄的整页截图已加入当前对话。' : '已加入当前对话，请在 Codex 输入问题。')
    } else if (isQuote && (await sendToComposer({ title, text: title + '\n' + info.text }))) {
      toast('当前客户端只支持文字，已加入原文和页码，未附截图。')
    } else await copyAttachment(png, filename, isQuote ? text : null)
    paint()
  } catch (e) {
    toast('未加入对话。' + e.message, 6500)
  } finally {
    cmd('to-chat').disabled = false
  }
}
function sidebars() {
  for (const key of panels) desk.classList.toggle('no-' + key, !m[key])
  const switcher = one('.tree-switch')
  switcher.setAttribute('aria-pressed', m.tree)
  switcher.dataset.tooltip = m.tree ? '收起目录和大纲' : '展开目录和大纲'
  switcher.setAttribute('aria-label', switcher.dataset.tooltip)
  desk.style.setProperty('--tree-width', conf.tree + 'px')
  desk.classList.toggle('closed', !m.opened)
  one('.empty').hidden = m.opened
  one('.name').textContent = m.opened ? paperName : 'PDF 阅读器'
  one('.name').dataset.tooltip = one('.name').textContent
  one('#ps-links').hidden = !m.outline
  for (const key of ['outline']) cmd(key).setAttribute('aria-expanded', m[key])
  all('.file-row').forEach((row) =>
    row.setAttribute('aria-current', m.opened && row.dataset.path === current?.file),
  )
  const label = panels.some((key) => m[key]) ? '专注阅读' : '恢复侧栏'
  cmd('focus').setAttribute('aria-label', label)
  cmd('focus').dataset.tooltip = label
}
function hideFlyouts(keep) {
  for (const key of panels) if (key !== keep && fly(key)) m[key] = false
}
function openPanel(key) {
  hideFlyouts(key)
  m[key] = true
  beforeFocus = null
  sidebars()
  remember()
}
function toolState() {
  desk.dataset.tool = m.tool
  all('[data-mark]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mark === m.tool))
  cmd('undo').disabled = !history.length
}
const marginPicker = one('.margin-control select')
for (const width of MARGINS) marginPicker.add(new Option(width ? '每侧 ' + width + '%' : '原宽', width))
marginPicker.addEventListener('change', () => {
  if (!current || loading || m.workflow === 'writing') return
  commitNote()
  if (crop) endCrop()
  textNotes.clear()
  hidePalette()
  m.margin = Number(marginPicker.value)
  display()
  if (!m.margin && m.memos.some((n) => n.side)) toast('已收起两侧笔记。点击笔记栏的页码可重新展开。')
  remember()
})
function display(reset = false) {
  sidebars()
  toolState()
  desk.dataset.mode = m.mode
  all('button[data-mode]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === m.mode))
  marginPicker.value = String(m.margin)
  one('.margin-value').textContent = m.margin ? m.margin + '%' : '原宽'
  if (m.opened && current) stream.layout(m.mode, m.zoom, m.page, m.pageOffset, reset, m.margin)
  one('.scale').textContent = m.zoom === 100 ? '适宽' : m.zoom + '%'
  cmd('minus').disabled = m.zoom <= 60
  cmd('plus').disabled = m.zoom >= 240
  indicatePage()
  paint()
  showNotes()
  syncCrop()
  positionPalette()
  locateToolbar()
}
function indicatePage() {
  const numbers = activePages()
  sel.value = String(m.page)
  one('.counter').textContent = numbers.join('–') + ' / ' + count
  cmd('prev').disabled = numbers[0] === 1
  cmd('next').disabled = numbers.at(-1) === count
  const items = all('#ps-links button')
  const hit = items.filter((b) => Number(b.dataset.jump) <= m.page).at(-1)
  items.forEach((b) => b.setAttribute('aria-current', b === hit))
  all('.note-entry').forEach((el) =>
    el.classList.toggle('current', numbers.includes(Number(el.dataset.page))),
  )
}
function jump(page, section = false, spot) {
  if (crop) endCrop()
  commitNote()
  hidePalette()
  if (!m.opened) {
    m.mode = 'single'
    m.zoom = 100
  }
  m.opened = true
  textNotes.clear()
  if (spot?.side && !m.margin) m.margin = DEFAULT_MARGIN
  m.page = clamp(page, 1, count)
  m.pageOffset = 0
  m.sub = section
  hideFlyouts()
  display(true)
  if (spot) {
    const leaf = getLeaf(page)
    showPage(leaf, current.pdf, page)
      .then(() => {
        if (getLeaf(page) !== leaf) return
        const r = leaf.getBoundingClientRect(),
          v = area.getBoundingClientRect()
        area.scrollTop += r.top + (r.height * spot.top) / 100 - v.top - v.height * 0.4
        area.scrollLeft += r.left + (r.width * anchorX(spot, m.margin)) / 100 - v.left - v.width * 0.32
      })
      .catch((e) => toast(e.message))
  }
  remember()
}
function flip(next) {
  const group = activePages()
  if (next && group.at(-1) < count) jump(group.at(-1) + 1)
  if (!next && group[0] > 1) jump(group[0] - (m.mode === 'double' ? 2 : 1))
}

sel.addEventListener('change', () => jump(Number(sel.value)))
root.addEventListener('click', (event) => {
  const b = event.target.closest('button')
  if (!b || b.disabled || b.dataset.handle || loading) return
  const { jump: num, action, format: style, mode, mark, style: kind, id } = b.dataset
  if (num) return jump(Number(num), !!b.dataset.section)
  if (style) return format(style)
  if (kind) {
    m.kind = kind
    if (choice && !choice.id) return applyMark(true)
    if (choice?.id && choice.kind !== kind) {
      rememberUndo()
      choice.kind = kind
      paint()
      remember()
    }
    all('[data-style]').forEach((el) => el.setAttribute('aria-pressed', el.dataset.style === kind))
    return
  }
  if (mark) {
    if (crop) endCrop()
    hidePalette()
    m.tool = m.tool === mark ? 'select' : mark
    hideFlyouts()
    sidebars()
    toolState()
    return
  }
  if (mode) {
    commitNote()
    textNotes.clear()
    if (crop) endCrop()
    hidePalette()
    m.mode = mode
    display(true)
    return
  }
  if (panels.includes(action)) {
    hidePalette()
    if (!m[action]) openPanel(action)
    else {
      m[action] = false
      beforeFocus = null
      sidebars()
      remember()
    }
    return
  }
  switch (action) {
    case 'prev':
      return flip(false)
    case 'next':
      return flip(true)
    case 'plus':
      m.zoom = Math.min(240, m.zoom + 20)
      break
    case 'minus':
      m.zoom = Math.max(60, m.zoom - 20)
      break
    case 'fit':
      m.zoom = 100
      break
    case 'outline':
      m[action] = !m[action]
      break
    case 'close':
      closeDocument()
      return
    case 'open':
      openDocument(b.dataset.path)
      return
    case 'pick-local':
      return pickDocument()
    case 'refresh':
      return refreshTree()
    case 'refresh-pdf':
      return refreshPdf()
    case 'choose':
      return choosePath()
    case 'check':
      return flush()
        .then(() => checkChanges())
        .catch(report)
    case 'find':
    case 'find-next':
    case 'find-prev':
    case 'find-close':
      return searchCommand(action).catch((e) => toast(e.message))
    case 'export':
      return exportCopy()
    case 'backup':
      return backup()
    case 'retry':
      return current ? flush().catch(report) : window.location.reload()
    case 'reload':
      return reload()
    case 'focus':
      if (!panels.some((k) => m[k])) {
        for (const k of panels) m[k] = beforeFocus ? beforeFocus[k] : k !== 'tree' && !fly(k)
        beforeFocus = null
      } else {
        beforeFocus = {}
        for (const k of panels) {
          beforeFocus[k] = m[k]
          m[k] = false
        }
      }
      break
    case 'locate': {
      const n = getNote(id)
      if (!n) return
      jump(n.page, false, n)
      textNotes.select(id)
      const label = all('.scribble').find((b) => b.dataset.id === id)
      label?.focus({ preventScroll: true })
      if (!matchMedia('(prefers-reduced-motion:reduce)').matches)
        label?.animate([{ background: '#ffdf66' }, { background: 'transparent' }], { duration: 1300 })
      return
    }
    case 'remove':
      rememberUndo()
      m.memos = m.memos.filter((n) => n.id !== id)
      noteList()
      showNotes()
      remember()
      return
    case 'undo':
      if (history.length) {
        Object.assign(m, history.pop())
        renderNotes()
      }
      break
    case 'color':
      m.color = Number(b.dataset.color)
      return applyMark()
    case 'erase':
      if (!choice?.id) return
      rememberUndo()
      m.marks = m.marks.filter((x) => x.id !== choice.id)
      hidePalette()
      paint()
      remember()
      return
    case 'ask':
      if (choice) attach(choice)
      return
    default:
      return
  }
  hidePalette()
  display()
  remember()
})
root.addEventListener('keydown', (e) => {
  if (e.isComposing || e.target === sel) return
  if (e.target.matches('textarea,input,select') || e.target.closest('.live-md')) return
  if (crop) {
    if (e.key === 'Escape') {
      e.preventDefault()
      endCrop()
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      crop.strokes.pop()
      syncCrop()
      return
    }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault()
      const v = e.shiftKey ? 1 : 0.24
      const dx = e.key === 'ArrowLeft' ? -v : e.key === 'ArrowRight' ? v : 0
      const dy = e.key === 'ArrowUp' ? -v : e.key === 'ArrowDown' ? v : 0
      crop.box = adjustBox(e.target.dataset.edge || 'move', crop.box, dx, dy)
      syncCrop()
      ensureToolbar()
      return
    }
  }
  if (e.key === 'Escape') {
    hidePalette()
    m.tool = 'select'
    hideFlyouts()
    display()
  }
  if (m.opened && ['PageUp', 'PageDown'].includes(e.key)) {
    e.preventDefault()
    area.scrollBy({ top: (e.key === 'PageDown' ? 1 : -1) * area.clientHeight * 0.88 })
    return
  }
  if (m.opened && ['ArrowLeft', 'ArrowRight'].includes(e.key) && !e.target.closest('.palette')) {
    e.preventDefault()
    flip(e.key === 'ArrowRight')
  }
})
const separator = one('[data-handle="notes"]')
function setNoteRatio(value) {
  conf.noteRatio = clamp(value, 0, 1)
  desk.style.setProperty('--note-share', String(conf.noteRatio))
  const notes = Math.round(conf.noteRatio * 100)
  separator.setAttribute('aria-valuenow', String(100 - notes))
  separator.setAttribute('aria-valuetext', 'PDF ' + (100 - notes) + '%，笔记 ' + notes + '%')
}
for (const grip of all('.grip')) {
  const split = grip === separator
  const pane = one(split ? '.notes' : '.files')
  const reader = one('.reader')
  let dragSize = null
  // The directory is a separate rail. Measure the two adjoining panes,
  // not the full window, so the divider follows the pointer in both layouts.
  function resize(value) {
    if (split) {
      const available = pane.getBoundingClientRect().right - reader.getBoundingClientRect().left
      if (available > 0) setNoteRatio(value / available)
    } else {
      conf.tree = clamp(Math.round(value), 155, root.clientWidth * 0.24)
      desk.style.setProperty('--tree-width', conf.tree + 'px')
    }
  }
  grip.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0 || dragSize) return
    e.preventDefault()
    hidePalette()
    dragSize = { id: e.pointerId, x: e.clientX, w: pane.getBoundingClientRect().width, moved: false }
    grip.setPointerCapture(e.pointerId)
    grip.classList.add('dragging')
    desk.classList.add('resizing')
  })
  function dragTo(e) {
    if (dragSize?.id !== e.pointerId) return
    if (!dragSize.moved && dragSize.x === e.clientX) return
    dragSize.moved = true
    resize(dragSize.w + dragSize.x - e.clientX)
  }
  grip.addEventListener('pointermove', dragTo)
  grip.addEventListener('pointerup', dragTo)
  grip.addEventListener('lostpointercapture', () => {
    grip.classList.remove('dragging')
    desk.classList.remove('resizing')
    if (dragSize?.moved) remember()
    dragSize = null
  })
  if (split)
    grip.addEventListener('dblclick', () => {
      setNoteRatio(0.5)
      remember()
    })
  grip.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    resize(pane.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 12 : -12))
    remember()
  })
}
let last = panels.map(fly)
new ResizeObserver(() => {
  const next = panels.map(fly)
  panels.forEach((key, i) => {
    if (next[i] !== last[i]) m[key] = key !== 'tree' && !next[i]
  })
  last = next
  sidebars()
  positionPalette()
  locateToolbar()
}).observe(root)
new ResizeObserver(() => {
  positionPalette()
  locateToolbar()
}).observe(area)

const chooser = createChooser({ one, cmd, element, icons, rpc, openDocument, toast, refreshTree })
async function launchLibrary(data) {
  baseName = data.name || ''
  await chooser.start(data)
}
async function pickDocument() {
  const b = cmd('pick-local')
  b.disabled = true
  try {
    const data = await pickLocalPDF()
    if (data) await launchLibrary(data)
  } catch (e) {
    toast(e.message)
  } finally {
    b.disabled = false
  }
}
async function choosePath() {
  const field = one('.location input')
  const path = field.value.trim().replace(/^["']|["']$/g, '')
  if (!path) return field.focus()
  try {
    await launchLibrary(await chooseLocation(path))
  } catch (e) {
    toast(e.message)
  }
}
one('.location input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) choosePath()
})
async function start() {
  icons()
  try {
    const data = await connect(async () => {
      commitNote()
      await flush()
    })
    await launchLibrary(data)
  } catch (e) {
    report(e)
    chooser.message('本地阅读器连接失败')
  }
}
document.addEventListener('keydown', (e) => {
  if (
    current &&
    (e.metaKey || e.ctrlKey) &&
    ['+', '=', '-', '0'].includes(e.key) &&
    !e.target.closest('textarea,input,.live-md')
  ) {
    e.preventDefault()
    cmd(e.key === '0' ? 'fit' : e.key === '-' ? 'minus' : 'plus').click()
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && current) {
    e.preventDefault()
    searchCommand('find')
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && current) {
    e.preventDefault()
    commitNote()
    flush().catch(report)
  }
})
window.addEventListener('focus', checkChanges)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flush().catch(report)
  else checkChanges()
})
window.addEventListener('pagehide', () => {
  flush().catch(report)
})
window.addEventListener('beforeunload', (e) => {
  if (current?.dirty || current?.inFlight || pictures.busy()) {
    e.preventDefault()
    e.returnValue = ''
  }
})
start()
