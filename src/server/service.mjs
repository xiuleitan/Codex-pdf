import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Library } from './library.mjs'
import { readImage, saveImage } from './images.mjs'

const assetDirs = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' }
export function createService({ root, dist, missingRoot = false, canPick = false }) {
  const sessions = new Map()
  function begin(target, page) {
    if (missingRoot && !target) return { needsLocation: true, canPick }
    if (missingRoot && !path.isAbsolute(target)) throw Error('请提供当前项目或 PDF 的绝对路径。')
    const absolute = path.resolve(root, target || root)
    const st = fs.lstatSync(absolute)
    if (st.isSymbolicLink()) throw Error('请选择实际的文件或目录。')
    const folder = st.isDirectory() ? absolute : path.dirname(absolute)
    const lib = new Library(folder)
    const file = st.isDirectory() ? null : path.basename(absolute)
    if (file) lib.document(file)
    const entries = lib.list()
    const session = randomUUID()
    sessions.set(session, lib)
    while (sessions.size > 64) sessions.delete(sessions.keys().next().value)
    return { session, name: path.basename(folder), file, page, entries, canPick }
  }
  function dispatch(a, meta = {}) {
    if (a.op === 'begin') {
      const actual = meta['openai/resource']?.path
      if (a.fileEntry && !actual)
        throw Error('客户端没有提供本地 PDF 路径。请在当前对话中让 Codex PDF 打开该文件。')
      return begin(actual, a.page)
    }
    if (a.op === 'asset') {
      const part = assetDirs[a.kind]
      if (!Object.hasOwn(assetDirs, a.kind) || !/^[\w.-]+\.(bcmap|ttf|pfb|wasm|js)$/i.test(a.filename))
        throw Error('无效的 PDF 静态资源。')
      return { bytes: fs.readFileSync(path.join(dist, part, a.filename)).toString('base64') }
    }
    const lib = sessions.get(a.session)
    if (!lib) throw Error('阅读器会话已失效，请重新打开。')
    switch (a.op) {
      case 'list':
        return { entries: lib.list(a.dir) }
      case 'load':
        return lib.open(a.file)
      case 'workflow':
        return lib.setWorkflow(a.file, a.key, a.revision, a.workflow)
      case 'image':
        return readImage(lib, a)
      case 'saveImage':
        return saveImage(lib, a)
      case 'bytes':
        return { bytes: lib.bytes(a.file, a.offset, a.key) }
      case 'save':
        return lib.save(a.file, a.key, a.revision, a.state)
      default:
        throw Error('未知的阅读器操作。')
    }
  }
  function agent(action, a) {
    if (missingRoot && !path.isAbsolute(a.path)) throw Error('请提供 PDF 的绝对路径。')
    const abs = path.resolve(root, a.path),
      file = path.basename(abs)
    const lib = new Library(path.dirname(abs))
    if (action === 'append_pdf_note') {
      const result = lib.addNote(file, a)
      return { notes: result.notes, page: a.page }
    }
    const { state, notes } = lib.open(file)
    return {
      notes,
      workflow: state.workflow,
      journal: state.journal,
      memos: state.memos.filter((n) => !a.page || n.page === a.page),
      highlights: state.marks
        .filter((n) => !a.page || n.page === a.page)
        .map(({ page, text, kind, color }) => ({ page, text, kind, color })),
    }
  }
  function pickerFolder(session) {
    return sessions.get(session)?.root || (missingRoot ? null : root)
  }
  return { begin, dispatch, agent, pickerFolder }
}
