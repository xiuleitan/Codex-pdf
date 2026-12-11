// All geometry is relative to the unmodified, rotated PDF viewport. Existing
// notes use the original page. Side notes keep a local % within their gutter.
export const DEFAULT_MARGIN = 20
export const MARGINS = [0, 10, 15, 20, 25, 30, 40]
export const sheetFactor = (margin) => 1 + (2 * margin) / 100
const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi))
const round = (x) => Math.round(x * 1000) / 1000
const column = (n) => (n.side === 'left' ? -1 : n.side === 'right' ? 1 : 0)
export const noteOrder = (a, b) =>
  a.page - b.page || a.top - b.top || column(a) - column(b) || a.left - b.left

export function anchorX(n, margin) {
  if (!n.side) return n.left
  return (n.side === 'left' ? -margin : 100) + (margin * n.left) / 100
}
export function setAnchor(n, margin, x, pointer = x) {
  if (margin && (pointer < 0 || pointer > 100)) {
    n.side = pointer < 0 ? 'left' : 'right'
    const start = n.side === 'left' ? -margin : 100
    n.left = round(clamp(((x - start) / margin) * 100, 0, 100))
  } else {
    delete n.side
    n.left = round(clamp(x, 0.25, 99.75))
  }
}
export function noteWidth(n, margin) {
  if (!n.side) return clamp(99 - n.left, 6, 78)
  return Math.max(0, margin - 1.6)
}
export function noteStart(n, margin, width) {
  if (!n.side) return n.left
  const start = n.side === 'left' ? -margin : 100
  return clamp(anchorX(n, margin), start + 0.8, start + margin - 0.8 - width)
}
