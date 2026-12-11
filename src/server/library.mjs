import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { MARGINS, noteOrder } from '../margins.js'

const pct = z.number().min(0).max(100)
const page = z.number().int().positive().max(1_000_000)
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const text = z
  .string()
  .max(500_000)
  .refine((s) => !s.includes('<!-- codex-pdf:'), '请勿把笔记内部标识符写入正文')
const ink = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const noteRatio = z.number().min(0).max(1).optional()
const memoSchema = z.object({
  id,
  page,
  left: pct,
  top: pct,
  side: z.enum(['left', 'right']).optional(),
  text,
  color: ink.optional(),
  scale: z.number().min(0.4).max(4).optional(),
})
const markSchema = z.object({
  id,
  page,
  text: z.string().max(200_000),
  kind: z.enum(['highlight', 'line']),
  color: z.number().int().min(0).max(7),
  boxes: z.array(z.tuple([pct, pct, pct, pct])).max(5000),
})
const stateSchema = z.object({
  workflow: z.enum(['reading', 'writing']).default('reading'),
  page,
  journal: text,
  memos: z.array(memoSchema).max(20000),
  marks: z.array(markSchema).max(40000),
  noteWidth: z.number().optional(),
  noteRatio,
  treeWidth: z.number().optional(),
  pageOffset: z.number().min(-10).max(2).optional(),
  margin: z
    .number()
    .refine((n) => MARGINS.includes(n))
    .optional(),
  inkPreference: ink.optional(),
})
const hash = (value) => createHash('sha256').update(value).digest('hex')
const workflowSchema = z.object({
  workflow: z.enum(['reading', 'writing']),
  md: z.string().refine((s) => path.basename(s) === s && !s.startsWith('.') && /\.md$/i.test(s)),
  sourceKey: z.string().regex(/^[a-f0-9]{64}$/),
  page,
  pageOffset: z.number().min(-10).max(2).optional(),
  treeWidth: z.number().optional(),
  noteWidth: z.number().optional(),
  noteRatio,
})
const stale = '笔记或模式已在其他窗口修改，请先备份当前草稿再重新载入。'
const limit = 16 * 1024 * 1024
const blocked = new Set(['node_modules', '__pycache__', 'vendor'])
const isPDF = (s) => /\.pdf$/i.test(s)
function regular(p) {
  try {
    return fs.lstatSync(p)
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}
function readOptional(p) {
  const info = regular(p)
  if (!info) return null
  if (!info.isFile() || info.size > limit)
    throw new Error('无法安全读取笔记文件，请检查文件类型和大小。')
  return fs.readFileSync(p, 'utf8')
}
function safeDir(dir) {
  const item = regular(dir)
  if (!item) fs.mkdirSync(dir, { mode: 0o700 })
  else if (!item.isDirectory()) throw new Error('笔记数据目录不是普通文件夹。')
}
function atomicWrite(file, text, expected) {
  if (Buffer.byteLength(text) > limit) throw new Error('单份笔记超过 16 MiB，请拆分后重试。')
  const tmp = path.join(path.dirname(file), '.pdf-' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600, flush: true })
    if (expected === null) fs.linkSync(tmp, file)
    else {
      if (readOptional(file) !== expected) throw new Error('笔记已在其他窗口修改，请先重新加载。')
      fs.renameSync(tmp, file)
    }
  } finally {
    if (regular(tmp)) fs.unlinkSync(tmp)
  }
}

// Both versions use the same journal section. In writing mode leave the
// version-specific part byte-for-byte intact, including its page anchors.
function replaceJournal(raw, doc, journal) {
  if (raw === null) return markdown(doc, { journal, memos: [] })
  const prefix = /^## 随手记\r?\n\r?\n?/m.exec(raw)
  const end = raw.indexOf(delimiter)
  if (!prefix || end < prefix.index + prefix[0].length) throw Error('随手记分区标记已变化。')
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  return (
    raw.slice(0, prefix.index + prefix[0].length) +
    journal.replace(/\r?\n/g, eol) +
    eol +
    eol +
    raw.slice(end)
  )
}

