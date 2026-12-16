import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Engine } from './engine'
import { SURAHS, matchSurahs, buildChunks, canPickFolders, loadConfig, saveConfig, openLibrary, pickFolder, FolderTimeout } from './library'
import { folderStates, requestFolders, accessStep, dirsOf } from './folders'
import { estimateDuration, estimateDurationUrl } from './mp3Index'
import { computeEnvelope } from './waveform'
import { loadLists, saveLists, newList, makeItem, resolveItem, autoItems, uid, LISTS_KEY } from './playlists'
import { Tracker, clearStats, loadStats, recentParts, topParts } from './stats'
import PlaylistPanel, { AddTo } from './PlaylistPanel'
import LoopStrip from './LoopStrip'
import { normAB, snapQuiet, shiftAB, abItem, fmtT } from './abloop'
import { BUCKETS_PER_SEC } from './waveform'
import { fmt, fmtDur, Popover, Choice, Dialog, Timeline, Scrubber, useToast } from './ui'
import * as I from './icons'
import './player.css'

const StatsPanel = lazy(() => import('./StatsPanel'))

const LS = 'recitation-player:state'
const loadState = () => { try { return JSON.parse(localStorage.getItem(LS)) || {} } catch { return {} } }
const saveState = (s) => { try { localStorage.setItem(LS, JSON.stringify(s)) } catch { /* private mode */ } }

// what one chunk is called, from the marker layer's name ("rakahs" → Rak'ah)
const unitNames = (layerName = '') => {
  const n = layerName.toLowerCase()
  if (/rak/.test(n)) return ['Rak’ah', 'rak’ahs']
  if (/page/.test(n)) return ['Page', 'pages']
  if (/juz|para/.test(n)) return ['Juz', 'juz']
  if (/ruku/.test(n)) return ['Ruku', 'rukus']
  return ['Part', 'parts']
}
const plural = (n, [one, many]) => `${n} ${n === 1 ? one.toLowerCase() : many}`
const chunkAt = (chunks, t) => {
  let i = 0
  while (i + 1 < chunks.length && chunks[i + 1].start <= t + 0.05) i++
  return i
}
// index of the part to show: a part or playlist item that stopped exactly on its end still shows itself, not the next one
const shownChunk = (u, n, chunks, t) => {
  if (u?.surah === n && u.kind === 'chunk' && u.chunk < chunks.length) return u.chunk
  return chunkAt(chunks, u?.surah === n && u.kind === 'item' && u.end != null ? Math.min(t, u.end - 0.1) : t)
}
const urlName = (u) => decodeURIComponent(u.replace(/\/+$/, '').split('/').pop() || 'markers')

const REPEATS = [0, 2, 3, 5, 7, 10]
const GAPS = [0, 1, 2, 3, 5, 10]
const SPEEDS = [0.75, 0.85, 1, 1.1, 1.25, 1.5]
const SLEEP = [15, 30, 45, 60, 90]

