import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Library } from '../src/server/library.mjs'
import { createService } from '../src/server/service.mjs'

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-workflows-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = 'draft.pdf',
    second = 'copy.pdf'
  const write = (file, s) => fs.writeFileSync(path.join(root, file), s)
  write(file, '%PDF-1.5 version A')
  write(second, '%PDF-1.5 version A')
  const lib = new Library(root)
  const save = (d) => lib.save(file, d.key, d.revision, d.state)
  const mode = (d, m) => lib.setWorkflow(file, d.key, d.revision, m)
  return { root, file, second, write, lib, save, mode }
}
test('Writing hides annotations and shares the journal; modes are per path even for identical PDFs', (t) => {
  const { root, file, second, lib, mode, save } = setup(t)
  lib.addNote(file, { text: '保留我', page: 3, side: 'right' })
  const data = lib.open(file)
  assert.equal(data.state.workflow, 'reading')
  data.state.journal = '想法一'
  data.state.marks = [
    { id: 'mark', text: 'x', page: 1, kind: 'highlight', color: 0, boxes: [[2, 4, 5, 6]] },
  ]
  data.state.margin = 30
  save(data)
  const before = lib.open(file)
  const w = mode(before, 'writing')
  assert.equal(w.state.journal, '想法一')
  assert.equal(w.state.workflow, 'writing')
  assert.deepEqual(w.state.memos, [])
  assert.deepEqual(w.state.marks, [])
  assert.equal(w.state.margin, 0)
  assert.equal(lib.open(second).state.workflow, 'reading')
  assert.throws(() => lib.addNote(file, { text: '无效', page: 2 }), /写作/)
  assert.throws(() => save(before), /其他窗口/)
  const next = new Library(root).open(file)
  assert.equal(next.state.workflow, 'writing')
  next.state.journal += '，再来一个'
  save(next)
  const reading = mode(lib.open(file), 'reading')
  assert.equal(reading.state.journal, '想法一，再来一个')
  assert.equal(reading.state.margin, 30)
  assert.deepEqual(reading.state.marks, before.state.marks)
  assert.deepEqual(reading.state.memos, before.state.memos)
  assert.throws(() => save(next), /其他窗口/)
  assert.equal(new Library(root).open(file).state.workflow, 'reading')
})
test('Recompilation, an absent PDF during atomic replacement, and later return to reading', (t) => {
  const { lib, root, file, mode, write, save } = setup(t)
  lib.addNote(file, { page: 2, text: '旧页批注' })
  const w = mode(lib.open(file), 'writing')
  w.state.journal = 'idea one'
  w.revision = save(w).revision
  fs.unlinkSync(path.join(root, file))
  w.state.journal += '\n第二个问题'
  w.revision = save(w).revision
  write(file, '%PDF-1.5 version B with additional pages')
  w.state.journal += '\n![截图](.codex-pdf/images/example.png)'
  save(w)
  const current = new Library(root).open(file)
  assert.notEqual(current.key, w.key)
  assert.equal(current.state.workflow, 'writing')
  assert.equal(current.state.journal, w.state.journal)
  assert.equal(current.notes, w.notes)
  const next = mode(current, 'reading')
  assert.equal(next.state.journal, w.state.journal)
  assert.deepEqual(next.state.memos, [])
  assert.deepEqual(next.state.marks, [])
  assert.equal(new Library(root).open(file).state.workflow, 'reading')
  write(file, '%PDF-1.5 version A')
  assert.equal(new Library(root).open(file).state.memos[0].text, '旧页批注')
})
test('First journal write after a new build and same-name external documents stay safe', (t) => {
  const { lib, root, file, mode, write, save } = setup(t)
  write('draft.md', '独立文件，不能改')
  mode(lib.open(file), 'writing')
  write(file, '%PDF-1.4 B')
  const w = lib.open(file)
  w.state.journal = '新版想法'
  save(w)
  assert.equal(mode(lib.open(file), 'reading').state.journal, w.state.journal)
  assert.equal(fs.readFileSync(path.join(root, 'draft.md'), 'utf8'), '独立文件，不能改')
})
test('Writing conflicts reject stale saves and invalid mode values', (t) => {
  const { lib, file, mode, save } = setup(t)
  const w = mode(lib.open(file), 'writing')
  const old = lib.open(file)
  w.state.journal = '更新'
  save(w)
  old.state.journal = '旧窗口'
  assert.throws(() => save(old), /其他窗口/)
  assert.throws(() => mode(lib.open(file), 'bad'), /未知/)
  assert.equal(lib.open(file).state.journal, '更新')
})
test('Image API keeps content-addressed PNGs, never follows a link or accepts a URL/path', (t) => {
  const { root, file } = setup(t),
    api = createService({ root, dist: root })
  const { session } = api.begin(root)
  const send = (options) => api.dispatch({ session, file, ...options })
  const bytes =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const { id } = send({ op: 'saveImage', bytes })
  assert.match(id, /^[a-f0-9]{64}$/)
  assert.equal(send({ op: 'saveImage', bytes }).id, id)
  assert.equal(send({ op: 'image', id }).bytes, bytes)
  assert.throws(() => send({ op: 'image', id: '../secret' }))
  assert.throws(() =>
    send({ op: 'saveImage', bytes: Buffer.from('<svg onload="alert(1)"/>').toString('base64') }),
  )
  const target = path.join(root, '.codex-pdf', 'images', id + '.png')
  fs.unlinkSync(target)
  fs.symlinkSync(path.join(root, file), target)
  assert.throws(() => send({ op: 'image', id }))
  assert.throws(() => send({ op: 'saveImage', bytes }))
})
