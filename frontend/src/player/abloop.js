// A–B loop helpers: a loop is { surah, a, b } in absolute seconds of the surah file (b = null while only A is set).
import { uid } from './playlists.js'

export const MIN_LOOP = 0.5

// seconds with tenths: 83.44 → "1:23.4"
export const fmtT = (t) => {
  if (t == null || !isFinite(t)) return '–:––'
  t = Math.max(0, Math.round(t * 10) / 10)
  const m = Math.floor(t / 60), s = (t % 60).toFixed(1).padStart(4, '0')
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${s}` : `${m}:${s}`
}

// ordered, inside the file, at least MIN_LOOP long
export function normAB(a, b, dur = null) {
  const top = dur ?? Infinity
  let x = Math.max(0, Math.min(a, b, top)), y = Math.min(top, Math.max(a, b, 0))
  if (y - x < MIN_LOOP) {
    y = Math.min(top, x + MIN_LOOP)
    x = Math.max(0, y - MIN_LOOP)
  }
  return { a: x, b: y }
}

// Move t to the quietest moment shortly before it (or just after), but only if that spot is clearly quieter — a key
// pressed a moment late then lands in the pause instead of inside the next word. env: loudness 0..255, bps per second.
export function snapQuiet(env, t, bps, back = 0.8, ahead = 0.2) {
  if (!env?.length || t == null) return t
  const i = Math.min(env.length - 1, Math.max(0, Math.floor(t * bps)))
  const here = env[i]
  if (here < 30) return t
  let best = i
  for (let k = Math.max(0, Math.ceil((t - back) * bps)); k <= Math.min(env.length - 1, Math.floor((t + ahead) * bps)); k++) {
    if (env[k] < env[best] || (env[k] === env[best] && Math.abs(k - i) < Math.abs(best - i))) best = k
  }
  return env[best] < here * 0.6 ? (best + 0.5) / bps : t
}

// What the zoomed strip shows. With a loop: the loop plus some room either side. With only A: from just before A to a
// little past the play head (grows in steps so it doesn't crawl). With nothing: the current part, or two minutes around
// the play head when the part is long (a surah without markers).
export function stripView({ a = null, b = null } = {}, part, t, dur) {
  const top = dur ?? Math.max(t, b ?? 0, part?.end ?? 0) + 30
  const clip = (x, y) => [Math.max(0, x), Math.min(top, y)]
  if (a != null && b != null) {
    const pad = Math.min(30, Math.max(2, (b - a) * 0.5))
    return clip(a - pad, b + pad)
  }
  if (a != null) return clip(a - 3, a + 20 * Math.max(1, Math.ceil((t - a + 5) / 20)))
  const pe = part?.end ?? top
  if (part && pe - part.start <= 900) return clip(part.start, pe)
  const s = Math.max(0, Math.floor((t - 60) / 60) * 60)
  return clip(s, s + 120)
}

// the next / previous stretch of the same length, so a long passage can be learned piece by piece
export function shiftAB({ a, b }, dir, dur = null) {
  const len = b - a
  if (dir > 0) return normAB(b, Math.min(dur ?? Infinity, b + len), dur)
  return normAB(Math.max(0, a - len), a, dur)
}

// playlist entry for a loop: times only (no verses), so resolveItem keeps the stored times
export const abItem = (surah, { a, b }, layer = null) => ({ id: uid(), surah, layer, vFrom: null, vTo: null, start: a, end: b, label: `${fmtT(a)}–${fmtT(b)}` })
