// Listening stats, kept in this browser only.
// Stored shape: { v: 1, days: { 'YYYY-MM-DD': { t: seconds, c: parts finished, s: { surah: seconds } } },
//                 parts: { key: { s: surah, l: label, at: start time, e: end time, n: times finished, last: ms } } }
// A part gets an entry (n = 0) once it has been listened to for a while, so "recent" includes parts not finished yet.
export const STATS_KEY = 'recitation-player:stats'

const empty = () => ({ v: 1, days: {}, parts: {} })
export function loadStats() {
  try {
    const d = JSON.parse(localStorage.getItem(STATS_KEY))
    return d?.days && d?.parts ? d : empty()
  } catch { return empty() }
}
export function clearStats() { try { localStorage.removeItem(STATS_KEY) } catch { /* private mode */ } }

export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

// add a delta of the same shape into data (in place)
export function merge(data, delta) {
  for (const [k, d] of Object.entries(delta.days)) {
    const x = (data.days[k] ||= { t: 0, c: 0, s: {} })
    x.t += d.t; x.c += d.c
    for (const [s, t] of Object.entries(d.s)) x.s[s] = (x.s[s] || 0) + t
  }
  for (const [k, p] of Object.entries(delta.parts)) data.parts[k] = { ...data.parts[k], ...p, n: (data.parts[k]?.n || 0) + p.n }
  return data
}

// Turns a stream of play-head samples into listening time. Only real progress of the audio counts: a seek, a stall or
// a new unit contributes nothing. A part counts as finished when its end is reached and ≥ 90 % of it was heard.
export class Tracker {
  constructor() { this.pending = empty(); this.last = null; this.part = null }

  // { unit, t, playing, rate, chunks } — unit: engine.unit, t: absolute time in the surah, chunks: that surah's parts
  // (last one may have end = null if the length is unknown); now: performance.now() ms; date: wall clock
  sample({ unit, t, playing, rate = 1, chunks }, now = performance.now(), date = new Date()) {
    const prev = this.last
    this.last = { unit, t, now, playing }
    if (!unit || !prev?.playing || prev.unit !== unit) return
    const moved = t - prev.t, wall = (now - prev.now) / 1000
    if (moved <= 0 || moved > wall * rate * 1.25 + 0.6) return
    const day = (this.pending.days[dayKey(date)] ||= { t: 0, c: 0, s: {} })
    day.t += moved / rate
    day.s[unit.surah] = (day.s[unit.surah] || 0) + moved / rate
    for (const c of chunks) {
      if (c.start >= t) break
      if (c.end != null && c.end <= prev.t) continue
      this.hear(unit.surah, c, Math.max(prev.t, c.start), Math.min(t, c.end ?? t), day, date)
    }
  }

  hear(surah, c, a, b, day, date) {
    const key = c.label || `${surah}@${Math.round(c.start)}`
    if (this.part?.key !== key || this.part.start !== c.start || this.part.end !== c.end) this.part = { key, start: c.start, end: c.end, heard: new Set(), seen: false }
    const { heard } = this.part
    for (let k = Math.floor(a - c.start); k <= Math.floor(b - c.start); k++) heard.add(k)
    const entry = (n) => ({ s: surah, l: c.label || null, at: c.start, e: c.end ?? null, n: (this.pending.parts[key]?.n || 0) + n, last: date.getTime() })
    if (!this.part.seen && heard.size >= Math.min(SEEN, (c.end != null ? c.end - c.start : Infinity) * 0.5)) {
      this.part.seen = true
      this.pending.parts[key] = entry(0)   // listened to: now on the recent list
    }
    if (c.end == null || b < c.end - 0.35 || heard.size < (c.end - c.start) * 0.9) return
    this.part = null
    day.c += 1
    this.pending.parts[key] = entry(1)
  }

  // read-merge-write, so two open tabs add up instead of overwriting each other
  // returns true when something was written
  flush() {
    if (!Object.keys(this.pending.days).length && !Object.keys(this.pending.parts).length) return false
    const data = merge(loadStats(), this.pending)
    try { localStorage.setItem(STATS_KEY, JSON.stringify(data)); this.pending = empty(); return true } catch { return false /* full or private mode: keep it pending */ }
  }
  reset() { this.pending = empty(); this.part = null }
}

// ---------- numbers for the dialog ----------
const STREAK_MIN = 60   // seconds that make a day count

export function streaks(days, today = new Date()) {
  const on = (d) => (days[dayKey(d)]?.t || 0) >= STREAK_MIN
  let current = 0
  // a day that has not been listened to yet does not break the streak until it is over
  for (let d = on(today) ? today : addDays(today, -1); on(d); d = addDays(d, -1)) current++
  let best = 0
  for (const k of Object.keys(days)) {
    const [y, m, dd] = k.split('-').map(Number)
    let d = new Date(y, m - 1, dd)
    if (!on(d) || on(addDays(d, -1))) continue   // only count from the first day of a run
    let n = 0
    for (; on(d); d = addDays(d, 1)) n++
    best = Math.max(best, n)
  }
  return { current, best }
}

// period: 7 | 30 (days, one bar per day) | 365 (12 months, one bar per month)
export function series(days, period, today = new Date()) {
  const out = []
  if (period === 365) {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth() - i, 1), pre = dayKey(d).slice(0, 8)
      let t = 0
      for (const [k, x] of Object.entries(days)) if (k.startsWith(pre)) t += x.t
      out.push({ key: pre, date: d, t })
    }
    return out
  }
  for (let i = period - 1; i >= 0; i--) { const d = addDays(today, -i), k = dayKey(d); out.push({ key: k, date: d, t: days[k]?.t || 0 }) }
  return out
}

export function summary(data, period, today = new Date()) {
  const bars = series(data.days, period, today)
  const from = dayKey(bars[0].date)
  const bySurah = {}
  let time = 0, finished = 0, active = 0
  for (const [k, x] of Object.entries(data.days)) {
    if (k < from) continue
    time += x.t; finished += x.c; if (x.t >= STREAK_MIN) active++
    for (const [s, t] of Object.entries(x.s)) bySurah[s] = (bySurah[s] || 0) + t
  }
  return {
    bars, time, finished, active,
    surahs: Object.entries(bySurah).map(([s, t]) => ({ s: +s, t })).sort((a, b) => b.t - a.t),
    today: data.days[dayKey(today)]?.t || 0,
    all: Object.values(data.days).reduce((a, x) => a + x.t, 0),
    ...streaks(data.days, today),
    parts: topParts(data, Infinity),
  }
}

// ---------- automatic playlists ----------
const SEEN = 15   // seconds of a part (or half of a short one) that put it on the recent list
const partList = (data) => Object.entries(data.parts).map(([key, p]) => ({ key, ...p }))
// the last k parts listened to, newest first
export const recentParts = (data, k = 10) => partList(data).sort((a, b) => b.last - a.last).slice(0, k)
// the k parts finished most often (ties: the more recent first)
export const topParts = (data, k = 50) => partList(data).filter((p) => p.n > 0).sort((a, b) => b.n - a.n || b.last - a.last).slice(0, k)

// 45 s · 12 min · 3 h 5 min
export function dur(s) {
  if (s < 59.5) return `${Math.round(s)} s`
  const m = Math.round(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}
