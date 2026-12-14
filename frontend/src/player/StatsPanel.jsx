import { useEffect, useState } from 'react'
import { Choice, fmt } from './ui'
import { SURAHS } from './library'
import { loadStats, summary, dur } from './stats'
import * as I from './icons'

const dayName = (d, period) => (period === 365
  ? d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }))

// a round axis top just above the longest bar, in minutes or hours
function niceTop(sec) {
  const steps = [60, 120, 300, 600, 1200, 1800, 3600, 7200, 10800, 14400, 21600, 28800, 43200, 86400]
  const hit = steps.find((s) => s >= sec)
  return hit || Math.ceil(sec / 36000) * 36000
}

function Bars({ bars, period }) {
  const [on, setOn] = useState(null)
  const top = niceTop(Math.max(...bars.map((b) => b.t), 1))
  const every = period === 30 ? 7 : 1
  const tick = (d) => (period === 365 ? d.toLocaleDateString(undefined, { month: 'short' }) : period === 7 ? d.toLocaleDateString(undefined, { weekday: 'short' }) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }))
  return (
    <div className="pl-chart">
      <div className="pl-chart-y" aria-hidden="true"><span>{dur(top)}</span><span>{dur(top / 2)}</span><span>0</span></div>
      <div className="pl-chart-plot" role="list" aria-label={period === 365 ? 'Listening time per month' : 'Listening time per day'} onPointerLeave={() => setOn(null)}>
        {bars.map((b, i) => (
          <div key={b.key} className="pl-chart-slot" role="listitem" tabIndex={0} aria-label={`${dayName(b.date, period)}: ${dur(b.t)}`}
            onPointerEnter={() => setOn(i)} onFocus={() => setOn(i)} onBlur={() => setOn(null)}>
            {b.t > 0 && <div className="pl-chart-bar" style={{ height: `max(2px, ${(b.t / top) * 100}%)` }} />}
            {(bars.length - 1 - i) % every === 0 && <span className="pl-chart-x" aria-hidden="true">{tick(b.date)}</span>}
          </div>
        ))}
        {on != null && (
          <div className="pl-chart-tip" style={{ left: `clamp(60px, ${((on + 0.5) / bars.length) * 100}%, calc(100% - 60px))` }}>
            <strong>{dur(bars[on].t)}</strong><span>{dayName(bars[on].date, period)}</span>
          </div>
        )}
      </div>
    </div>
  )
}

export default function Stats({ flush, onPlay, onClear, canPlay }) {
  const [period, setPeriod] = useState(7)
  const [data, setData] = useState(() => { flush(); return loadStats() })
  const [asking, setAsking] = useState(false)
  const [more, setMore] = useState(false)
  useEffect(() => {
    const id = setInterval(() => { flush(); setData(loadStats()) }, 2000)
    return () => clearInterval(id)
  }, [flush])
  const s = summary(data, period)

  if (!s.all) {
    return <p className="pl-muted">Nothing yet. Start listening and your time, streak and most repeated parts show up here.</p>
  }
  const tiles = [
    ['Today', dur(s.today), null],
    ['Streak', `${s.current} ${s.current === 1 ? 'day' : 'days'}`, `Best: ${s.best}`],
    ['All time', dur(s.all), null],
  ]
  const surahs = more ? s.surahs : s.surahs.slice(0, 5)
  const longest = s.surahs[0]?.t || 1
  return (
    <>
      <div className="pl-tiles">
        {tiles.map(([l, v, sub]) => <div key={l} className="pl-tile"><span>{l}</span><strong>{v}</strong>{sub && <small>{sub}</small>}</div>)}
      </div>

      <Choice title="Period" value={period} onChange={(p) => { setPeriod(p); setMore(false) }} options={[[7, '7 days'], [30, '30 days'], [365, '12 months']]} />
      <div className="pl-libsec">
        <h3>Listening time</h3>
        <p className="pl-stat-line"><strong>{dur(s.time)}</strong> on {s.active} {s.active === 1 ? 'day' : 'days'} · {s.finished} {s.finished === 1 ? 'part' : 'parts'} finished</p>
        <Bars bars={s.bars} period={period} />
      </div>

      <div className="pl-libsec">
        <h3>Most listened surahs</h3>
        {!surahs.length && <p className="pl-muted">Nothing in this period.</p>}
        {surahs.map((x) => (
          <div key={x.s} className="pl-rank">
            <span className="pl-rank-name">{SURAHS[x.s - 1].tr}</span>
            <span className="pl-rank-track"><span style={{ width: `${Math.max(1, (x.t / longest) * 100)}%` }} /></span>
            <span className="pl-rank-val">{dur(x.t)}</span>
          </div>
        ))}
        {s.surahs.length > 5 && <button className="pl-btn pl-small-btn" onClick={() => setMore((m) => !m)}>{more ? 'Show less' : `Show all ${s.surahs.length}`}</button>}
      </div>

      {s.parts.length > 0 && (
        <div className="pl-libsec">
          <h3>Most repeated, all time</h3>
          {s.parts.slice(0, 8).map((p) => (
            <button key={p.key} className="pl-rep" disabled={!canPlay(p.s)} title="Play it" onClick={() => onPlay(p)}>
              <I.Play size={14} />
              <span className="pl-grow">{SURAHS[p.s - 1].tr} <span className="pl-muted">{p.l || `part at ${fmt(p.at)}`}</span></span>
              <span className="pl-tabular">×{p.n}</span>
            </button>
          ))}
        </div>
      )}

      <div className="pl-stat-foot">
        <p className="pl-muted pl-small">Counts time the audio really played; skipping doesn’t count. A part is finished when you heard at least 90% of it through to its end. A streak day needs one minute. Saved only in this browser.</p>
        {asking ? (
          <span className="pl-confirm">Delete all stats? <button className="pl-btn pl-small-btn pl-danger" onClick={() => { onClear(); setData(loadStats()); setAsking(false) }}>Delete</button>
            <button className="pl-btn pl-small-btn" onClick={() => setAsking(false)}>Cancel</button></span>
        ) : <button className="pl-btn pl-small-btn" onClick={() => setAsking(true)}>Clear stats</button>}
      </div>
    </>
  )
}