function withLock(filename, callback) {
  const lock = filename + '.lock'
  const existing = regular(lock)
  if (existing?.isFile() && Date.now() - existing.mtimeMs > 60000) fs.unlinkSync(lock)
  try {
    fs.writeFileSync(lock, '', { flag: 'wx', mode: 0o600 })
  } catch {
    throw Error('另一窗口正在保存，请稍后重试。')
  }
  try {
    return callback()
  } finally {
    fs.unlinkSync(lock)
  }
}

const delimiter = '<!-- codex-pdf:pages -->'
function header(fingerprint) {
  return '<!-- codex-pdf:v1 ' + fingerprint + ' -->'
}
function markdown(doc, s) {
  const name = path.basename(doc.file)
  const link = './' + encodeURIComponent(name).replaceAll('(', '%28').replaceAll(')', '%29')
  const lines = [
    header(doc.key),
    '# ' + name.replace(/[\r\n]/g, ' ') + ' · 阅读笔记',
    '',
    '## 随手记',
    '',
    s.journal,
    '',
    delimiter,
    '## PDF 页边笔记',
    '',
  ]
  for (const n of [...s.memos].sort(noteOrder)) {
    const position = [n.id, n.page, n.left, n.top]
    if (n.color != null || n.scale != null || n.side) position.push(n.color || '#255dad', n.scale ?? 1)
    if (n.side) position.push(n.side)
    lines.push(
      '<!-- codex-pdf:note ' + position.join(' ') + ' -->',
      '### [第 ' + n.page + ' 页](' + link + '#page=' + n.page + ')',
      '',
      n.text,
      '',
    )
  }
  return lines.join('\n') + '\n'
}
function parseMarkdown(raw, doc) {
  if (raw === null) return { journal: '', memos: [] }
  const normalized = raw.replace(/\r\n/g, '\n')
  const [top, body, ...rest] = normalized.split(delimiter)
  const invalid = () => {
    throw new Error('Markdown 的定位标记已变化，请检查原文件后重试。现有内容未覆盖。')
  }
  if (
    !normalized.startsWith(header(doc.key)) ||
    rest.length ||
    body == null ||
    !top.includes('\n## 随手记\n')
  )
    invalid()
  const journal = top
    .slice(top.indexOf('\n## 随手记\n') + '\n## 随手记\n'.length)
    .replace(/^\n/, '')
    .replace(/\n\n$/, '')
  const parts = body.split('<!-- codex-pdf:note ')
  if (parts.shift().trim() !== '## PDF 页边笔记') invalid()
  const memos = parts.map((raw) => {
    const first = raw.indexOf(' -->\n'),
      end = raw.indexOf('\n', first + 5)
    if (first < 0 || end < 0 || !raw.slice(first + 5, end).startsWith('### ')) invalid()
    const [id, num, x, y, color, scale, side] = raw.slice(0, first).split(' ')
    return memoSchema.parse({
      id,
      page: Number(num),
      left: Number(x),
      top: Number(y),
      ...(color ? { color, scale: Number(scale) } : {}),
      ...(side ? { side } : {}),
      text: raw
        .slice(end + 1)
        .replace(/^\n/, '')
        .replace(/\n\n$/, ''),
    })
  })
  return { journal, memos: memos.sort(noteOrder) }
}

function digestFile(file) {
  const h = createHash('sha256'),
    buffer = Buffer.allocUnsafe(1024 * 1024)
  const fd = fs.openSync(file, 'r')
  try {
    let n
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) h.update(buffer.subarray(0, n))
  } finally {
    fs.closeSync(fd)
  }
  return h.digest('hex')
}

