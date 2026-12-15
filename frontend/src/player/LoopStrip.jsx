import { useRef, useState } from 'react'
import { Wave } from './ui'
import { fmtT, stripView, MIN_LOOP } from './abloop'
import { BUCKETS_PER_SEC } from './waveform'
import * as I from './icons'

const NUDGE = 0.25
const GRAB = 12   // px either side of an edge that picks it up

// Zoomed close-up for the A–B loop. Drag across it to highlight a stretch; drag an edge to adjust it, the middle to
// move it. A tap seeks. Nothing reloads until the pointer is released (onCommit), and the window stays still meanwhile.
export default function LoopStrip({ ab, on, time, total, wave, part, onCommit, onSeek, onSetHere, onToggle, onShift, onAdd, onClose }) {
  const ref = useRef(null)
  const [frozen, setFrozen] = useState(null)   // view held still during a drag
  const [draft, setDraft] = useState(null)     // { a, b } while dragging
  const [hover, setHover] = useState(null)     // { x, t, w }
  const G = useRef(null)                       // gesture: { mode, x0, t0, moved }
  const D = useRef(null)
  const has = ab.a != null, full = has && ab.b != null
  const view = frozen ?? stripView(ab, part, time, total)
  const span = Math.max(0.1, view[1] - view[0])
  const pct = (t) => ((t - view[0]) / span) * 100
  const at = (e) => {
    const r = ref.current.getBoundingClientRect()
    const x = Math.min(Math.max(e.clientX - r.left, 0), r.width)
    return { x, t: view[0] + (r.width ? (x / r.width) * span : 0), w: r.width }
  }
  const put = (d) => { D.current = d; setDraft(d) }

  const down = (e) => {
    if (e.button > 0 || !total) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const h = at(e), px = (t) => (t == null ? Infinity : Math.abs(((t - view[0]) / span) * h.w - h.x))
    let mode = 'tap'
    if (has && px(ab.a) <= GRAB) mode = 'a'
    if (full && px(ab.b) <= GRAB && px(ab.b) < px(ab.a)) mode = 'b'
    if (mode === 'tap' && full && h.t > ab.a && h.t < ab.b) mode = 'inside'
    G.current = { mode, x0: h.x, t0: h.t, moved: false }
    setFrozen(view)
  }
  const move = (e) => {
    const h = at(e)
    setHover(h)
    const g = G.current
    if (!g || (!g.moved && Math.abs(h.x - g.x0) < 4)) return
    g.moved = true
    const top = total ?? Infinity
    if (g.mode === 'a') put({ a: full ? Math.min(h.t, ab.b - MIN_LOOP) : h.t, b: ab.b })
    else if (g.mode === 'b') put({ a: ab.a, b: Math.max(h.t, ab.a + MIN_LOOP) })
    else if (g.mode === 'inside') {
      const d = Math.min(Math.max(h.t - g.t0, -ab.a), top - ab.b)
      put({ a: ab.a + d, b: ab.b + d })
    } else put({ a: Math.min(g.t0, h.t), b: Math.max(g.t0, h.t) })
  }
  const up = (e) => {
    const g = G.current, d = D.current
    G.current = null; put(null); setFrozen(null)
    if (e.pointerType !== 'mouse') setHover(null)
    if (!g) return
    if (!g.moved) return onSeek(g.mode === 'a' ? ab.a : g.mode === 'b' ? Math.max(ab.a, ab.b - 2.5) : g.t0)
    if (d) onCommit(d, g.mode === 'tap' ? 'select' : g.mode === 'inside' ? 'move' : g.mode)
  }
  const cancel = () => { G.current = null; put(null); setFrozen(null); setHover(null) }

  const show = draft ?? ab
  const nudge = (k, d) => onCommit(k === 'a' ? { a: ab.a + d, b: ab.b } : { a: ab.a, b: ab.b + d }, k)
  const point = (k, label) => {
    const v = ab[k]
    if (v == null) {
      return (
        <span className="pl-ab-pt">
          <button className="pl-btn pl-small-btn" onClick={() => onSetHere(k)} disabled={k === 'b' && !has} title={`Set ${label} at the play head  ${label}`}>Set {label}</button>
        </span>
      )
    }
    return (
      <span className="pl-ab-pt">
        <span className="pl-ab-letter" aria-hidden="true">{label}</span>
        <button className="pl-iconbtn xs" aria-label={`Move ${label} back ${NUDGE} s`} title={`${label} −${NUDGE} s`} onClick={() => nudge(k, -NUDGE)} disabled={!full && k === 'b'}><I.Back size={14} /></button>
        <button className="pl-ab-time pl-tabular" aria-label={`${label} at ${fmtT(v)}, play from here`} title={`Play from ${label}`} onClick={() => onSeek(k === 'a' ? v : Math.max(ab.a, v - 2.5))}>{fmtT(show[k] ?? v)}</button>
        <button className="pl-iconbtn xs" aria-label={`Move ${label} forward ${NUDGE} s`} title={`${label} +${NUDGE} s`} onClick={() => nudge(k, NUDGE)}><I.Fwd size={14} /></button>
      </span>
    )
  }
  const len = show.a != null && show.b != null ? show.b - show.a : null
  const hint = !has ? 'Drag across the wave to choose the part to repeat, or press A at its start and B at its end while listening.'
    : !full ? 'A is set. Press B, or Set B, where the part ends.'
      : 'Drag the edges to adjust, the middle to move it, or elsewhere for a new part.'
  const env = wave?.env
  const shade = show.a != null && show.b != null

  return (
    <div className={`pl-ab${on ? ' on' : ''}`} role="group" aria-label="A–B loop">
      <div className="pl-ab-head">
        <strong className="pl-ab-title"><I.AB size={18} /> A–B loop</strong>
        {point('a', 'A')}
        {point('b', 'B')}
        {len != null && <span className="pl-muted pl-small pl-tabular">{len.toFixed(1)} s</span>}
        <span className="pl-grow" />
        {full && <>
          <button className="pl-iconbtn sm" aria-label="Previous stretch of the same length" title="Previous stretch (same length)" onClick={() => onShift(-1)} disabled={ab.a <= 0.05}><I.Back size={17} /></button>
          <button className="pl-iconbtn sm" aria-label="Next stretch of the same length" title="Next stretch (same length)" onClick={() => onShift(1)} disabled={total != null && ab.b >= total - 0.05}><I.Fwd size={17} /></button>
          <button className={`pl-btn pl-small-btn${on ? ' on' : ''}`} aria-pressed={on} onClick={onToggle} title={on ? 'Stop repeating (keep A and B)' : 'Repeat from A to B'}>
            <I.Repeat size={16} /> {on ? 'Repeating' : 'Repeat'}
          </button>
          <button className="pl-iconbtn sm" aria-label="Add this loop to a playlist" title="Add to playlist" onClick={onAdd}><I.Plus size={17} /></button>
        </>}
        <button className="pl-iconbtn sm" aria-label="Close the A–B loop" title="Clear A–B" onClick={onClose}><I.X size={17} /></button>
      </div>
      <div ref={ref} className={`pl-ab-track${env ? ' has-wave' : ''}`}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
        onPointerLeave={() => { if (!G.current) setHover(null) }}>
        {env && total ? <Wave env={env} upTo={wave.upTo} total={total} view={view} bps={BUCKETS_PER_SEC}
          from={shade ? show.a : view[0]} to={shade ? show.b : view[0]} past={view[0]} /> : <div className="pl-ab-base" />}
        {shade && <div className={`pl-ab-zone${draft ? ' drafting' : ''}`} style={{ left: `${pct(show.a)}%`, width: `${pct(show.b) - pct(show.a)}%` }} />}
        {show.a != null && <div className="pl-ab-edge a" style={{ left: `${pct(show.a)}%` }}><span>A</span></div>}
        {show.b != null && <div className="pl-ab-edge b" style={{ left: `${pct(show.b)}%` }}><span>B</span></div>}
        {time >= view[0] && time <= view[1] && <div className="pl-ab-head-line" style={{ left: `${pct(time)}%` }} />}
        {hover && <div className="pl-bar-tip" style={{ left: Math.min(Math.max(hover.x, 30), hover.w - 30) }}>{fmtT(hover.t)}</div>}
      </div>
      <div className="pl-ab-foot">
        <span className="pl-muted pl-small">{hint}</span>
        <span className="pl-muted pl-small pl-tabular">{fmtT(view[0])} – {fmtT(view[1])}</span>
      </div>
    </div>
  )
}
