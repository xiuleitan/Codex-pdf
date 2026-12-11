import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Library } from '../src/server/library.mjs'
import { createService } from '../src/server/service.mjs'

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-library-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const name = '微积分 (一).pdf'
  const write = (file, data) => fs.writeFileSync(path.join(dir, file), data)
  write(name, '%PDF-1.7\n%test\n%%EOF')
  const lib = new Library(dir)
  const save = (snap) => lib.save(name, snap.key, snap.revision, snap.state)
  return { dir, name, write, lib, save }
}
const memo = (p, x, y, text) => ({ id: 'n' + p + '-' + x + '-' + y, page: p, left: x, top: y, text })
test('Open without writes and preserve page-sorted Markdown with an independent journal', (t) => {
  const { lib, dir, name, save } = fixture(t)
  const first = lib.open(name)
  assert.deepEqual(fs.readdirSync(dir), [name])
  first.state.memos = [
    memo(15, 5, 9, '最后一条'),
    memo(3, 7, 50, '中间\n\n换行'),
    memo(3, 61, 4, '右'),
    memo(3, 3, 4, '左'),
  ]
  first.state.page = 15
  first.state.journal = '## 重点\n\n- **早读**\n'
  first.state.marks = [
    { id: 'a', page: 3, kind: 'line', text: 'example', color: 3, boxes: [[1, 5, 39, 7]] },
  ]
  const { revision, notes } = save(first)
  const md = fs.readFileSync(path.join(dir, notes), 'utf8')
  assert(md.indexOf('中间') < md.indexOf('最后一条'))
  assert(md.includes('#page=15'))
  const next = new Library(dir).open(name)
  assert.equal(next.revision, revision)
  assert.deepEqual(
    next.state.memos.map((x) => x.text),
    ['左', '右', '中间\n\n换行', '最后一条'],
  )
  assert.deepEqual(next.state.marks, first.state.marks)
  assert.equal(next.state.journal, first.state.journal)
  assert.equal(next.state.page, 15)
  assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), '%PDF-1.7\n%test\n%%EOF')
})
test('An existing Markdown file is never adopted or overwritten', (t) => {
  const { lib, dir, name, save, write } = fixture(t)
  write('微积分 (一).md', '其他文件')
  const data = lib.open(name)
  data.state.journal = '新笔记'
  assert.equal(save(data).notes, '微积分 (一).notes.md')
  assert.equal(fs.readFileSync(path.join(dir, '微积分 (一).md'), 'utf8'), '其他文件')
})
test('Save conflicts reject stale text, including external changes', (t) => {
  const { lib, dir, name, save, write } = fixture(t)
  const old = lib.open(name)
  const a = lib.open(name)
  a.state.journal = '内容一'
  save(a)
  old.state.journal = '内容二'
  assert.throws(() => save(old), /已在其他窗口修改/)
  const b = lib.open(name),
    md = fs.readFileSync(path.join(dir, b.notes), 'utf8')
  write(b.notes, md.replace('内容一', '另一位编辑'))
  assert.throws(() => save(b), /已在其他窗口修改/)
  assert.equal(lib.open(name).state.journal, '另一位编辑')
})
test('Remember page without creating empty Markdown and find notes after rename', (t) => {
  const { lib, dir, name, save } = fixture(t)
  const data = lib.open(name)
  data.state.page = 8
  save(data)
  assert.equal(fs.existsSync(path.join(dir, data.notes)), false)
  lib.addNote(name, { page: 7, text: '答复', top: 50, left: 6 })
  fs.renameSync(path.join(dir, name), path.join(dir, 'rename.pdf'))
  const item = new Library(dir).open('rename.pdf')
  assert.equal(item.state.memos[0].text, '答复')
  assert.equal(item.state.page, 8)
})
test('Reject invalid coordinates, injected markers, stale PDFs and out of bounds reads', (t) => {
  const { lib, name, save, write } = fixture(t)
  const data = lib.open(name)
  data.state.memos = [memo(0, 0, 8, 'x')]
  assert.throws(() => save(data))
  data.state.memos = []
  data.state.journal = '<!-- codex-pdf:pages -->'
  assert.throws(() => save(data))
  data.state.journal = 'normal'
  assert.throws(() => lib.bytes(name, data.size, data.key))
  assert.throws(() => lib.bytes(name, -1, data.key))
  write(name, '%PDF-1.4\nchanged')
  assert.throws(() => save(data), /更换/)
})
test('No directory traversal, symlink reads or writes', (t) => {
  const { dir, lib, write, name } = fixture(t)
  write('plain.txt', 'not a PDF')
  fs.symlinkSync(path.join(dir, name), path.join(dir, 'alias.pdf'))
  assert.deepEqual(
    lib.list().map((e) => e.name),
    [name],
  )
  for (const rel of ['../file.pdf', '/tmp/test.pdf', '.config', 'alias.pdf', 'plain.txt'])
    assert.throws(() => lib.open(rel))
  fs.symlinkSync(dir, path.join(dir, '.codex-pdf'))
  assert.throws(() => lib.open(name))
})
test('File entrypoint uses host-supplied path, navigation stays scoped', (t) => {
  const { dir, name } = fixture(t)
  const api = createService({ root: dir, dist: dir })
  const info = api.dispatch(
    { op: 'begin', fileEntry: true },
    { 'openai/resource': { path: path.join(dir, name) } },
  )
  assert.equal(info.file, name)
  assert.throws(() => api.dispatch({ op: 'begin', fileEntry: true }))
  assert.throws(() => api.dispatch({ op: 'load', file: name, session: 'guessed' }))
  const data = api.dispatch({ op: 'load', session: info.session, file: name })
  assert.equal(data.state.page, 1)
  assert.throws(() => api.dispatch({ op: 'asset', kind: 'cMapUrl', filename: '../secret.ttf' }))
})