export class Library {
  constructor(root) {
    this.root = fs.realpathSync(root)
    if (!fs.statSync(this.root).isDirectory() || path.dirname(this.root) === this.root)
      throw new Error('请选择具体的论文目录。')
    this.docs = new Map()
  }
  resolve(rel = '') {
    if (typeof rel !== 'string' || path.isAbsolute(rel) || rel.includes('\0'))
      throw Error('不支持此相对路径。')
    let abs = this.root
    if (!rel) return abs
    for (const part of rel.split('/')) {
      if (!part || part.startsWith('.') || blocked.has(part) || part.includes('\\'))
        throw Error('不允许访问此路径。')
      abs = path.join(abs, part)
      if (fs.lstatSync(abs).isSymbolicLink()) throw Error('不跟随符号链接。')
    }
    if (fs.realpathSync(abs) !== abs) throw Error('路径已变化，请重新打开。')
    return abs
  }
  list(dir = '') {
    const file = this.resolve(dir)
    return fs
      .readdirSync(file, { withFileTypes: true })
      .filter(
        (x) =>
          !x.name.startsWith('.') &&
          !blocked.has(x.name) &&
          (x.isDirectory() || (x.isFile() && isPDF(x.name))),
      )
      .map((x) => ({ name: x.name, path: (dir ? dir + '/' : '') + x.name, dir: x.isDirectory() }))
      .sort(
        (a, b) =>
          Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
      )
  }
  document(rel) {
    if (!isPDF(rel)) throw Error('只能打开 PDF。')
    const file = this.resolve(rel),
      info = fs.statSync(file)
    if (!info.isFile()) throw Error('请指定一个 PDF 文件。')
    const stamp = [info.size, info.mtimeMs, info.ctimeMs, info.ino].join(':')
    const known = this.docs.get(rel)
    if (known?.stamp === stamp) return known
    const key = digestFile(file)
    const dir = path.dirname(file),
      dataDir = path.join(dir, '.codex-pdf')
    if (regular(dataDir) && !regular(dataDir).isDirectory())
      throw Error('无法使用不安全的笔记数据目录。')
    const json = path.join(dataDir, key + '.json')
    const stem = file.slice(0, -4)
    const meta = JSON.parse(readOptional(json) || '{}')
    const owned = (p) => regular(p)?.isFile() && readOptional(p)?.startsWith(header(key))
    let md = null
    if (
      meta.md &&
      typeof meta.md === 'string' &&
      path.basename(meta.md) === meta.md &&
      /\.md$/i.test(meta.md)
    ) {
      const previous = path.join(dir, meta.md)
      // Equal bytes at two live paths must not make two manuscripts share
      // their journals. Preserve the previous rename fallback.
      const sameName =
        previous === stem + '.md' ||
        previous === stem + '.notes.md' ||
        previous === stem + '.' + key.slice(0, 10) + '.md'
      const oldPdf = previous.replace(/(?:\.notes|\.[0-9a-f]{10})?\.md$/i, '.pdf')
      if ((sameName || !regular(oldPdf)) && owned(previous)) md = previous
    }
    if (!md) {
      const candidates = [stem + '.md', stem + '.notes.md', stem + '.' + key.slice(0, 10) + '.md']
      md = candidates.find(owned) || candidates.find((p) => !regular(p))
    }
    if (!md) throw Error('同名笔记文件均已存在，请先移开一个同名文件。')
    const doc = { file, key, stamp, size: info.size, json, md, dataDir }
    this.docs.set(rel, doc)
    return doc
  }
  bytes(rel, offset, key) {
    const doc = this.document(rel)
    if (doc.key !== key) throw Error('PDF 已更新，请重新载入。')
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= doc.size) throw Error('读取位置无效。')
    const chunk = Buffer.alloc(Math.min(512 * 1024, doc.size - offset))
    const fd = fs.openSync(doc.file, 'r')
    try {
      const n = fs.readSync(fd, chunk, 0, chunk.length, offset)
      return chunk.subarray(0, n).toString('base64')
    } finally {
      fs.closeSync(fd)
    }
  }
  read(rel) {
    const doc = this.document(rel)
    if (regular(doc.dataDir) && !regular(doc.dataDir).isDirectory()) throw Error('笔记数据目录已变化。')
    const raw = readOptional(doc.md),
      json = readOptional(doc.json)
    const meta = JSON.parse(json || '{}')
    const state = stateSchema.parse({ page: 1, marks: [], ...meta, ...parseMarkdown(raw, doc) })
    const revision = hash(JSON.stringify([doc.key, raw, state.marks]))
    return { doc, raw, json, revision, state }
  }
  // Resolve the directory separately. During compilation the PDF itself can
  // disappear briefly, but the user must still be able to save a thought.
  profile(rel) {
    if (typeof rel !== 'string' || path.isAbsolute(rel) || !isPDF(rel)) throw Error('请选择有效的 PDF。')
    const name = rel.split('/').at(-1)
    if (!name || name.startsWith('.') || name.includes('\\') || name.includes('\0'))
      throw Error('文件名无效。')
    const directory = rel.includes('/') ? this.resolve(rel.slice(0, rel.lastIndexOf('/'))) : this.root
    const dataDir = path.join(directory, '.codex-pdf')
    if (regular(dataDir) && !regular(dataDir).isDirectory()) throw Error('笔记目录已变化。')
    const profilePath = path.join(dataDir, 'path-' + hash(name) + '.json')
    const raw = readOptional(profilePath)
    const info = raw === null ? null : workflowSchema.parse(JSON.parse(raw))
    return { file: path.join(directory, name), directory, profilePath, dataDir, raw, info }
  }
  writing(profile) {
    const { info, directory, file, profilePath } = profile
    const doc = { file, key: info.sourceKey, md: path.join(directory, info.md) }
    const raw = readOptional(doc.md)
    const { journal } = parseMarkdown(raw, doc)
    const revision = hash(
      JSON.stringify(['writing', path.basename(profilePath), info.sourceKey, info.md, raw]),
    )
    const state = stateSchema.parse({
      ...info,
      workflow: 'writing',
      journal,
      marks: [],
      memos: [],
      margin: 0,
    })
    return { doc, raw, revision, state }
  }
  open(rel) {
    const profile = this.profile(rel)
    if (profile.info?.workflow === 'writing') {
      const live = this.document(rel)
      const { state, revision } = this.writing(profile)
      return {
        key: live.key,
        revision,
        size: live.size,
        notes: profile.info.md,
        state,
        defaultInk: this.preference(),
      }
    }
    const { doc, state, revision } = this.read(rel)
    return {
      key: doc.key,
      revision,
      size: doc.size,
      notes: path.basename(doc.md),
      state,
      defaultInk: this.preference(),
    }
  }
  setWorkflow(rel, key, revision, workflow) {
    if (!['reading', 'writing'].includes(workflow)) throw Error('未知的文档模式。')
    // A file that was still absent when compilation finished can have been
    // created by a later journal save. Re-evaluate ownership on a mode change.
    this.docs.delete(rel)
    const doc = this.document(rel)
    safeDir(doc.dataDir)
    const loc = this.profile(rel)
    return withLock(loc.profilePath, () => {
      const profile = this.profile(rel)
      const writing = profile.info?.workflow === 'writing'
      const prev = writing ? this.writing(profile) : this.read(rel)
      if (prev.revision !== revision) throw Error(stale)
      if (!writing && doc.key !== key) throw Error('PDF 已更换，请重新打开后切换模式。')
      if (prev.state.workflow === workflow) return this.open(rel)
      const { page, pageOffset, treeWidth, noteWidth, noteRatio, journal } = prev.state
      if (writing && doc.md !== prev.doc.md && journal) {
        // Re-entering reading on a new build creates a new set of anchors.
        // Carry the free-form journal only. Never replay stale coordinates.
        const target = this.read(rel)
        if (target.state.journal !== journal) {
          if (target.state.journal) {
            // Reverting to a previously annotated PDF: preserve that journal
            // before sharing the most recent draft with the restored pages.
            const backup = path.join(doc.dataDir, 'journal-' + hash(target.raw) + '.md')
            if (!regular(backup)) atomicWrite(backup, target.raw, null)
            else if (readOptional(backup) !== target.raw) throw Error('旧版笔记备份已变更，未覆盖原文。')
          }
          atomicWrite(doc.md, replaceJournal(target.raw, doc, journal), target.raw)
        }
      }
      const info = {
        workflow,
        md: path.basename(doc.md),
        sourceKey: doc.key,
        page,
        pageOffset,
        treeWidth,
        noteWidth,
        noteRatio,
      }
      atomicWrite(profile.profilePath, JSON.stringify(info, null, 2) + '\n', profile.raw)
      return this.open(rel)
    })
  }
  preference(color) {
    const dir = path.join(this.root, '.codex-pdf')
    if (!regular(dir) && !color) return '#255dad'
    safeDir(dir)
    const file = path.join(dir, 'reader-settings.json')
    const previous = readOptional(file)
    const settings = previous === null ? {} : JSON.parse(previous)
    if (color) {
      settings.defaultInk = ink.parse(color)
      atomicWrite(file, JSON.stringify(settings, null, 2) + '\n', previous)
    }
    return ink.catch('#255dad').parse(settings.defaultInk)
  }
  save(rel, key, revision, input) {
    const state = stateSchema.parse(input)
    const loc = this.profile(rel)
    safeDir(loc.dataDir)
    return withLock(loc.profilePath, () => {
      const profile = this.profile(rel)
      if (state.workflow !== (profile.info?.workflow || 'reading')) throw Error(stale)
      if (state.workflow === 'writing') {
        if (state.memos.length || state.marks.length) throw Error('写作模式只保存随手记。')
        const prev = this.writing(profile)
        if (prev.revision !== revision) throw Error(stale)
        const { page, pageOffset, treeWidth, noteWidth, noteRatio, journal } = state
        const meta =
          JSON.stringify(
            { ...profile.info, page, pageOffset, treeWidth, noteWidth, noteRatio },
            null,
            2,
          ) + '\n'
        if (meta !== profile.raw) atomicWrite(profile.profilePath, meta, profile.raw)
        if (journal !== prev.state.journal) {
          atomicWrite(prev.doc.md, replaceJournal(prev.raw, prev.doc, journal), prev.raw)
        }
        return { revision: this.writing(profile).revision, notes: profile.info.md }
      }
      return this.saveReading(rel, key, revision, state)
    })
  }
  saveReading(rel, key, revision, state) {
    const doc = this.document(rel)
    if (key !== doc.key) throw Error('PDF 已更换，请重新打开。')
    safeDir(doc.dataDir)
    return withLock(doc.json, () => {
      const cur = this.read(rel)
      if (cur.revision !== revision) throw Error('笔记已在其他窗口修改。请先保留当前草稿，再重新载入。')
      const { page, marks, treeWidth, noteWidth, noteRatio, pageOffset, inkPreference, margin } = state
      const saveText =
        state.journal !== cur.state.journal ||
        JSON.stringify([...state.memos].sort(noteOrder)) !== JSON.stringify(cur.state.memos)
      const md = saveText ? markdown(doc, state) : cur.raw
      const meta =
        JSON.stringify(
          {
            version: 1,
            md: path.basename(doc.md),
            page,
            pageOffset,
            marks,
            treeWidth,
            noteWidth,
            noteRatio,
            margin,
          },
          null,
          2,
        ) + '\n'
      if (Buffer.byteLength(meta) > limit) throw Error('划线记录超过保存大小。')
      if (inkPreference) this.preference(inkPreference)
      if (saveText) atomicWrite(doc.md, md, cur.raw)
      if (cur.json !== meta) atomicWrite(doc.json, meta, cur.json)
      return { revision: hash(JSON.stringify([key, md, marks])), notes: path.basename(doc.md) }
    })
  }
  addNote(rel, { page, text, left = 11, top = 5, side }) {
    const data = this.open(rel)
    if (data.state.workflow === 'writing') throw Error('写作模式不添加页边笔记，请把想法记在随手记中。')
    if (!text?.trim()) throw Error('笔记文字不能为空。')
    const note = memoSchema.parse({
      id: randomUUID(),
      page,
      text,
      left,
      top,
      ...(side === undefined ? {} : { side }),
      color: data.defaultInk,
      scale: 1,
    })
    data.state.memos.push(note)
    return this.save(rel, data.key, data.revision, data.state)
  }
}
