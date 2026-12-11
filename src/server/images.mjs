import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

// No arbitrary paths or URLs enter the image API. Files live beside the
// Markdown companion, relative to the directory of the selected document.
function folder(library, file, write) {
  const { dataDir, info } = library.profile(file)
  if (info?.workflow !== 'writing') {
    const original = library.resolve(file)
    if (!fs.lstatSync(original).isFile()) throw Error('无效的 PDF。')
  }
  const images = path.join(dataDir, 'images')
  for (const dir of [dataDir, images]) {
    if (!fs.existsSync(dir) && write) fs.mkdirSync(dir, { mode: 0o700 })
    if (!fs.lstatSync(dir).isDirectory()) throw Error('截图目录不是普通目录。')
  }
  return images
}
const limit = 8 * 1024 * 1024
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const signature = Buffer.from('89504e470d0a1a0a', 'hex')
function validate(bytes) {
  if (
    bytes.length < 45 ||
    bytes.length > limit ||
    !bytes.subarray(0, 8).equals(signature) ||
    bytes.toString('ascii', 12, 16) !== 'IHDR' ||
    bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND' ||
    bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16_777_216
  )
    throw Error('无效或过大的 PNG 截图。')
}
export function saveImage(library, { file, bytes }) {
  if (typeof bytes !== 'string' || bytes.length > Math.ceil(limit / 3) * 4)
    throw Error('请粘贴小于 8 MiB 的截图。')
  const buf = Buffer.from(bytes, 'base64')
  validate(buf)
  const id = digest(buf)
  const dir = folder(library, file, true),
    name = path.join(dir, id + '.png')
  if (!fs.existsSync(name)) {
    const tmp = path.join(dir, randomUUID() + '.tmp')
    try {
      fs.writeFileSync(tmp, buf, { flag: 'wx', mode: 0o600, flush: true })
      try {
        fs.linkSync(tmp, name)
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
      }
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
    }
  }
  const st = fs.lstatSync(name)
  if (!st.isFile() || st.size !== buf.length || digest(fs.readFileSync(name)) !== id)
    throw Error('同名截图文件被改动，未覆盖。')
  return { id }
}
export function readImage(library, { file, id, offset = 0 }) {
  if (!/^[a-f0-9]{64}$/.test(id) || !Number.isSafeInteger(offset) || offset < 0)
    throw Error('截图引用无效。')
  const name = path.join(folder(library, file, false), id + '.png')
  const st = fs.lstatSync(name)
  if (!st.isFile() || st.size > limit || offset >= st.size) throw Error('截图不可用。')
  const buf = fs.readFileSync(name)
  if (digest(buf) !== id) throw Error('截图内容已变化。')
  validate(buf)
  return { size: buf.length, bytes: buf.subarray(offset, offset + 384 * 1024).toString('base64') }
}
