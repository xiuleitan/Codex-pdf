// This list is independent of the reading sidebar. It never reads PDF bytes
// before a file is explicitly selected.
export function createChooser({ one, cmd, element, icons, rpc, openDocument, toast, refreshTree }) {
  const location = one('.picker-path'),
    directory = one('.picker-dir')
  const message = one('.picker-message'),
    pdfs = one('.picker-pdfs'),
    folders = one('.picker-folders'),
    dirs = one('.picker-dirs')
  const up = cmd('up'),
    refresh = cmd('rescan')
  let root = '',
    dir = '',
    page,
    sequence = 0,
    ready = false
  const parent = (p) => p.split('/').slice(0, -1).join('/')
  function row(entry) {
    const b = element('button', 'picker-row')
    b.type = 'button'
    b.dataset.path = entry.path
    b.title = entry.name
    const icon = element('i')
    icon.dataset.lucide = entry.dir ? 'folder' : 'file-text'
    const arrow = element('i')
    arrow.dataset.lucide = 'chevron-right'
    b.append(icon, element('span', 'picker-label', entry.name), arrow)
    b.addEventListener('click', () => {
      if (entry.dir) browse(entry.path)
      else openDocument(entry.path, page)
    })
    return b
  }
  function draw(entries) {
    const files = entries.filter((e) => !e.dir),
      subdirs = entries.filter((e) => e.dir)
    directory.textContent = [root, dir].filter(Boolean).join(' / ')
    directory.title = directory.textContent
    up.hidden = !dir
    pdfs.replaceChildren(...files.map(row))
    dirs.replaceChildren(...subdirs.map(row))
    folders.hidden = !subdirs.length
    folders.open = !files.length
    message.hidden = files.length > 0
    message.textContent = files.length
      ? ''
      : subdirs.length
        ? '此目录没有 PDF，可以进入下方的子文件夹。'
        : '此目录没有 PDF 文件。'
    one('.empty').scrollTop = 0
    icons()
  }
  async function browse(relative, entries) {
    const id = ++sequence
    refresh.disabled = true
    up.disabled = true
    try {
      const result = entries ?? (await rpc('list', { dir: relative })).entries
      if (id !== sequence) return
      dir = relative
      draw(result)
      if (!dir) await refreshTree(result)
    } catch (e) {
      if (id !== sequence) return
      if (relative && relative === dir) {
        await browse('')
        return
      }
      toast('无法读取该目录。' + e.message)
    } finally {
      if (id === sequence) refresh.disabled = up.disabled = false
    }
  }
  function configure(data) {
    sequence++
    ready = Boolean(data.session)
    root = data.name || ''
    dir = ''
    page = data.page
    cmd('pick-local').hidden = !data.canPick
    one('.manual-path').hidden = !data.canPick && !data.needsLocation
    location.hidden = !ready
    message.hidden = false
    message.textContent = ready
      ? '正在读取目录…'
      : data.canPick
        ? '当前对话没有提供项目目录，请点击「选择本机 PDF…」。'
        : '未获取项目目录，请在下方选择路径。'
    pdfs.replaceChildren()
    dirs.replaceChildren()
    folders.hidden = true
  }
  up.addEventListener('click', () => browse(parent(dir)))
  refresh.addEventListener('click', () => browse(dir))
  return {
    async start(data) {
      configure(data)
      if (!ready) return
      if (data.file) {
        await refreshTree(data.entries)
        await openDocument(data.file, data.page)
        page = undefined
        if (!one('.empty').hidden) await browse('', data.entries)
      } else await browse('', data.entries)
    },
    async back(file) {
      page = undefined
      await browse(parent(file))
    },
    message(text) {
      message.hidden = false
      message.textContent = text
    },
  }
}
