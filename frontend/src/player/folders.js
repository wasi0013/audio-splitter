// Saved local folders (File System Access handles kept in IndexedDB). Chrome keeps the handles across visits, but
// forgets the *permission* to read them after a while unless "Allow on every visit" was chosen. Asking again needs a
// click, and one click can open one permission prompt — so folders are asked for one by one, and a folder that
// can't be reached right now (drive asleep or unplugged) is never forgotten, only retried.

// A stored folder handle can stop answering (folder moved, drive unmounted, Chrome's file-access backend stuck):
// its promises then never settle. Bound every call so the page can't hang on one.
export class FolderTimeout extends Error {}
export const within = (p, ms, what) => Promise.race([
  p,
  new Promise((_, reject) => setTimeout(() => reject(new FolderTimeout(`${what} did not respond`)), ms)),
])

export const dirsOf = (cfg) => [cfg?.audio, ...(cfg?.layers || [])].filter((x) => x?.kind === 'dir').map((x) => x.handle)

// [{ name, state }] — state: 'granted' | 'prompt' | 'denied' | 'unavailable' (no answer within ms)
export async function folderStates(cfg, ms = 15000) {
  return Promise.all(dirsOf(cfg).map(async (h) => {
    try { return { name: h.name, state: await within(h.queryPermission({ mode: 'read' }), ms, `Folder “${h.name}”`) } } catch { return { name: h.name, state: 'unavailable' } }
  }))
}

// On a click: ask for each folder in turn. The first request runs before anything else is awaited, so it still has
// the click's user activation; when a later one can't open its prompt any more, stop and let the next click continue.
// Already-allowed folders answer 'granted' without a prompt.
export async function requestFolders(cfg) {
  const out = []
  let stopped = false
  for (const h of dirsOf(cfg)) {
    if (stopped) { out.push({ name: h.name, state: 'prompt' }); continue }
    try {
      out.push({ name: h.name, state: await h.requestPermission({ mode: 'read' }) })
    } catch (e) {
      // SecurityError: needs another click. NotFoundError and the like: the folder isn't there right now.
      out.push({ name: h.name, state: e?.name === 'SecurityError' ? 'prompt' : 'unavailable' })
      stopped = true
    }
  }
  return out
}

// What the page should do with those states: open the library, or show the reconnect screen.
export function accessStep(states) {
  if (states.every((s) => s.state === 'granted')) return { open: true }
  const unreachable = states.filter((s) => s.state === 'unavailable').map((s) => s.name)
  const pending = states.find((s) => s.state === 'prompt' || s.state === 'denied')
  return { open: false, unreachable, next: pending?.name ?? null }
}