test('Legacy labels keep their text; position, appearance and scroll offset survive a new session', (t) => {
  const { lib, dir, name, save } = fixture(t)
  const data = lib.open(name)
  const old = memo(4, 15, 19, '旧格式笔记')
  data.state.memos = [old, memo(4, 12, 78, '原来在下方')]
  save(data)
  const legacy = new Library(dir).open(name)
  assert.deepEqual(legacy.state.memos[0], old)
  legacy.state.page = 4
  legacy.state.pageOffset = 0.421
  legacy.state.inkPreference = '#7844be'
  Object.assign(legacy.state.memos[1], { top: 9, left: 26.4, scale: 1.56, color: '#d42e3d' })
  save(legacy)
  const reopened = new Library(dir).open(name)
  assert.equal(reopened.state.pageOffset, 0.421)
  assert.deepEqual(reopened.state.memos, [legacy.state.memos[1], old])
  assert.equal(reopened.defaultInk, '#7844be')
  const md = fs.readFileSync(path.join(dir, reopened.notes), 'utf8')
  assert(md.indexOf('原来在下方') < md.indexOf('旧格式笔记'))
  assert(!md.includes('undefined'))
})
test('Default ink carries over to new notes, does not restyle earlier notes, and rejects invalid values', (t) => {
  const { lib, dir, name, write, save } = fixture(t)
  const first = lib.open(name)
  first.state.inkPreference = '#117550'
  save(first)
  write('other.pdf', '%PDF-1.7\nanother file')
  const other = new Library(dir)
  other.addNote('other.pdf', { page: 1, text: '使用默认色' })
  const second = other.open('other.pdf')
  assert.equal(second.state.memos[0].color, '#117550')
  const state = lib.open(name)
  state.state.inkPreference = 'red;background:url(https://example.invalid)'
  assert.throws(() => save(state))
  state.state.inkPreference = '#d42e3d'
  state.state.memos = [{ ...memo(2, 10, 20, '测试'), scale: 12 }]
  assert.throws(() => save(state))
  state.state.memos = []
  save(state)
  const next = lib.open('other.pdf')
  assert.equal(next.defaultInk, '#d42e3d')
  assert.equal(next.state.memos[0].color, '#117550')
})

test('Both extra margins round-trip in reading order without rewriting old page anchors', (t) => {
  const { lib, dir, name, save } = fixture(t)
  const doc = lib.open(name)
  const body = memo(2, 35, 45, '正文的旧笔记')
  doc.state.memos = [body]
  doc.state.margin = 25
  save(doc)
  lib.addNote(name, { page: 2, text: '右侧', side: 'right', left: 5, top: 45 })
  lib.addNote(name, { page: 2, text: '左侧', side: 'left', left: 75, top: 45 })
  const reopen = new Library(dir).open(name)
  assert.equal(reopen.state.margin, 25)
  assert.deepEqual(
    reopen.state.memos.map((n) => n.text),
    ['左侧', '正文的旧笔记', '右侧'],
  )
  assert.deepEqual(reopen.state.memos[1], body)
  const md = fs.readFileSync(path.join(dir, reopen.notes))
  reopen.state.margin = 0
  save(reopen)
  assert.deepEqual(fs.readFileSync(path.join(dir, reopen.notes)), md)
  const closed = lib.open(name)
  assert.equal(closed.state.margin, 0)
  assert.equal(closed.state.memos[0].side, 'left')
  assert.equal(closed.state.memos[2].side, 'right')
  closed.state.margin = -1
  assert.throws(() => save(closed))
  assert.throws(() => lib.addNote(name, { page: 2, side: 'other', text: 'test' }))
})
