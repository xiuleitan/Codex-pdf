// Retain the Markdown source (including hidden delimiters) when preserving the caret.
export function createEditor({ root, one, element, free, pictures }) {
  const newline = String.fromCharCode(10)
  let editor = free
  const tick = String.fromCharCode(96)
  function inlineMD(out, text, level = 0) {
    const specials = [
      ['**', 'strong'],
      ['__', 'strong'],
      ['~~', 's'],
      [tick, 'code'],
      ['*', 'em'],
      ['_', 'em'],
    ]
    let start = 0
    for (let i = 0; level < 4 && i < text.length; i++) {
      const match = specials.find(
        ([key]) => text.startsWith(key, i) && text.indexOf(key, i + key.length) > i + key.length,
      )
      if (!match) continue
      const [key, tag] = match,
        end = text.indexOf(key, i + key.length)
      if (key === '_' && i > 0 && /[A-Za-z0-9]/.test(text[i - 1])) continue
      if (i > start) out.append(text.slice(start, i))
      const body = element(tag)
      const mid = text.slice(i + key.length, end)
      if (tag === 'code') body.textContent = mid
      else inlineMD(body, mid, level + 1)
      out.append(element('span', 'syntax', key), body, element('span', 'syntax', key))
      start = end + key.length
      i = start - 1
    }
    if (start < text.length) out.append(text.slice(start))
  }
  function renderMD(t, text, active = -1) {
    t.source = text
    const lines = text.split(newline),
      fragment = document.createDocumentFragment()
    let at = 0,
      codeBlock = false
    lines.forEach((line, index) => {
      const row = element('span', 'md-row')
      if (active >= at && active <= at + line.length) row.classList.add('typing')
      const heading = line.match(/^(#{1,6}) +/),
        task = line.match(/^[-*+] \[([xX ])\] +/),
        bullet = line.match(/^[-*+] +/),
        quote = line.match(/^> ?/)
      const prefix = heading || task || bullet || quote
      if (t === free && !codeBlock && pictures.render(row, line, at)) {
        // The hidden Markdown text keeps selection offsets and undo exact.
      } else if (line.startsWith(tick.repeat(3))) {
        row.append(element('span', 'syntax', line))
        codeBlock = !codeBlock
      } else if (codeBlock) row.append(element('code', '', line))
      else {
        if (prefix) {
          row.append(element('span', 'syntax', prefix[0]))
          if (heading) row.classList.add('md-head', 'h' + Math.min(3, heading[1].length))
          else if (task) {
            row.classList.add('md-task')
            if (task[1] !== ' ') row.classList.add('done')
          } else row.classList.add(quote ? 'md-quote' : 'md-bullet')
        }
        inlineMD(row, line.slice(prefix ? prefix[0].length : 0))
      }
      if (index) fragment.append(newline)
      if (line || text) fragment.append(row)
      at += line.length + 1
    })
    if (text.endsWith(newline)) fragment.append(element('br'))
    t.replaceChildren(fragment)
  }
  function offsets(t) {
    const s = window.getSelection(),
      len = t.source.length
    if (!s?.rangeCount || !t.contains(s.anchorNode) || !t.contains(s.focusNode)) return [len, len]
    const count = (node, n) => {
      const r = document.createRange()
      r.selectNodeContents(t)
      r.setEnd(node, n)
      return r.toString().length
    }
    return [count(s.anchorNode, s.anchorOffset), count(s.focusNode, s.focusOffset)].sort((a, b) => a - b)
  }
  function place(t, from, to = from) {
    const pos = (offset) => {
      const walk = document.createTreeWalker(t, NodeFilter.SHOW_TEXT)
      let next
      while ((next = walk.nextNode())) {
        if (offset <= next.length) return [next, offset]
        offset -= next.length
      }
      return [t, t.childNodes.length]
    }
    const range = document.createRange()
    range.setStart(...pos(from))
    range.setEnd(...pos(to))
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  }
  function spliceMD(t, start, end, insert, selStart = start + insert.length, selEnd = selStart) {
    const value = t.source.slice(0, start) + insert + t.source.slice(end)
    t.commitMD(value, selStart, selEnd)
  }
  function bindMD(t, initial, change) {
    if (t.commitMD) {
      renderMD(t, initial)
      return
    }
    t.setAttribute('contenteditable', 'plaintext-only')
    t.setAttribute('role', 'textbox')
    t.setAttribute('aria-multiline', 'true')
    t.spellcheck = false
    const past = [],
      future = []
    let composing = false
    const snapshot = () => ({ text: t.source, range: offsets(t) })
    const commit = (value, from, to = from, record = true) => {
      const prev = t.source
      if (record && value !== prev) {
        past.push(snapshot())
        if (past.length > 80) past.shift()
        future.length = 0
      }
      renderMD(t, value, from)
      place(t, from, to)
      if (value !== prev) change(value)
      const scroll = one('.note-scroll'),
        outer = scroll.getBoundingClientRect(),
        selection = window.getSelection()
      if (selection.rangeCount) {
        const caret = selection.getRangeAt(0).getBoundingClientRect()
        if (caret.height > 0) {
          if (caret.bottom > outer.bottom - 6) scroll.scrollTop += caret.bottom - outer.bottom + 8
          if (caret.top < outer.top + 4) scroll.scrollTop -= outer.top - caret.top + 6
        }
      }
    }
    t.commitMD = commit
    t.resetMD = (value) => {
      past.length = future.length = 0
      renderMD(t, value)
    }
    const back = (redo) => {
      const q = redo ? future : past,
        other = redo ? past : future
      if (!q.length) return
      other.push(snapshot())
      const a = q.pop()
      commit(a.text, a.range[0], a.range[1], false)
    }
    t.addEventListener('focus', () => {
      editor = t
      t.dataset.first = 'y'
    })
    t.addEventListener('blur', () => {
      t.querySelectorAll('.typing').forEach((row) => row.classList.remove('typing'))
    })
    function lineBreak(soft) {
      const [a, b] = offsets(t)
      const previous = t.source.slice(0, a).split(newline).at(-1)
      const lead = previous.match(/^(\s*)([-*+] +(?:\[[xX ]\] +)?|> +|[0-9]+\. +)/)?.[0] || ''
      if (!soft && lead && lead === previous) return spliceMD(t, a - lead.length, b, '')
      const next = lead.replace(/\[[xX]\]/, '[ ]').replace(/(\d+)\. /, (_, i) => Number(i) + 1 + '. ')
      spliceMD(t, a, b, newline + (soft ? '' : next))
    }
    t.addEventListener('keydown', (e) => {
      if (composing || e.isComposing) return
      const mod = e.ctrlKey || e.metaKey,
        k = e.key.toLowerCase()
      if (mod && k === 'a') {
        e.preventDefault()
        const range = document.createRange()
        range.selectNodeContents(t)
        const s = window.getSelection()
        s.removeAllRanges()
        s.addRange(range)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        lineBreak(e.shiftKey)
        return
      }
      if (mod && k === 'z') {
        e.preventDefault()
        back(e.shiftKey)
        return
      }
      if (mod && ['b', 'i'].includes(k)) {
        e.preventDefault()
        format(k === 'b' ? 'bold' : 'italic')
        return
      }
      if (e.key === 'Escape') t.blur()
    })
    t.addEventListener('paste', (e) => {
      e.preventDefault()
      const text = e.clipboardData.getData('text/plain').replaceAll(String.fromCharCode(13), '')
      spliceMD(t, ...offsets(t), text)
    })
    t.addEventListener('beforeinput', (e) => {
      if (composing || e.isComposing || !e.cancelable) return
      const [a, b] = offsets(t),
        s = t.source,
        type = e.inputType
      if (type === 'insertText' && e.data != null) {
        e.preventDefault()
        spliceMD(t, a, b, e.data)
      } else if (type === 'insertParagraph' || type === 'insertLineBreak') {
        e.preventDefault()
        lineBreak(false)
      } else if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
        e.preventDefault()
        if (a !== b) return spliceMD(t, a, b, '')
        const backwards = type === 'deleteContentBackward'
        const image = t === free && pictures.removeAdjacent(s, a, backwards)
        if (image) return spliceMD(t, ...image, '')
        const removed = backwards ? Array.from(s.slice(0, a)).at(-1) : Array.from(s.slice(b))[0]
        if (removed)
          spliceMD(t, backwards ? a - removed.length : a, backwards ? b : b + removed.length, '')
      }
    })
    const nativeEdit = () => {
      const content = t.textContent.replaceAll(String.fromCharCode(160), ' ')
      if (t.source !== content) commit(content, ...offsets(t))
    }
    t.addEventListener('compositionstart', () => {
      composing = true
    })
    t.addEventListener('compositionend', () => {
      composing = false
      nativeEdit()
    })
    t.addEventListener('input', (e) => {
      if (!composing && !e.isComposing) nativeEdit()
    })
    renderMD(t, initial)
  }
  document.addEventListener('selectionchange', () => {
    const t = document.activeElement
    if (!t?.classList?.contains('live-md') || !root.contains(t)) return
    const focus = window.getSelection()?.focusNode
    if (!focus || !t.contains(focus)) return
    const row = (focus.nodeType === 1 ? focus : focus.parentElement)?.closest('.md-row')
    t.querySelectorAll('.typing').forEach((r) => {
      if (r !== row) r.classList.remove('typing')
    })
    if (row) row.classList.add('typing')
  })
  one('.note-tools').addEventListener('mousedown', (e) => {
    if (e.target.closest('[data-format]')) e.preventDefault()
  })
  function format(type) {
    const t = editor?.isConnected ? editor : free
    const [from, to] = offsets(t),
      s = t.source
    t.focus({ preventScroll: true })
    const token = { bold: '**', italic: '*', code: tick }[type]
    if (token) {
      const k = token.length,
        str = s.slice(from, to) || { bold: '重点', italic: '文字', code: '代码' }[type]
      if (from >= k && s.slice(from - k, from) === token && s.slice(to, to + k) === token)
        return spliceMD(t, from - k, to + k, str, from - k, to - k)
      return spliceMD(t, from, to, token + str + token, from + k, from + k + str.length)
    }
    const start = s.slice(0, from).lastIndexOf(newline) + 1
    const prefix = type === 'heading' ? '## ' : '- ',
      exists = s.startsWith(prefix, start)
    const diff = exists ? -prefix.length : prefix.length
    spliceMD(
      t,
      start,
      start + (exists ? prefix.length : 0),
      exists ? '' : prefix,
      Math.max(start, from + diff),
      Math.max(start, to + diff),
    )
  }

  pictures.connect(offsets, spliceMD)
  return {
    format,
    bindMD,
    renderMD,
    reset(text) {
      editor = free
      free.resetMD?.(text)
    },
  }
}