export default function Player({ embedded = null }) {
  const saved = useMemo(loadState, [])
  const engine = useMemo(() => new Engine(), [])
  if (import.meta.env.DEV) window.__engine = engine
  const [cfg, setCfg] = useState(null)
  const [status, setStatus] = useState('loading') // loading | setup | reconnect | ready
  const [access, setAccess] = useState(null)       // reconnect screen: { states: [{ name, state }], unreachable, next }
  const [asking, setAsking] = useState(false)      // waiting on Chrome's permission prompt
  const [slow, setSlow] = useState(false)          // still loading after a moment (a drive waking up)
  const [error, setError] = useState(null)
  const [lib, setLib] = useState(null)
  const [layer, setLayer] = useState(saved.layer ?? 0)
  const [surah, setSurah] = useState(saved.surah ?? 1)
  const [time, setTime] = useState(saved.time ?? 0)
  const [playing, setPlaying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [durations, setDurations] = useState({})
  const [loop, setLoop] = useState(saved.loop === 'ab' && saved.ab?.b == null ? 'off' : saved.loop ?? 'off') // off | chunk | surah | range | list | ab
  const [ab, setAb] = useState(saved.ab?.b != null ? saved.ab : null) // A–B loop { surah, a, b } (b null while only A is set); kept when the loop is paused
  const [repeat, setRepeat] = useState(saved.repeat ?? 0)      // 0 = forever, N = play N times then move on
  const [gap, setGap] = useState(saved.gap ?? 0)
  const [speed, setSpeed] = useState(saved.speed ?? 1)
  const [stopAfter, setStopAfter] = useState('never')          // never | chunk | surah
  const [sleepAt, setSleepAt] = useState(null)
  const [range, setRange] = useState(null)                     // { from, to } chunk indices of current surah
  const [query, setQuery] = useState('')
  const [urlForm, setUrlForm] = useState({ audio: '', markers: '' })
  const [now, setNow] = useState(Date.now())
  const [rangePick, setRangePick] = useState(null)             // null | 'start' | { from } while choosing a loop range
  const [dialog, setDialog] = useState(null)                   // null | 'help' | 'library' | 'stats'
  const [drawer, setDrawer] = useState(false)                  // surah list on small screens
  const [starts, setStarts] = useState(null)                   // opening words per verse, lazy-loaded
  const [tab, setTab] = useState(saved.list ? 'lists' : 'surahs') // sidebar: surahs | lists
  const [lists, setLists] = useState(loadLists)
  const [openList, setOpenList] = useState(saved.list?.pid ?? null) // playlist shown in the sidebar
  const [active, setActive] = useState(null)                   // { pid, iid, pos? } playlist item being played
  const [adding, setAdding] = useState(null)                   // item waiting in the "Add to playlist" dialog
  const [toastNode, toast] = useToast()
  const T = useRef(toast)
  T.current = toast

  const unitRef = useRef(null)      // { kind: 'surah'|'chunk'|'range', surah, chunk } or { kind: 'item', surah, start, end }
  const activeRef = useRef(null)    // same as `active`, readable before the next render
  const listsRef = useRef(lists)
  const allRef = useRef([])        // automatic lists + your playlists, as shown
  const frozenRef = useRef(null)   // { pid, items }: an automatic list keeps its order while it is being played
  const findList = (pid) => allRef.current.find((l) => l.id === pid)
  const listPlays = useRef(0)
  const playsRef = useRef(0)
  const gapTimer = useRef(null)
  const searchRef = useRef(null)
  const listRef = useRef(null)

  const durationsRef = useRef({})
  durationsRef.current = durations
  const markersOf = useCallback((n) => lib?.layers[layer]?.markers.get(n), [lib, layer])
  const chunksOf = useCallback((n) => buildChunks(n, markersOf(n), durations[n] ?? null), [markersOf, durations])
  const chunks = useMemo(() => chunksOf(surah), [chunksOf, surah])
  const u0 = unitRef.current
  const ci = shownChunk(u0, surah, chunks, time)
  const chunk = chunks[ci]
  const duration = durations[surah] ?? null
  const info = SURAHS[surah - 1]
  const UN = unitNames(lib?.layers[layer]?.name)

  // latest values for event handlers
  const S = useRef({})
  S.current = { surah, chunks, chunksOf, loop, repeat, gap, stopAfter, range, lib, time, UN, ab }

  // ---------- engine wiring ----------
  useEffect(() => {
    engine.rate = speed
  }, [engine, speed])

  const load = useCallback(async (n, opts) => {
    setBusy(true); setError(null)
    try {
      await engine.load(n, S.current.lib.audio.getBlob, opts)
      const d = engine.duration(n)
      if (d) setDurations((x) => (x[n] === d ? x : { ...x, [n]: d }))
    } catch (e) {
      setError(`Could not play surah ${n}: ${e.message}`)
    } finally {
      setBusy(false)
    }
  }, [engine])

  // ---------- playlists ----------
  const setAct = useCallback((a) => { activeRef.current = a; setActive(a) }, [])
  const editLists = useCallback((fn) => {
    listsRef.current = fn(listsRef.current)
    setLists(listsRef.current)
    if (!saveLists(listsRef.current)) T.current('Could not save playlists in this browser', 'error')
  }, [])
  const editList = (id, fn) => editLists((ls) => ls.map((l) => (l.id === id ? { ...fn(l), updated: Date.now() } : l)))
  useEffect(() => {   // changed in another tab
    const on = (e) => { if (e.key === LISTS_KEY) { listsRef.current = loadLists(); setLists(listsRef.current) } }
    window.addEventListener('storage', on)
    return () => window.removeEventListener('storage', on)
  }, [])
  const leaveList = useCallback(() => {
    const l = findList(activeRef.current?.pid)
    setAct(null); frozenRef.current = null
    setLoop((k) => (k === 'list' ? 'off' : k))
    if (l) T.current(`Left playlist “${l.name}”`)
  }, [setAct])

  // Play one playlist item as its own unit. Returns false if the item or its audio is gone.
  const playItem = useCallback((pid, iid, { at = null, play = true, restore = false } = {}) => {
    const st = S.current
    const it = findList(pid)?.items.find((x) => x.id === iid)
    if (!it || !st.lib?.audio.has(it.surah)) return false
    clearTimeout(gapTimer.current)
    if (activeRef.current?.pid !== pid) {   // starting a playlist: drop repeat modes that would keep it from moving on
      frozenRef.current = findList(pid)?.auto ? { pid, items: findList(pid).items } : null
      listPlays.current = 0
      setRangePick(null)
      if (!restore && (st.loop === 'surah' || st.loop === 'range' || st.loop === 'ab' || (st.loop === 'chunk' && !st.repeat))) setLoop('off')
      if (st.stopAfter === 'surah') setStopAfter('never')
    }
    setAct({ pid, iid })
    const { start, end } = resolveItem(it, st.lib.layers)
    const from = at == null ? start : Math.min(Math.max(at, start), end != null ? end - 0.5 : Infinity)
    playsRef.current = 0
    unitRef.current = { kind: 'item', surah: it.surah, start, end }
    setSurah(it.surah)
    const eu = engine.unit
    if (eu?.surah === it.surah && Math.abs(eu.start - start) < 0.01 && eu.end === (end ?? (eu.fallback ? null : engine.duration(it.surah))) && engine.seek(from)) {
      if (play) engine.play()
      return true
    }
    load(it.surah, { start, end, at: from, play })
    return true
  }, [engine, load, setAct])

  // next / previous playable item; `wrap` continues at the other end
  const stepItem = useCallback((dir, wrap = false) => {
    const a = activeRef.current, st = S.current
    const items = findList(a?.pid)?.items
    if (!items?.length) return false
    let i = items.findIndex((x) => x.id === a.iid)
    if (i < 0) i = (a.pos ?? 0) - (dir > 0 ? 1 : 0)   // the playing item was removed: go on from where it was
    for (let k = i + dir; k >= 0 && k < items.length; k += dir) if (st.lib?.audio.has(items[k].surah)) return playItem(a.pid, items[k].id)
    const first = wrap && items.find((x) => st.lib?.audio.has(x.surah))
    return first ? playItem(a.pid, first.id) : false
  }, [playItem])

  const go = useCallback(async (n, { at = 0, play = true, keepPlays = false, ...over } = {}) => {
    const st = { ...S.current, ...over }
    if (!st.lib?.audio.has(n)) return
    clearTimeout(gapTimer.current)
    if (activeRef.current) leaveList()
    const ch = st.chunksOf(n)
    const i = chunkAt(ch, at)
    let kind = 'surah', start = 0, end = null
    if (st.loop === 'ab') {   // inside the A–B stretch → play just that; anywhere else ends the loop (A and B are kept)
      const r = st.ab
      if (r?.b != null && r.surah === n && at >= r.a - 0.05 && at <= r.b + 0.05) {
        kind = 'ab'; start = r.a; end = r.b
        if (at > r.b - 0.3) at = r.a   // stopped at B (after ×N): start the next round from A
      }
      else { st.loop = 'off'; setLoop('off'); T.current('A–B loop off') }
    }
    if (kind === 'ab') { /* set above */ } else if (st.loop === 'range' && st.range && n === S.current.surah) {
      const r = st.range
      if (i < r.from || i > r.to) setRange({ from: i, to: i })
      const from = i < r.from || i > r.to ? i : r.from, to = i < r.from || i > r.to ? i : r.to
      kind = 'range'; start = ch[from].start; end = to + 1 < ch.length ? ch[to + 1].start : null
    } else if (st.loop === 'chunk' || st.stopAfter === 'chunk') {
      kind = 'chunk'; start = ch[i].start; end = i + 1 < ch.length ? ch[i + 1].start : null
    }
    at = Math.max(at, start)
    if (!keepPlays) playsRef.current = 0
    const u = unitRef.current, eu = engine.unit
    unitRef.current = { kind, surah: n, chunk: i, start, end }
    setSurah(n)
    // same slice already loaded → just seek
    if (u && eu && u.kind === kind && eu.surah === n && Math.abs(eu.start - start) < 0.01 && (eu.end === end || (end == null && kind === 'surah')) && engine.seek(at)) {
      if (play) engine.play()
      return
    }
    await load(n, { start, end, at, play })
  }, [engine, load, leaveList])

  const nextAvailable = (n, dir) => {
    for (let k = n + dir; k >= 1 && k <= 114; k += dir) if (S.current.lib?.audio.has(k)) return k
    return null
  }

  const actions = {
    toggle: () => {
      const l = activeRef.current
      if (!engine.hasUnit) return l ? playItem(l.pid, l.iid, { at: S.current.time }) : go(S.current.surah, { at: S.current.time })
      engine.playing ? engine.pause() : engine.play()
    },
    seekBy: (d) => {
      const u = engine.unit
      if (!u) return
      const t = Math.min(Math.max(engine.time + d, u.start), (u.end ?? Infinity) - 0.05)
      if (!engine.seek(t)) go(S.current.surah, { at: t, play: engine.playing })
    },
    seekTo: (t) => { if (!engine.seek(t)) go(S.current.surah, { at: t, play: engine.playing || !engine.hasUnit }) },
    chunk: (n, i) => go(n, { at: S.current.chunksOf(n)[i]?.start ?? 0 }),
    nextChunk: () => {
      if (activeRef.current) { if (!stepItem(1)) T.current('End of the playlist'); return }
      const { surah: n, chunks: ch } = S.current
      const i = chunkAt(ch, engine.time)
      if (i + 1 < ch.length) return go(n, { at: ch[i + 1].start })
      const k = nextAvailable(n, 1)
      if (k) go(k, { at: 0 })
    },
    prevChunk: () => {
      const l = activeRef.current
      if (l) { if (engine.time - (unitRef.current?.start ?? 0) > 3 || !stepItem(-1)) A.current.seekTo(unitRef.current.start); return }
      if (unitRef.current?.kind === 'ab') return A.current.seekTo(unitRef.current.start ?? engine.unit.start)   // ↑ in a loop: back to A
      const { surah: n, chunks: ch } = S.current
      const i = chunkAt(ch, engine.time)
      if (engine.time - ch[i].start > 3 || (i === 0 && !nextAvailable(n, -1))) return go(n, { at: ch[i].start })
      if (i > 0) return go(n, { at: ch[i - 1].start })
      const k = nextAvailable(n, -1)
      const pc = S.current.chunksOf(k)
      go(k, { at: pc[pc.length - 1].start })
    },
    nextSurah: () => { const k = nextAvailable(S.current.surah, 1); if (k) go(k) },
    // "2", "baqarah", "البقرة" → surah; "2:255" → the chunk containing that verse
    jump: (query) => {
      const v = query.trim().match(/^(\d+):(\d+)$/)
      if (v) {
        const n = parseInt(v[1], 10), a = parseInt(v[2], 10)
        if (n < 1 || n > 114) return false
        const hit = S.current.chunksOf(n).find((c) => c.vFrom && c.vTo && a >= c.vFrom && a <= c.vTo)
        go(n, { at: hit ? hit.start : 0 })
        return true
      }
      const r = matchSurahs(query).find((x) => S.current.lib?.audio.has(x.n))
      if (r) go(r.n)
      return !!r
    },
    loopChunk: () => {
      const on = S.current.loop !== 'chunk'
      C.current.changeLoop(on ? 'chunk' : 'off')
      T.current(on ? `Repeating this ${activeRef.current ? 'item' : S.current.UN[0].toLowerCase()}` : 'Repeat off')
    },
    addCurrent: () => setAdding(S.current.currentItem()),
    markA: () => C.current.markA(),
    markB: () => C.current.markB(),
    prevSurah: () => {
      const { surah: n } = S.current
      if (engine.time > 5) return go(n)
      const k = nextAvailable(n, -1); if (k) go(k)
    },
  }
  const A = useRef(actions)
  A.current = actions

  useEffect(() => {
    const offs = [
      engine.on('time', () => setTime(engine.time)),
      engine.on('unit', () => setTime(engine.time)),
      engine.on('state', () => setPlaying(engine.playing)),
      engine.on('error', () => setError('Playback error — is the file readable?')),
      engine.on('ended', () => {
        const st = S.current, u = unitRef.current
        if (!u) return
        playsRef.current += 1
        if (u.kind === 'item') {
          const again = st.loop === 'chunk' && playsRef.current < (st.repeat || Infinity)
          if (!again && st.stopAfter === 'chunk') { setStopAfter('never'); playsRef.current = 0; return }
          const next = () => {
            if (again) return engine.replay()
            playsRef.current = 0
            if (!activeRef.current || stepItem(1)) return
            listPlays.current += 1   // reached the end of the playlist
            if (S.current.loop === 'list' && listPlays.current < (S.current.repeat || Infinity)) stepItem(1, true)
            else listPlays.current = 0
          }
          if (st.gap && (st.loop === 'chunk' || st.loop === 'list')) gapTimer.current = setTimeout(next, st.gap * 1000)
          else next()
          return
        }
        const loops = u.kind === 'range' || u.kind === 'ab' || (u.kind === st.loop)
        const target = st.repeat || Infinity
        if (loops && playsRef.current < target) {
          gapTimer.current = setTimeout(() => engine.replay(), st.gap * 1000)
          return
        }
        if (st.stopAfter === u.kind) { setStopAfter('never'); playsRef.current = 0; return }
        if (u.kind === 'range' || u.kind === 'ab') { playsRef.current = 0; return }
        const advance = () => {
          if (u.kind === 'chunk' && u.chunk + 1 < st.chunks.length) return go(u.surah, { at: st.chunks[u.chunk + 1].start })
          if (st.stopAfter === 'surah') { setStopAfter('never'); return }
          const k = nextAvailable(u.surah, 1)
          if (k) go(k, { at: 0 })
        }
        // pause between repeated units also applies before moving on when looping
        if (loops && st.gap) gapTimer.current = setTimeout(advance, st.gap * 1000)
        else advance()
      }),
    ]
    return () => offs.forEach((f) => f())
  }, [engine, go, stepItem])

  // listening stats: every play-head update is a sample; see stats.js for what counts
  const tracker = useMemo(() => new Tracker(), [])
  const [statsVer, setStatsVer] = useState(0)   // bumps when stats were written, so the automatic lists refresh
  const flushStats = useCallback(() => { if (tracker.flush()) setStatsVer((v) => v + 1) }, [tracker])
  useEffect(() => {
    const sample = () => {
      const u = engine.unit
      if (u) tracker.sample({ unit: u, t: engine.time, playing: engine.playing, rate: engine.audio.playbackRate, chunks: S.current.chunksOf(u.surah) })
    }
    const hidden = () => { if (document.hidden) flushStats() }
    const offs = [engine.on('time', sample), engine.on('unit', sample), engine.on('state', () => { sample(); if (!engine.playing) flushStats() })]
    const id = setInterval(flushStats, 10000)
    window.addEventListener('pagehide', flushStats)
    document.addEventListener('visibilitychange', hidden)
    return () => { offs.forEach((f) => f()); clearInterval(id); window.removeEventListener('pagehide', flushStats); document.removeEventListener('visibilitychange', hidden); flushStats() }
  }, [engine, tracker, flushStats])

  useEffect(() => () => { engine.pause() }, [engine])

  // loudness curve for the timeline: computed from the blob the engine already holds (never a second download)
  const [wave, setWave] = useState(null)                       // { surah, env, upTo }
  const waveFor = useRef(null)
  useEffect(() => engine.on('unit', () => {
    const n = engine.unit?.surah, f = engine.files.get(n)
    if (!f?.index || waveFor.current === n) return
    waveFor.current = n
    setWave(null)
    const stale = () => waveFor.current !== n
    computeEnvelope(n, f.blob, f.index, {
      isStale: stale,
      onProgress: (env, upTo) => { if (!stale()) setWave({ surah: n, env, upTo }) },
    }).then((r) => { if (r && !stale()) setWave({ surah: n, env: r.env, upTo: f.index.duration }) })
      .catch(() => {})
  }), [engine])
  const waveRef = useRef(null)
  waveRef.current = wave
  useEffect(() => { playsRef.current = 0; listPlays.current = 0 }, [repeat])

  // changing loop mode / stop-after / range rebuilds the unit around the current position
  const rebuild = (over, at) => {
    if (activeRef.current) return   // a playlist item is its own unit whatever the mode
    if (engine.hasUnit) go(S.current.surah, { at: at ?? engine.time, play: engine.playing, ...over })
  }
  const changeLoop = (k, at) => {
    let r = S.current.range
    if (k === 'range' && !r) {
      const i = chunkAt(S.current.chunks, engine.time)
      r = { from: i, to: Math.min(i + 1, S.current.chunks.length - 1) }
      setRange(r)
    }
    setLoop(k)
    rebuild({ loop: k, range: r }, at)
  }
  const changeStop = (v) => { setStopAfter(v); rebuild({ stopAfter: v }) }
  const changeRange = (r) => { setRange(r); rebuild({ range: r }, S.current.chunks[r.from].start) }
  // ---------- A–B loop ----------
  const headTime = () => (engine.hasUnit ? engine.time : S.current.time)
  const durNow = () => durationsRef.current[S.current.surah] ?? engine.duration(S.current.surah) ?? null
  const snap = (t) => { const w = waveRef.current; return w?.surah === S.current.surah && t < w.upTo ? snapQuiet(w.env, t, BUCKETS_PER_SEC) : t }
  // repeat r = { a, b } of the current surah, starting at `at` (default A)
  const playAB = (r, at = null) => {
    const n = S.current.surah, x = { surah: n, ...normAB(r.a, r.b, durNow()) }
    setAb(x); setRangePick(null); setLoop('ab')
    go(n, { at: at == null ? x.a : Math.min(Math.max(at, x.a), x.b - 0.3), loop: 'ab', ab: x, play: true })
    return x
  }
  const markA = () => {
    const t = snap(headTime())
    if (S.current.loop === 'ab') changeLoop('off')
    setAb({ surah: S.current.surah, a: t, b: null })
    toast(`A set at ${fmtT(t)}. Press B where it ends`)
  }
  const markB = () => {
    const r = S.current.ab
    if (r?.a == null || r.surah !== S.current.surah) { toast('Press A first, where the part starts'); return }
    const t = snap(headTime())
    if (t <= r.a + 0.3) { toast('B has to come after A'); return }
    const x = playAB({ a: r.a, b: t })
    toast(`Repeating ${fmtT(x.a)}–${fmtT(x.b)}`)
  }
  const openAB = () => {   // Repeat menu / button: resume the loop if there is one here, else open the strip to choose
    const r = S.current.ab
    if (r?.surah === S.current.surah && r.b != null) playAB(r, headTime() > r.a && headTime() < r.b ? headTime() : null)
    else if (r?.surah !== S.current.surah) setAb({ surah: S.current.surah, a: null, b: null })
  }
  const commitAB = (d, which) => {
    if (d.b == null) { setAb({ surah: S.current.surah, a: Math.max(0, d.a), b: null }); return }
    const a = which === 'select' ? snap(d.a) : d.a, b = which === 'select' ? snap(d.b) : d.b
    playAB({ a, b }, which === 'b' ? b - 2.5 : null)   // after moving B, hear the last moments before it
  }
  const closeAB = () => { if (S.current.loop === 'ab') changeLoop('off'); setAb(null) }
  const C = useRef(null)
  C.current = { changeLoop, markA, markB }
  // marker layer switch: chunks change after render, then rebuild
  const firstLayer = useRef(true)
  useEffect(() => {
    if (firstLayer.current) { firstLayer.current = false; return }
    rebuild({})
  }, [layer]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (status !== 'loading') { setSlow(false); return }
    const id = setTimeout(() => setSlow(true), 2000)
    return () => clearTimeout(id)
  }, [status])

  // ---------- library ----------
  const openIt = useCallback(async (c) => {
    try {
      const l = await openLibrary(c)
      setLib(l); setStatus('ready'); setError(null)
      if (layer >= l.layers.length) setLayer(0)
      if (c.audio.kind === 'dir') {
        const est = {}
        for (const s of SURAHS) {
          if (!l.audio.has(s.n)) continue
          try { est[s.n] = await estimateDuration(await l.audio.getBlob(s.n)) } catch { /* ignore */ }
        }
        setDurations((x) => ({ ...est, ...x }))
      } else {
        const todo = SURAHS.map((s) => s.n)
        const worker = async () => {
          for (let n; (n = todo.shift()) != null;) {
            const d = await estimateDurationUrl(c.audio.base, n).catch(() => null)
            if (d) setDurations((x) => (x[n] ? x : { ...x, [n]: d }))
          }
        }
        Promise.all([worker(), worker(), worker(), worker()])
      }
    } catch (e) {
      if (e instanceof FolderTimeout) { foldersUnreachable(c); return }
      setError(e.message); setStatus('setup')
    }
  }, [layer]) // eslint-disable-line react-hooks/exhaustive-deps

  // Saved folders are never forgotten here: no permission yet, or no answer (drive asleep or unplugged), both lead to
  // the reconnect screen, which retries with the same folders.
  const needAccess = (states) => {
    const step = accessStep(states)
    if (step.open) return false
    setAccess({ states, ...step }); setStatus('reconnect')
    return true
  }
  const foldersUnreachable = (c) => needAccess(dirsOf(c).map((h) => ({ name: h.name, state: 'unavailable' })))

  useEffect(() => {
    (async () => {
      const q = new URLSearchParams(window.location.search)
      let c
      if (q.get('audio')) {
        c = { audio: { kind: 'url', base: q.get('audio') }, layers: q.getAll('markers').map((b) => ({ kind: 'url', base: b, name: urlName(b) })) }
        await saveConfig(c)
      } else c = await loadConfig()
      if (!c?.audio) { setStatus('setup'); setCfg(c); return }
      setCfg(c)
      if (c.audio.kind === 'dir' && needAccess(await folderStates(c))) return
      await openIt(c)
    })().catch((e) => { setError(e.message); setStatus('setup') })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // restore last position (paused) once the library is open
  const restored = useRef(false)
  useEffect(() => {
    if (!lib || restored.current) return
    restored.current = true
    if (saved.list && playItem(saved.list.pid, saved.list.iid, { at: saved.time, play: false, restore: true })) {
      if (saved.time > 5) T.current('Resume your playlist — press Space')
      return
    }
    if (loop === 'list') setLoop('off')
    const n = lib.audio.has(saved.surah) ? saved.surah : SURAHS.find((s) => lib.audio.has(s.n))?.n
    if (n) go(n, { at: n === saved.surah ? saved.time || 0 : 0, play: false })
    if (n && n === saved.surah && saved.time > 5) T.current(`Resume ${SURAHS[n - 1].tr} at ${fmt(saved.time)} — press Space`)
  }, [lib]) // eslint-disable-line react-hooks/exhaustive-deps

  const updateCfg = async (c) => {
    setCfg(c); await saveConfig(c)
    if (c.audio) openIt(c)
  }
  const chooseAudio = async () => {
    try { const h = await pickFolder('audio'); updateCfg({ layers: [], ...cfg, audio: { kind: 'dir', handle: h } }) } catch { /* cancelled */ }
  }
  const addLayer = async () => {
    try {
      const h = await pickFolder('markers')
      updateCfg({ ...cfg, layers: [...(cfg?.layers || []), { kind: 'dir', handle: h, name: h.name }] })
    } catch { /* cancelled */ }
  }
  const removeLayer = (i) => updateCfg({ ...cfg, layers: cfg.layers.filter((_, k) => k !== i) })
  // one click → Chrome's prompt(s). requestFolders asks before awaiting anything else, so the click still counts.
  const reconnect = async () => {
    setAsking(true)
    const states = await requestFolders(cfg).finally(() => setAsking(false))
    if (needAccess(states)) return
    setStatus('loading'); setAccess(null)
    openIt(cfg)
  }
  const dropLayer = (name) => {   // a marker folder that is gone for good
    const c = { ...cfg, layers: cfg.layers.filter((l) => !(l.kind === 'dir' && l.handle.name === name)) }
    setCfg(c); saveConfig(c)
    if (!needAccess(access.states.filter((x) => x.name !== name))) { setStatus('loading'); setAccess(null); openIt(c) }
  }
  const useUrls = () => {
    if (!urlForm.audio.trim()) return
    const layers = urlForm.markers.split(/[\s,]+/).filter(Boolean).map((b) => ({ kind: 'url', base: b, name: urlName(b) }))
    updateCfg({ audio: { kind: 'url', base: urlForm.audio.trim() }, layers })
  }

  // ---------- persistence, sleep timer, media session, keyboard ----------
  useEffect(() => {
    const id = setInterval(() => {
      const st = S.current
      saveState({ surah: st.surah, time: engine.hasUnit ? engine.time : st.time, layer, loop, repeat, gap, speed, ab: st.ab?.b != null ? st.ab : null, list: activeRef.current && { pid: activeRef.current.pid, iid: activeRef.current.iid } })
    }, 2000)
    return () => clearInterval(id)
  }, [engine, layer, loop, repeat, gap, speed])

  useEffect(() => {
    if (!sleepAt) return
    const id = setInterval(() => {
      setNow(Date.now())
      if (Date.now() >= sleepAt) { engine.pause(); setSleepAt(null) }
    }, 1000)
    return () => clearInterval(id)
  }, [sleepAt, engine])

  const label = chunk?.label || (chunks.length > 1 ? `${UN[0]} ${ci + 1}` : info.tr)
  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const l = active && findList(active.pid), k = l ? l.items.findIndex((x) => x.id === active.iid) : -1
    navigator.mediaSession.metadata = new window.MediaMetadata({
      title: `${info.tr} · ${k >= 0 ? l.items[k].label : label}`,
      artist: k >= 0 ? `${l.name} · ${k + 1} of ${l.items.length}` : chunks.length > 1 ? `${UN[0]} ${ci + 1} of ${chunks.length}` : `Surah ${surah}`,
      album: lib?.layers[layer]?.name || 'Recitation',
    })
  }, [surah, ci, label, chunks.length, info.tr, lib, layer, UN, active, lists])
  useEffect(() => {
    if (!('mediaSession' in navigator)) return
    const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn) } catch { /* unsupported */ } }
    set('play', () => A.current.toggle())
    set('pause', () => engine.pause())
    set('nexttrack', () => A.current.nextChunk())
    set('previoustrack', () => A.current.prevChunk())
    set('seekforward', () => A.current.seekBy(10))
    set('seekbackward', () => A.current.seekBy(-10))
    set('seekto', (d) => A.current.seekTo((engine.unit?.offset || 0) + d.seekTime))
  }, [engine])

  const stepSpeed = (d) => setSpeed((sp) => {
    const v = SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, SPEEDS.indexOf(sp) + d))] ?? 1
    T.current(`Speed ${v}×`)
    return v
  })
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest?.('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) {
        if (e.key === 'Escape') e.target.blur?.()
        return
      }
      if (document.querySelector('dialog[open]') && e.key !== '?') return
      const a = A.current
      const map = {
        ' ': a.toggle,
        ArrowLeft: () => a.seekBy(e.shiftKey ? -30 : -5),
        ArrowRight: () => a.seekBy(e.shiftKey ? 30 : 5),
        ArrowUp: a.prevChunk,
        ArrowDown: a.nextChunk,
        '[': a.prevSurah,
        ']': a.nextSurah,
        l: a.loopChunk,
        L: a.loopChunk,
        '/': () => { flushSync(() => setTab('surahs')); searchRef.current?.focus() },   // the box must exist before the next key
        p: a.addCurrent,
        a: a.markA,
        A: a.markA,
        b: a.markB,
        B: a.markB,
        t: () => setDialog('stats'),
        '-': () => stepSpeed(-1),
        '=': () => stepSpeed(1),
        '+': () => stepSpeed(1),
        '?': () => setDialog((d) => (d === 'help' ? null : 'help')),
        s: () => setDrawer((d) => !d),
      }
      const fn = map[e.key]
      if (fn) { e.preventDefault(); fn() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // keep the current chunk / surah visible inside their own scroll boxes (never scroll the page)
  const reveal = (box, el) => {
    if (!box || !el) return
    const b = box.getBoundingClientRect(), r = el.getBoundingClientRect()
    if (r.top < b.top) box.scrollTop -= b.top - r.top + 8
    else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom + 8
  }
  const sideRef = useRef(null)
  useEffect(() => { reveal(listRef.current, listRef.current?.querySelector('.pl-chunk.current')) }, [ci, surah])
  useEffect(() => { reveal(sideRef.current, sideRef.current?.querySelector('.pl-surah.current')) }, [surah, status, tab])

  // ---------- search ----------
  const results = useMemo(() => matchSurahs(query), [query])

  const onSearchEnter = () => {
    A.current.jump(query)
    setQuery(''); searchRef.current?.blur()
  }

  // ---------- remote control (extension popup / keyboard commands) ----------
  useEffect(() => {
    const rt = globalThis.chrome?.runtime
    if (!rt?.onMessage) return
    const snapshot = () => {
      const st = S.current, ch = st.chunks, t = engine.hasUnit ? engine.time : st.time
      const i = shownChunk(unitRef.current, st.surah, ch, t)
      const total = durationsRef.current[st.surah] ?? null
      const c = ch[i]
      const u = unitRef.current, l = u?.kind === 'item' && findList(activeRef.current?.pid)
      const k = l ? l.items.findIndex((x) => x.id === activeRef.current.iid) : -1
      // during a playlist the "part" a remote sees is the playlist item
      const asItem = k >= 0 ? { chunk: k, chunks: l.items.length, label: l.items[k].label, start: u.start, end: u.end ?? total, unit: 'Item' } : null
      return {
        ready: !!st.lib, surah: st.surah, tr: SURAHS[st.surah - 1].tr, ar: SURAHS[st.surah - 1].ar,
        chunk: i, chunks: ch.length, label: c?.label || null, start: c?.start ?? 0, end: c?.end ?? total,
        time: t, total, playing: engine.playing, loop: st.loop, unit: st.UN[0],
        list: l ? l.name : null, ...asItem,
        ...(u?.kind === 'ab' && u.surah === st.surah ? { label: `A–B ${fmtT(u.start)}–${fmtT(u.end)}`, start: u.start, end: u.end } : null),
      }
    }
    const onMsg = (msg, _sender, reply) => {
      if (msg?.to !== 'player') return
      if (msg.cmd && typeof A.current[msg.cmd] === 'function') A.current[msg.cmd](...(msg.args || []))
      reply(snapshot())
    }
    rt.onMessage.addListener(onMsg)
    return () => rt.onMessage.removeListener(onMsg)
  }, [engine])

  // tab title doubles as a now-playing line (pinned tab tooltip, window switcher)
  useEffect(() => {
    document.title = playing ? `▶ ${info.tr} · ${chunk?.label || `${UN[0]} ${ci + 1}`}` : 'Recitation Player'
  }, [playing, info.tr, chunk?.label, ci, UN])

  // opening words of every verse (for chunk rows and the timeline tooltip), loaded after first paint
  useEffect(() => { import('./verseStarts.json').then((m) => setStarts(m.default)).catch(() => {}) }, [])
  const opening = useCallback((c) => (c?.vFrom && starts ? starts[surah - 1]?.[c.vFrom - 1] : null), [starts, surah])


  // ---------- automatic playlists ----------
  const layerNm = lib?.layers[layer]?.name ?? null
  const autoLists = useMemo(() => {
    const d = loadStats()
    return [
      { id: '@recent', auto: 'recent', name: 'Recent', items: autoItems(recentParts(d, 40), chunksOf, layerNm, 10) },
      { id: '@top', auto: 'top', name: 'Most played', items: autoItems(topParts(d, 100), chunksOf, layerNm, 50) },
    ]
  }, [statsVer, chunksOf, layerNm]) // eslint-disable-line react-hooks/exhaustive-deps
  const allLists = [...autoLists.map((l) => (frozenRef.current?.pid === l.id ? { ...l, items: frozenRef.current.items } : l)), ...lists]
  allRef.current = allLists

  const rowLabel = (c, i) => c?.label || (chunks.length > 1 ? `${UN[0]} ${i + 1}` : info.tr)
  const pickRow = (i, e) => {
    const from = rangePick?.from ?? (e?.shiftKey ? (loop === 'range' && range ? range.from : ci) : null)
    if (rangePick === 'start') { setRangePick({ from: i }); return }
    if (from != null && (rangePick || e?.shiftKey)) {
      const r = { from: Math.min(from, i), to: Math.max(from, i) }
      setRangePick(null); setRange(r); setLoop('range')
      go(surah, { at: chunks[r.from].start, loop: 'range', range: r })
      toast(`Repeating ${UN[1]} ${r.from + 1}–${r.to + 1}`)
      return
    }
    A.current.chunk(surah, i)
  }
  const loopThis = (i) => {
    if (loop === 'chunk' && !activeRef.current && i === ci) { changeLoop('off'); toast('Repeat off'); return }
    setLoop('chunk'); go(surah, { at: chunks[i].start, loop: 'chunk' })
    toast(`Repeating ${rowLabel(chunks[i], i)}`)
  }
  const hearJoin = (i) => {
    if (loop === 'chunk' || loop === 'range' || loop === 'ab') setLoop('off')
    if (stopAfter !== 'never') setStopAfter('never')
    go(surah, { at: Math.max(0, chunks[i].start - 3), loop: 'off', stopAfter: 'never' })
    toast(`Playing 3 s before ${rowLabel(chunks[i], i)}`)
  }
  // what "add to playlist" means right now: the repeated range if there is one, else the part being played
  const rangeOn = loop === 'range' && range && u0?.kind === 'range' && u0.surah === surah && range.to < chunks.length   // a range left over from another surah doesn't count
  const abOn = loop === 'ab' && ab?.b != null && ab.surah === surah && u0?.kind === 'ab' && u0.surah === surah
  S.current.currentItem = () => (abOn ? abItem(surah, ab, lib?.layers[layer]?.name) : rangeOn ? makeItem(surah, chunks, range.from, range.to, lib?.layers[layer]?.name) : makeItem(surah, chunks, ci, ci, lib?.layers[layer]?.name))
  const addRows = (from, to) => setAdding(makeItem(surah, chunks, from, to, lib?.layers[layer]?.name))
  const removeItem = (pid, iid) => {
    const pos = listsRef.current.find((l) => l.id === pid)?.items.findIndex((x) => x.id === iid)
    if (activeRef.current?.iid === iid) setAct({ ...activeRef.current, pos })
    editList(pid, (l) => ({ ...l, items: l.items.filter((x) => x.id !== iid) }))
  }
  const deleteList = (id) => {
    if (activeRef.current?.pid === id) leaveList()
    editLists((ls) => ls.filter((l) => l.id !== id))
    toast('Playlist deleted')
  }
  // the first item has no audio here: start from the first one that does
  const stepFrom = (pid) => {
    const it = findList(pid)?.items.find((x) => lib?.audio.has(x.surah))
    return it ? playItem(pid, it.id) : false
  }
  const createList = (name, items) => { const l = newList(name, items); editLists((ls) => [...ls, l]); return l.id }
  const playPart = (p) => {   // from the stats dialog: by verses if the markers still have that part, else by time
    const hit = p.l && chunksOf(p.s).find((c) => c.label === p.l)
    go(p.s, { at: hit ? hit.start : p.at }); setDialog(null)
  }
  const libName = cfg?.audio ? (cfg.audio.kind === 'dir' ? cfg.audio.handle.name : urlName(cfg.audio.base)) : null

  // ---------- render ----------
  if (status === 'loading') {
    return (
      <div className="pl-shell pl-center">
        <div className="pl-spinner" aria-label="Loading" />
        {slow && <p className="pl-muted pl-small pl-slow">Opening your folders… If they’re on an external drive, it may be waking up.</p>}
      </div>
    )
  }

  if (status === 'setup' || status === 'reconnect') {
    return (
      <div className="pl-shell">
        <Header embedded={embedded} />
        <div className="pl-setup">
          {status === 'reconnect' && access ? (() => {
            const far = access.unreachable.length > 0
            const some = access.states.some((x) => x.state === 'granted')
            const audioName = cfg?.audio?.kind === 'dir' ? cfg.audio.handle.name : null
            return (
              <>
                <h2>{far ? 'Can’t reach your folders' : 'Welcome back'}</h2>
                <p className="pl-muted">{far
                  ? <>{access.unreachable.map((n) => `“${n}”`).join(' and ')} didn’t answer. If {access.unreachable.length > 1 ? 'they’re' : 'it’s'} on a drive that’s asleep or unplugged, connect it and try again. Your folders are still saved.</>
                  : <>Chrome asks again before this page can read your saved folders. You don’t need to choose them again.</>}</p>
                <ul className="pl-folders">
                  {access.states.map((x) => (
                    <li key={x.name} className={x.state}>
                      <I.Folder size={17} />
                      <span className="pl-grow">{x.name}{x.name === audioName ? <span className="pl-muted"> · audio</span> : null}</span>
                      <span className="pl-small">{x.state === 'granted' ? 'Allowed' : x.state === 'unavailable' ? 'Not reachable' : x.state === 'denied' ? 'Blocked' : 'Needs your OK'}</span>
                      {x.state === 'unavailable' && x.name !== audioName && <button className="pl-btn pl-small-btn" onClick={() => dropLayer(x.name)} title="Stop using this marker folder">Remove</button>}
                    </li>
                  ))}
                </ul>
                <div className="pl-setup-actions">
                  <button className="pl-btn pl-primary" onClick={reconnect} disabled={asking}>
                    <I.Folder size={18} /> {asking ? 'Waiting for Chrome…' : far ? 'Try again' : some && access.next ? `Allow “${access.next}” too` : 'Allow access'}
                  </button>
                  {canPickFolders && <button className="pl-btn" onClick={() => { setStatus('setup'); setError(null) }}>Choose a different folder</button>}
                </div>
                {access.states.some((x) => x.state === 'denied') && <p className="pl-warn">A folder is blocked for this site. Allow it again from the lock icon in the address bar → Site settings.</p>}
                <p className="pl-muted pl-small">Tip: in Chrome’s prompt choose “Allow on every visit”, and you won’t be asked again.</p>
              </>
            )
          })() : (
            <>
              <h2>Set up your library</h2>
              <p className="pl-muted">Your files stay on this computer. Nothing is uploaded.</p>
              <ol className="pl-steps">
                <li>
                  <div><strong>Audio folder</strong><span className="pl-muted"> — <code>001.mp3</code> … <code>114.mp3</code></span></div>
                  <button className="pl-btn pl-primary" disabled={!canPickFolders} onClick={chooseAudio}><I.Folder size={18} /> Choose audio folder</button>
                </li>
                <li>
                  <div><strong>Marker folders</strong><span className="pl-muted"> (optional, you can add them later) — <code>002.json</code> … exported from the splitter</span></div>
                </li>
              </ol>
              {!canPickFolders && <p className="pl-warn">This browser can’t open local folders. Use Chrome, or load from a URL below.</p>}
              <details className="pl-urls">
                <summary>Load from a URL instead (any static server)</summary>
                <input aria-label="Audio base URL" placeholder="Audio base URL, e.g. http://localhost:8000/alafasy" value={urlForm.audio} onChange={(e) => setUrlForm({ ...urlForm, audio: e.target.value })} />
                <input aria-label="Marker base URLs" placeholder="Marker base URL(s), space separated (optional)" value={urlForm.markers} onChange={(e) => setUrlForm({ ...urlForm, markers: e.target.value })} />
                <button className="pl-btn" onClick={useUrls}>Use these URLs</button>
              </details>
            </>
          )}
          {error && <p className="pl-error">{error}</p>}
        </div>
      </div>
    )
  }

  const total = duration || chunks[chunks.length - 1]?.end || null
  const chunkEnd = chunk ? (chunk.end ?? total) : null
  const chunkLen = chunk && chunkEnd != null ? chunkEnd - chunk.start : null
  const chunkPos = chunk ? Math.max(0, time - chunk.start) : 0
  const maxLen = Math.max(...chunks.map((c) => ((c.end ?? total) || 0) - c.start), 1)
  const layerName = lib?.layers[layer]?.name
  const multi = chunks.length > 1
  const actList = active && findList(active.pid)
  const actPos = actList ? actList.items.findIndex((x) => x.id === active.iid) : -1
  const item = active && u0?.kind === 'item' ? u0 : null      // playlist mode: the bar shows the whole item
  const barStart = abOn ? ab.a : item ? item.start : chunk?.start ?? 0
  const barLen = abOn ? ab.b - ab.a : item ? ((item.end ?? total) != null ? (item.end ?? total) - item.start : null) : chunkLen
  const barPos = abOn ? Math.max(0, time - ab.a) : item ? Math.max(0, time - item.start) : chunkPos
  const unitWord = item ? 'item' : UN[0].toLowerCase()
  const unitLine = multi ? `${UN[0]} ${ci + 1} of ${chunks.length}` : 'Whole surah'
  const openWords = opening(chunk)
  const repeatText = loop === 'off' ? 'Repeat' : `${loop === 'chunk' ? (item ? 'Item' : UN[0]) : loop === 'surah' ? 'Surah' : loop === 'list' ? 'Playlist' : loop === 'ab' ? 'A–B' : 'Range'}${repeat ? ` ×${repeat}` : ''}`
  const sleepText = sleepAt ? fmt((sleepAt - now) / 1000) : stopAfter === 'chunk' ? `End of ${unitWord}` : stopAfter === 'surah' ? 'End of surah' : 'Sleep'

  return (
    <div className="pl-shell pl-app">
      <Header embedded={embedded} libName={libName} layerName={layerName} onMenu={() => setDrawer(true)} onHelp={() => setDialog('help')} onLibrary={() => setDialog('library')} onStats={() => setDialog('stats')} />
      <div className="pl-layout">
        {drawer && <div className="pl-backdrop" onClick={() => setDrawer(false)} />}
        <aside className={`pl-side${drawer ? ' open' : ''}`} aria-label="Surahs and playlists">
          <div className="pl-tabs" role="tablist">
            {[['surahs', 'Surahs'], ['lists', 'Playlists']].map(([k, t]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t}</button>)}
          </div>
          {tab === 'lists' ? (
            <PlaylistPanel lists={allLists} openId={openList} setOpenId={setOpenList} active={active} playing={playing} lib={lib} durations={durations}
              onCreate={(name) => createList(name)} onEdit={editList} onDelete={deleteList} onRemoveItem={removeItem}
              onAdd={(it) => setAdding({ ...it, id: uid() })}
              onPlay={(pid, iid) => { if (playItem(pid, iid)) setDrawer(false); else if (!stepFrom(pid)) toast('None of its audio files are in your library', 'error') }} />
          ) : <>
          <div className="pl-searchbox">
            <I.Search size={16} />
            <input
              ref={searchRef}
              className="pl-search"
              aria-label="Search surahs or go to a verse"
              placeholder="Search surah, or 2:255"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { onSearchEnter(); setDrawer(false) } }}
            />
            <kbd className="pl-kbd-hint">/</kbd>
          </div>
          <div className="pl-surahs" ref={sideRef}>
            {results.map((s) => {
              const has = lib?.audio.has(s.n)
              const nm = markersOf(s.n)?.length
              return (
                <button key={s.n} className={`pl-surah${s.n === surah ? ' current' : ''}`} disabled={!has} aria-current={s.n === surah ? 'true' : undefined}
                  onClick={() => { go(s.n); setDrawer(false) }}>
                  <span className="pl-num">{s.n}</span>
                  <span className="pl-names">
                    <span className="pl-tr">{s.tr}</span>
                    <span className="pl-meta">{nm ? `${plural(nm + 1, UN)} · ` : ''}{durations[s.n] ? fmt(durations[s.n]) : `${s.ayas} verses`}</span>
                  </span>
                  <span className="pl-ar" lang="ar">{s.ar}</span>
                </button>
              )
            })}
            {!results.length && <p className="pl-muted pl-empty">No surah matches “{query}”.</p>}
          </div>
          </>}
        </aside>

        <main className="pl-main">
          <section className="pl-hero">
            <div className="pl-title">
              <div className="pl-title-text">
                <div className="pl-kicker">Surah {surah} · {info.en} · {info.ayas} verses</div>
                <h2>{info.tr}</h2>
              </div>
              <div className="pl-ar-big" lang="ar">{info.ar}</div>
            </div>
            <div className="pl-chunkline">
              <span className="pl-pill">{unitLine}</span>
              {chunk?.label && <span className="pl-verses">{chunk.label}</span>}
              {openWords && <span className="pl-opening" lang="ar" dir="rtl">{openWords}</span>}
              {chunkLen != null && <span className="pl-muted pl-tabular">{fmt(chunkPos)} / {fmt(chunkLen)}</span>}
              {ab?.surah !== surah && <button className="pl-btn pl-small-btn pl-ab-open" onClick={openAB} title="Repeat any stretch you highlight  A / B"><I.AB size={16} /> A–B loop</button>}
            </div>
            <Timeline chunks={chunks} total={total} time={time} ci={ci} range={loop === 'range' ? range : null} busy={busy}
              unitName={UN[0]} starts={opening} onSeek={(t) => A.current.seekTo(t)}
              wave={wave?.surah === surah ? wave : null}
              ab={ab?.surah === surah && ab.a != null ? { a: ab.a, b: ab.b, on: abOn } : null}
              onSelect={(a, b) => { const x = playAB({ a: snap(a), b: snap(b) }); toast(`Repeating ${fmtT(x.a)}–${fmtT(x.b)}`) }} />
            {ab?.surah === surah && (
              <LoopStrip ab={ab} on={abOn} time={time} total={total} wave={wave?.surah === surah ? wave : null}
                part={item ? { start: item.start, end: item.end ?? total } : chunk ? { start: chunk.start, end: chunk.end ?? total } : null}
                onCommit={commitAB} onSeek={(t) => A.current.seekTo(t)} onSetHere={(k) => (k === 'a' ? markA() : markB())}
                onToggle={() => { if (abOn) { changeLoop('off'); toast('A–B loop paused') } else playAB(ab) }}
                onShift={(d) => playAB(shiftAB(ab, d, durNow()))} onAdd={() => setAdding(abItem(surah, ab, layerName))} onClose={closeAB} />
            )}
            {error && <p className="pl-error" role="alert">{error}</p>}
          </section>

          <section className="pl-list" aria-label={multi ? UN[1] : 'Surah'}>
            <div className="pl-list-head">
              <h3>{multi ? plural(chunks.length, UN) : 'No markers for this surah'}</h3>
              {lib?.layers.length > 1 ? (
                <label className="pl-layer">Markers
                  <select value={layer} onChange={(e) => setLayer(+e.target.value)}>
                    {lib.layers.map((l, i) => <option key={i} value={i}>{l.name}</option>)}
                  </select>
                </label>
              ) : layerName ? <span className="pl-muted pl-small">{layerName}</span> : null}
              <span className="pl-grow" />
              {multi && loop === 'range' && range && !rangePick && (
                <span className="pl-rangechip">Repeating {UN[1]} {range.from + 1}–{range.to + 1}
                  <button aria-label="Stop repeating the range" onClick={() => { changeLoop('off'); toast('Repeat off') }}><I.X size={14} /></button>
                </span>
              )}
              {multi && !rangePick && (
                <button className="pl-btn pl-small-btn" onClick={() => setRangePick('start')} title="Repeat several in a row (or Shift-click a row)">
                  <I.Repeat size={16} /> Repeat a range
                </button>
              )}
              {!rangePick && (
                <button className="pl-btn pl-small-btn" title="Add to a playlist" onClick={() => (rangeOn ? addRows(range.from, range.to) : addRows(0, chunks.length - 1))}>
                  <I.Plus size={16} /> {rangeOn ? 'Add range' : 'Add surah'}
                </button>
              )}
            </div>
            {rangePick && (
              <div className="pl-hint" role="status">
                {rangePick === 'start' ? `Click the first ${UN[0].toLowerCase()} of the range.` : `First: ${UN[0].toLowerCase()} ${rangePick.from + 1}. Now click the last one.`}
                <button className="pl-btn pl-small-btn" onClick={() => setRangePick(null)}>Cancel</button>
              </div>
            )}
            <div className="pl-rows" ref={listRef}>
              {chunks.map((c, i) => {
                const end = c.end ?? total
                const len = end != null ? end - c.start : null
                const inRange = loop === 'range' && range && i >= range.from && i <= range.to
                const picked = rangePick?.from === i
                const lab = rowLabel(c, i)
                const words = opening(c)
                return (
                  <div key={i} className={`pl-chunk${i === ci ? ' current' : ''}${inRange ? ' range' : ''}${picked ? ' picked' : ''}${rangePick ? ' picking' : ''}`}>
                    <button className="pl-row" aria-current={i === ci ? 'true' : undefined} onClick={(e) => pickRow(i, e)}
                      aria-label={`${multi ? `${UN[0]} ${i + 1}, ` : ''}${lab}, starts at ${fmt(c.start)}, ${fmtDur(len)}`}>
                      <span className="pl-idx">{i === ci ? <I.Bars playing={playing} size={16} /> : i + 1}</span>
                      <span className="pl-clabel">{lab}</span>
                      <span className="pl-copen" lang="ar" dir="rtl">{words}</span>
                      <span className="pl-ctime">{fmt(c.start)}</span>
                      <span className="pl-clen">
                        <span className="pl-lenbar" style={{ width: len ? `${(len / maxLen) * 100}%` : 0 }} />
                        <span className="pl-lentxt">{fmtDur(len)}</span>
                      </span>
                    </button>
                    <div className="pl-rowact">
                      {i > 0 && (
                        <button className="pl-iconbtn sm" title="Hear the join: play from 3 s before this start" aria-label={`Play from 3 seconds before ${lab}`} onClick={() => hearJoin(i)}>
                          <I.Join size={17} />
                        </button>
                      )}
                      <button className={`pl-iconbtn sm${loop === 'chunk' && !item && i === ci ? ' on' : ''}`} title={`Repeat ${lab}`} aria-label={`Repeat ${lab}`} aria-pressed={loop === 'chunk' && !item && i === ci} onClick={() => loopThis(i)}>
                        <I.Repeat1 size={17} />
                      </button>
                      <button className="pl-iconbtn sm" title="Add to playlist" aria-label={`Add ${lab} to a playlist`} onClick={() => addRows(i, i)}>
                        <I.Plus size={17} />
                      </button>
                    </div>
                    {i === ci && chunkLen ? <div className="pl-row-progress" style={{ width: `${Math.min(100, (chunkPos / chunkLen) * 100)}%` }} /> : null}
                  </div>
                )
              })}
            </div>
          </section>
        </main>
      </div>

      <footer className="pl-bar" aria-label="Player">
        <Scrubber start={barStart} len={barLen} pos={barPos} label={`Position in ${abOn ? 'loop' : item || multi ? unitWord : 'surah'}`} onSeek={(t) => A.current.seekTo(t)} />
        <div className="pl-bar-inner">
          <div className="pl-np">
            <div className="pl-np-title">{info.tr}<span className="pl-np-ar" lang="ar">{info.ar}</span></div>
            <div className="pl-np-sub">{abOn ? `A–B loop · ${fmtT(ab.a)}–${fmtT(ab.b)}` : item ? `${actList?.name ?? 'Playlist'}${actPos >= 0 ? ` · ${actPos + 1} of ${actList.items.length} · ${actList.items[actPos].label}` : ''}` : `${multi ? `${unitLine} · ` : ''}${chunk?.label || 'Whole surah'}`}{barLen != null && <span className="pl-np-clock"> · {fmt(barPos)} / {fmt(barLen)}</span>}</div>
          </div>
          <div className="pl-transport">
            <button className="pl-iconbtn pl-wide-only" aria-label="Previous surah" title="Previous surah  [" onClick={() => A.current.prevSurah()}><I.SkipBack size={18} /></button>
            <button className="pl-iconbtn" aria-label={`Previous ${unitWord}`} title={`Previous ${unitWord}  ↑`} onClick={() => A.current.prevChunk()}><I.PrevUnit /></button>
            <button className="pl-iconbtn pl-wide-only" aria-label="Back 5 seconds" title="Back 5 s  ←  (Shift: 30 s)" onClick={() => A.current.seekBy(-5)}><I.Back5 /></button>
            <button className={`pl-play${busy ? ' busy' : ''}`} aria-label={playing ? 'Pause' : 'Play'} title="Play / pause  Space" onClick={() => A.current.toggle()}>
              {playing ? <I.Pause size={22} /> : <I.Play size={22} />}
            </button>
            <button className="pl-iconbtn pl-wide-only" aria-label="Forward 5 seconds" title="Forward 5 s  →  (Shift: 30 s)" onClick={() => A.current.seekBy(5)}><I.Fwd5 /></button>
            <button className="pl-iconbtn" aria-label={`Next ${unitWord}`} title={`Next ${unitWord}  ↓`} onClick={() => A.current.nextChunk()}><I.NextUnit /></button>
            <button className="pl-iconbtn pl-wide-only" aria-label="Next surah" title="Next surah  ]" onClick={() => A.current.nextSurah()}><I.SkipFwd size={18} /></button>
          </div>
          <div className="pl-np-time pl-tabular">{fmt(barPos)}<span> / {fmt(barLen)}</span></div>
          <div className="pl-opts">
            <Popover label="Repeat" icon={loop === 'chunk' ? <I.Repeat1 size={18} /> : <I.Repeat size={18} />} text={repeatText} active={loop !== 'off'} className="pl-pop-repeat">
              <Choice title="Repeat" value={loop} onChange={(k) => (k === 'ab' ? openAB() : changeLoop(k))}
                options={item ? [['off', 'Off'], ['chunk', 'This item'], ['list', 'This playlist'], ['ab', 'A–B']] : [['off', 'Off'], ['chunk', `This ${UN[0].toLowerCase()}`], ['surah', 'This surah'], ...(multi ? [['range', 'Range']] : []), ['ab', 'A–B']]} />
              {loop !== 'off' && <Choice title="How many times" value={repeat} onChange={setRepeat} options={REPEATS.map((r) => [r, r ? `×${r}` : '∞'])} />}
              {loop !== 'off' && <Choice title="Pause between" value={gap} onChange={setGap} options={GAPS.map((g) => [g, g ? `${g} s` : 'None'])} />}
              {loop !== 'off' && repeat > 0 && <p className="pl-panel-note">{loop === 'list' ? `The playlist stops after ×${repeat}.` : loop === 'ab' ? `The A–B loop stops after ×${repeat}.` : <>After ×{repeat}, it moves on to the next {loop === 'surah' ? 'surah' : loop === 'range' ? 'item — the range stops' : unitWord}.</>}</p>}
              {loop === 'range' && range && multi && (
                <div className="pl-range">
                  <select aria-label="Range start" value={range.from} onChange={(e) => { const f = +e.target.value; changeRange({ from: f, to: Math.max(f, range.to) }) }}>
                    {chunks.map((c, i) => <option key={i} value={i}>{i + 1}. {rowLabel(c, i)}</option>)}
                  </select>
                  <span>to</span>
                  <select aria-label="Range end" value={range.to} onChange={(e) => { const t = +e.target.value; changeRange({ from: Math.min(range.from, t), to: t }) }}>
                    {chunks.map((c, i) => <option key={i} value={i}>{i + 1}. {rowLabel(c, i)}</option>)}
                  </select>
                </div>
              )}
            </Popover>
            <Popover label="Speed" icon={<I.Gauge size={18} />} text={speed === 1 ? '1×' : `${speed}×`} active={speed !== 1}>
              {(close) => <Choice title="Speed" value={speed} onChange={(v) => { setSpeed(v); close() }} options={SPEEDS.map((v) => [v, `${v}×`])} />}
            </Popover>
            <Popover label="Sleep timer" icon={<I.Moon size={18} />} text={sleepText} active={!!sleepAt || stopAfter !== 'never'} align="end">
              {(close) => (
                <Choice title="Stop playing" value={sleepAt ? 'timer' : stopAfter}
                  onChange={(v) => {
                    if (typeof v === 'number') { setSleepAt(Date.now() + v * 60000); if (stopAfter !== 'never') changeStop('never'); toast(`Stopping in ${v} min`) }
                    else { setSleepAt(null); changeStop(v); if (v !== 'never') toast(v === 'chunk' ? `Stopping at the end of this ${unitWord}` : 'Stopping at the end of this surah') }
                    close()
                  }}
                  options={[['never', 'Off'], ['chunk', `End of this ${unitWord}`], ...(item ? [] : [['surah', 'End of this surah']]), ...SLEEP.map((m) => [m, `${m} min`])]} />
              )}
            </Popover>
          </div>
        </div>
      </footer>

      <Dialog open={dialog === 'help'} onClose={() => setDialog(null)} title="Keyboard shortcuts">
        <div className="pl-keys">
          {[
            ['Space', 'Play / pause'], ['← →', 'Back / forward 5 s'], ['Shift ← →', 'Back / forward 30 s'],
            ['↑ ↓', `Previous / next ${UN[0].toLowerCase()}`], ['[ ]', 'Previous / next surah'], ['L', `Repeat this ${UN[0].toLowerCase()} on / off`],
            ['Shift-click', 'Repeat a range of rows'], ['- =', 'Slower / faster'], ['/', 'Search surahs or verses (2:255)'], ['S', 'Show surah list (small screens)'],
            ['A', 'A–B loop: mark the start'], ['B', 'A–B loop: mark the end and repeat'], ['Shift-drag', 'Highlight part of the timeline to repeat'],
            ['P', `Add this ${UN[0].toLowerCase()} to a playlist`], ['T', 'Listening stats'], ['?', 'This help'], ['Media keys', `Play / pause, previous / next ${UN[0].toLowerCase()}`],
          ].map(([k, t]) => (
            <div key={k} className="pl-keyrow"><span>{(/^[A-Z][a-z]+[- ][a-z]+$/.test(k) ? [k] : k.split(' ')).map((x, j) => <kbd key={j}>{x}</kbd>)}</span><span>{t}</span></div>
          ))}
        </div>
      </Dialog>

      <Dialog open={dialog === 'library'} onClose={() => setDialog(null)} title="Library">
        <div className="pl-libsec">
          <h3>Audio</h3>
          <div className="pl-librow">
            <I.Folder size={18} /><span className="pl-grow">{cfg?.audio?.kind === 'dir' ? cfg.audio.handle.name : cfg?.audio?.base}</span>
            {canPickFolders && <button className="pl-btn" onClick={chooseAudio}>Change</button>}
          </div>
        </div>
        <div className="pl-libsec">
          <h3>Marker folders</h3>
          {cfg?.layers?.length ? cfg.layers.map((l, i) => (
            <div key={i} className="pl-librow">
              <I.Folder size={18} /><span className="pl-grow">{l.name}{i === layer ? <span className="pl-muted"> · in use</span> : null}</span>
              <button className="pl-btn" onClick={() => removeLayer(i)}>Remove</button>
            </div>
          )) : <p className="pl-muted">None yet. Every surah plays as one piece.</p>}
          {canPickFolders && <button className="pl-btn" onClick={addLayer}>Add marker folder</button>}
        </div>
      </Dialog>

      <Dialog open={dialog === 'stats'} onClose={() => setDialog(null)} title="Listening stats">
        <Suspense fallback={<div className="pl-spinner" aria-label="Loading" />}>
          <StatsPanel flush={flushStats} onPlay={playPart} canPlay={(n) => !!lib?.audio.has(n)} onClear={() => { tracker.reset(); clearStats(); setStatsVer((v) => v + 1) }} />
        </Suspense>
      </Dialog>

      <Dialog open={!!adding} onClose={() => setAdding(null)} title="Add to playlist">
        {adding && <>
          <p><strong>{SURAHS[adding.surah - 1].tr}</strong> <span className="pl-muted">{adding.label}</span></p>
          <AddTo lists={lists}
            onAdd={(id) => { editList(id, (l) => ({ ...l, items: [...l.items, adding] })); setAdding(null); toast(`Added to “${lists.find((l) => l.id === id).name}”`) }}
            onCreate={(name) => { setOpenList(createList(name, [adding])); setAdding(null); toast(`Created “${name.trim()}”`) }} />
        </>}
      </Dialog>

      {toastNode}
    </div>
  )
}

function Header({ embedded, libName, layerName, onMenu, onHelp, onLibrary, onStats }) {
  return (
    <header className="pl-header">
      {onMenu && <button className="pl-iconbtn pl-menu" aria-label="Surah list" onClick={onMenu}><I.List /></button>}
      <div className="pl-brand">
        <I.Logo />
        <div>
          <h1>Recitation Player</h1>
          {libName && <div className="pl-sub">{libName}{layerName ? ` · ${layerName}` : ''}</div>}
        </div>
      </div>
      <div className="pl-header-actions">
        {onStats && <button className="pl-iconbtn" aria-label="Listening stats" title="Listening stats  T" onClick={onStats}><I.Stats /></button>}
        {onHelp && <button className="pl-iconbtn" aria-label="Keyboard shortcuts" title="Keyboard shortcuts  ?" onClick={onHelp}><I.Keyboard /></button>}
        {onLibrary && <button className="pl-iconbtn" aria-label="Library settings" title="Library" onClick={onLibrary}><I.Settings /></button>}
        {!embedded && <a href="/" className="pl-link">Splitter</a>}
      </div>
    </header>
  )
}
