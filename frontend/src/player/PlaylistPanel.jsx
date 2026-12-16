import { useState } from 'react'
import { SURAHS } from './library'
import { resolveItem, itemLength, move } from './playlists'
import { fmt, fmtDur } from './ui'
import * as I from './icons'

const count = (n) => `${n} ${n === 1 ? 'item' : 'items'}`

// Sidebar tab: all playlists, or the one that is open.
// active = { pid, iid } of the item being played. onEdit(id, fn) replaces a list with fn(list).
const ABOUT = {
  recent: ['The last 10 parts you listened to, newest first.', 'Parts you listen to show up here.'],
  top: ['The 50 parts you finished most often.', 'Parts you listen to the end show up here, most played first.'],
}

// lists: automatic lists first ({ auto: 'recent' | 'top' }, read-only), then yours.
export default function Playlists({ lists, openId, setOpenId, active, playing, lib, durations, onCreate, onEdit, onDelete, onRemoveItem, onPlay, onAdd }) {
  const [name, setName] = useState('')
  const [asking, setAsking] = useState(false)
  const [drag, setDrag] = useState(null)   // { from, over }
  const list = lists.find((l) => l.id === openId)
  const len = (it) => itemLength(resolveItem(it, lib?.layers), durations[it.surah])
  const total = (l) => l.items.reduce((a, it) => a + (len(it) || 0), 0)

  const row = (l) => (
    <div key={l.id} className={`pl-listrow${l.auto ? ' auto' : ''}${active?.pid === l.id ? ' current' : ''}`}>
      <button className="pl-listopen" onClick={() => setOpenId(l.id)}>
        <span className="pl-tr">{l.auto === 'recent' ? <I.Clock size={14} /> : l.auto === 'top' ? <I.Stats size={14} /> : null}{l.name}</span>
        <span className="pl-meta">{count(l.items.length)}{total(l) ? ` · ${fmt(total(l))}` : ''}</span>
      </button>
      <button className="pl-iconbtn sm" aria-label={`Play ${l.name}`} title="Play" disabled={!l.items.length} onClick={() => onPlay(l.id, l.items[0].id)}><I.Play size={16} /></button>
    </div>
  )
  const mine = lists.filter((l) => !l.auto)

  if (!list) {
    return (
      <div className="pl-lists">
        {lists.filter((l) => l.auto).map(row)}
        <div className="pl-listsep">Your playlists</div>
        <form className="pl-newlist" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return; setOpenId(onCreate(name)); setName('') }}>
          <input aria-label="New playlist name" placeholder="New playlist name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <button className="pl-btn pl-small-btn" disabled={!name.trim()}>Create</button>
        </form>
        {!mine.length && <p className="pl-muted pl-empty">No playlists yet. Name one above, or press the + on any row to start one.</p>}
        {mine.map(row)}
      </div>
    )
  }

  const shift = (from, to) => { if (to >= 0 && to < list.items.length && to !== from) onEdit(list.id, (l) => ({ ...l, items: move(l.items, from, to) })) }
  const drop = () => { if (drag?.over != null) shift(drag.from, drag.over); setDrag(null) }
  return (
    <div className="pl-lists">
      <div className="pl-listhead">
        <button className="pl-iconbtn sm" aria-label="All playlists" title="All playlists" onClick={() => { setOpenId(null); setAsking(false) }}><I.Back size={18} /></button>
        {list.auto ? <h3 className="pl-listname auto">{list.name}</h3> : <input key={list.id} className="pl-listname" aria-label="Playlist name" defaultValue={list.name} maxLength={60}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
          onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== list.name) onEdit(list.id, (l) => ({ ...l, name: v })); else e.target.value = list.name }} />}
      </div>
      {list.auto && <p className="pl-muted pl-small pl-listabout">{ABOUT[list.auto][0]}{active?.pid === list.id ? ' Order kept while it plays.' : ''}</p>}
      <div className="pl-listbar">
        <button className="pl-btn pl-primary pl-small-btn" disabled={!list.items.length} onClick={() => onPlay(list.id, list.items[0].id)}><I.Play size={14} /> Play</button>
        <span className="pl-muted pl-small pl-grow">{count(list.items.length)}{total(list) ? ` · ${fmt(total(list))}` : ''}</span>
        {list.auto ? null : asking
          ? <><button className="pl-btn pl-small-btn pl-danger" onClick={() => { onDelete(list.id); setOpenId(null); setAsking(false) }}>Delete</button><button className="pl-btn pl-small-btn" onClick={() => setAsking(false)}>Keep</button></>
          : <button className="pl-iconbtn sm" aria-label="Delete playlist" title="Delete playlist" onClick={() => setAsking(true)}><I.Trash size={16} /></button>}
      </div>
      {!list.items.length && <p className="pl-muted pl-empty">{list.auto ? ABOUT[list.auto][1] : 'Empty. Press the + on any row to add it here.'}</p>}
      <ol className="pl-items">
        {list.items.map((it, i) => {
          const has = lib?.audio.has(it.surah), now = active?.iid === it.id
          const title = `${SURAHS[it.surah - 1].tr} ${it.label}`
          return (
            <li key={it.id} className={`pl-item${now ? ' current' : ''}${drag?.from === i ? ' dragging' : ''}${drag && drag.over === i && drag.from !== i ? (drag.from < i ? ' after' : ' before') : ''}`}
              draggable={!list.auto} onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', it.id); setDrag({ from: i, over: null }) }}
              onDragOver={(e) => { if (!drag) return; e.preventDefault(); if (drag.over !== i) setDrag({ ...drag, over: i }) }}
              onDrop={(e) => { e.preventDefault(); drop() }} onDragEnd={() => setDrag(null)}>
              <button className="pl-itemplay" disabled={!has} aria-label={`Play ${title}`} aria-current={now ? 'true' : undefined} onClick={() => onPlay(list.id, it.id)}>
                <span className="pl-idx">{now ? <I.Bars playing={playing} size={14} /> : i + 1}</span>
                <span className="pl-names"><span className="pl-tr">{SURAHS[it.surah - 1].tr}</span>
                  <span className="pl-meta">{it.label}{has ? (len(it) ? ` · ${fmtDur(len(it))}` : '') : ' · audio missing'}{list.auto === 'top' ? ` · ${it.plays}×` : ''}</span></span>
              </button>
              {list.auto ? (
                <span className="pl-itemact">
                  <button className="pl-iconbtn xs" aria-label={`Add ${title} to a playlist`} title="Add to a playlist" onClick={() => onAdd(it)}><I.Plus size={15} /></button>
                </span>
              ) : <span className="pl-itemact">
                <button className="pl-iconbtn xs" aria-label={`Move ${title} up`} title="Move up" disabled={i === 0} onClick={() => shift(i, i - 1)}><I.Up size={15} /></button>
                <button className="pl-iconbtn xs" aria-label={`Move ${title} down`} title="Move down" disabled={i === list.items.length - 1} onClick={() => shift(i, i + 1)}><I.Down size={15} /></button>
                <button className="pl-iconbtn xs" aria-label={`Remove ${title}`} title="Remove" onClick={() => onRemoveItem(list.id, it.id)}><I.X size={15} /></button>
              </span>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

// Body of the "Add to playlist" dialog: pick a list, or name a new one.
export function AddTo({ lists, onAdd, onCreate }) {
  const [name, setName] = useState('')
  const sorted = [...lists].sort((a, b) => b.updated - a.updated)
  return (
    <>
      {sorted.length > 0 && (
        <div className="pl-addlist">
          {sorted.map((l) => <button key={l.id} className="pl-addrow" onClick={() => onAdd(l.id)}><I.List size={17} /><span className="pl-grow">{l.name}</span><span className="pl-muted pl-small">{count(l.items.length)}</span></button>)}
        </div>
      )}
      <form className="pl-newlist" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onCreate(name) }}>
        <input aria-label="New playlist name" placeholder={sorted.length ? 'Or a new playlist' : 'Name your first playlist'} value={name} maxLength={60} autoFocus={!sorted.length} onChange={(e) => setName(e.target.value)} />
        <button className="pl-btn pl-small-btn" disabled={!name.trim()}>Create and add</button>
      </form>
    </>
  )
}
