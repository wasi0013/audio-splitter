// Playlists, kept in this browser only: [{ id, name, updated, items: [item] }]
// item = { id, surah, layer, vFrom, vTo, start, end, label }  — start/end in seconds, end = null → end of the surah.
// Verses are stored next to the times, so an item follows its markers when they are re-timed or moved.
export const LISTS_KEY = 'recitation-player:playlists'

export function loadLists() {
  try {
    const d = JSON.parse(localStorage.getItem(LISTS_KEY))
    return Array.isArray(d?.lists) ? d.lists : []
  } catch { return [] }
}
export function saveLists(lists) {
  try { localStorage.setItem(LISTS_KEY, JSON.stringify({ v: 1, lists })); return true } catch { return false }
}

export const uid = () => Math.random().toString(36).slice(2, 10)
export const newList = (name, items = []) => ({ id: uid(), name: name.trim() || 'Playlist', updated: Date.now(), items })

// item from chunks[from..to] of a surah (one part, a range, or everything)
export function makeItem(surah, chunks, from, to, layer = null) {
  const a = chunks[from], b = chunks[to]
  const last = to === chunks.length - 1
  const whole = from === 0 && last
  const vFrom = a.vFrom ?? null, vTo = b.vTo ?? null
  let label = null
  if (whole) label = 'Whole surah'
  else if (vFrom && vTo) label = vFrom === vTo ? `${surah}:${vFrom}` : `${surah}:${vFrom}–${vTo}`
  else label = from === to ? `Part ${from + 1}` : `Parts ${from + 1}–${to + 1}`
  return { id: uid(), surah, layer, vFrom, vTo, start: a.start, end: last ? null : b.end, label }
}

// Where an item plays now: a marker that starts at its first verse (or right after its last) wins over the stored time.
// The layer it was added from is searched first, then any other layer.
export function resolveItem(item, layers = []) {
  const order = [...layers].sort((a, b) => (b.name === item.layer) - (a.name === item.layer))
  const at = (v) => {
    for (const l of order) {
      const m = l.markers.get(item.surah)?.find((x) => x.from === `${item.surah}:${v}`)
      if (m) return m.time
    }
    return null
  }
  const start = item.start > 0 && item.vFrom ? at(item.vFrom) ?? item.start : item.start
  const end = item.end != null && item.vTo ? at(item.vTo + 1) ?? item.end : item.end
  return end != null && end <= start ? { start: item.start, end: item.end } : { start, end }
}

export const itemLength = (r, surahDuration) => {
  const end = r.end ?? surahDuration
  return end != null ? Math.max(0, end - r.start) : null
}

// move items[from] so that it ends up at index `to`
export function move(items, from, to) {
  const out = items.slice()
  const [x] = out.splice(from, 1)
  out.splice(Math.max(0, Math.min(out.length, to)), 0, x)
  return out
}
