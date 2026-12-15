import { useRef, useState } from 'react'
import { Wave } from './ui'
import { fmtT, stripView, MIN_LOOP } from './abloop'
import { BUCKETS_PER_SEC } from './waveform'
import * as I from './icons'

const NUDGE = 0.25
const GRAB = { mouse: 10, pen: 14, touch: 22 }   // px either side of an edge that picks it up
const lenText = (x) => (x < 60 ? `${x.toFixed(1)} s` : fmtT(x))

// Zoomed close-up for the A–B loop. Drag across it to highlight a stretch; drag an edge to adjust it, the middle to
// move it. A tap seeks. Nothing reloads until the pointer is released (onCommit), and the window stays still meanwhile.
export default function LoopStrip({ ab, on, time, total, wave, part, onCommit, onSeek, onSetHere, onToggle, onShift, onAdd, onClose }) {
  const ref = useRef(null)
  const [frozen, setFrozen] = useState(null)   // view held still during a drag
  const [draft, setDraft] = useState(null)     // { a, b } while dragging
  const [hover, setHover] = useState(null)     // { x, t, w }
  const [over, setOver] = useState('tap')      // what a press here would do, for the cursor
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

  const modeAt = (h, type) => {
    const px = (t) => (t == null ? Infinity : Math.abs(((t - view[0]) / span) * h.w - h.x)), grab = GRAB[type] ?? GRAB.mouse
    let mode = 'tap'
    if (has && px(ab.a) <= grab) mode = 'a'
    if (full && px(ab.b) <= grab && px(ab.b) < px(ab.a)) mode = 'b'
    if (mode === 'tap' && full && h.t > ab.a && h.t < ab.b) mode = 'inside'
    return mode
  }
  const down = (e) => {
    if (e.button > 0 || !total) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const h = at(e), mode = modeAt(h, e.pointerType)
    G.current = { mode, x0: h.x, t0: h.t, moved: false }
    setOver(mode)
    setFrozen(view)
  }
  const move = (e) => {
    const h = at(e)
    setHover(h)
    const g = G.current
    if (!g) setOver(modeAt(h, e.pointerType))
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
      : !on && (time < ab.a - 0.05 || time > ab.b + 0.05) ? 'Paused while you listen elsewhere. Press Repeat to go back to it, or A to start a new one.'
        : 'Drag the edges to adjust, the middle to move it, or elsewhere for a new part.'
  const env = wave?.env
  const shade = show.a != null && show.b != null

  return (
    <div className={`pl-ab${on ? ' on' : ''}${draft ? ' drafting' : ''}`} role="group" aria-label="A–B loop">
      <div className="pl-ab-head">
        <strong className="pl-ab-title"><I.AB size={18} /> <span>A–B loop</span></strong>
        {point('a', 'A')}
        {point('b', 'B')}
        {len != null && <span className="pl-ab-len pl-muted pl-small pl-tabular">{lenText(len)}</span>}
        <span className="pl-grow" />
        {full && <>
          <span className="pl-ab-shift">
            <button className="pl-iconbtn sm" aria-label="Previous stretch of the same length" title="Loop the stretch before this one (same length)" onClick={() => onShift(-1)} disabled={ab.a <= 0.05}><I.PrevUnit size={17} /></button>
            <button className="pl-iconbtn sm" aria-label="Next stretch of the same length" title="Loop the stretch after this one (same length)" onClick={() => onShift(1)} disabled={total != null && ab.b >= total - 0.05}><I.NextUnit size={17} /></button>
          </span>
          <button className={`pl-btn pl-small-btn${on ? ' on' : ''}`} aria-pressed={on} onClick={onToggle} title={on ? 'Stop repeating (keep A and B)' : 'Repeat from A to B'}>
            <I.Repeat size={16} /> {on ? 'Repeating' : 'Repeat'}
          </button>
          <button className="pl-iconbtn sm" aria-label="Add this loop to a playlist" title="Add to playlist" onClick={onAdd}><I.Plus size={17} /></button>
        </>}
        <button className="pl-iconbtn sm" aria-label="Close the A–B loop" title="Clear A–B" onClick={onClose}><I.X size={17} /></button>
      </div>
      <div ref={ref} className={`pl-ab-track${env ? ' has-wave' : ''} over-${G.current ? G.current.mode : over}`}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
        onPointerLeave={() => { if (!G.current) setHover(null) }}>
        {env && total ? <Wave env={env} upTo={wave.upTo} total={total} view={view} bps={BUCKETS_PER_SEC}
          from={shade && (on || draft) ? show.a : view[0]} to={shade && (on || draft) ? show.b : view[0]} past={view[0]} /> : <div className="pl-ab-base" />}
        {shade && <div className={`pl-ab-zone${draft ? ' drafting' : ''}`} style={{ left: `${pct(show.a)}%`, width: `${pct(show.b) - pct(show.a)}%` }} />}
        {show.a != null && <div className="pl-ab-edge a" style={{ left: `${pct(show.a)}%` }}><span>A</span></div>}
        {show.b != null && <div className="pl-ab-edge b" style={{ left: `${pct(show.b)}%` }}><span>B</span></div>}
        {time >= view[0] && time <= view[1] && <div className="pl-ab-head-line" style={{ left: `${pct(time)}%` }} />}
        {hover && <div className="pl-bar-tip" style={{ left: Math.min(Math.max(hover.x, 30), hover.w - 30) }}>{draft ? `${fmtT(draft.a)} – ${fmtT(draft.b)} · ${lenText(draft.b - draft.a)}` : fmtT(hover.t)}</div>}
      </div>
      <div className="pl-ab-foot">
        <span className="pl-muted pl-small">{hint}</span>
        <span className="pl-ab-view pl-muted pl-small pl-tabular" title="Shown above">{fmtT(view[0])} – {fmtT(view[1])}</span>
      </div>
    </div>
  )
}
