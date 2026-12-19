// Retain the exact submission until the server confirms its request ID.
// Small requests are written synchronously in case iOS suspends the page.
export type Submission = { text: string; context: string; selection: string[]; photos: string[] }
export type Pending = Submission & { requestId: string; model: string; codexFamily?: string; codexEffort?: string }

const prefix = 'form-cad-outbox:'
let database: Promise<IDBDatabase> | undefined

async function photos<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('form-cad-outbox', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('requests', { keyPath: 'requestId' }).createIndex('model', 'model')
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  const db = await database
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('requests', mode)
    const request = operation(tx.objectStore('requests'))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
}

export async function keep(pending: Pending) {
  if (!pending.photos.length) {
    try {
      localStorage.setItem(prefix + pending.requestId, JSON.stringify(pending))
      return
    } catch { /* Try the larger attachment store. */ }
  }
  await photos('readwrite', store => store.put(pending))
}

export function forget(pending: Pending) {
  try { localStorage.removeItem(prefix + pending.requestId) } catch { /* Storage is optional. */ }
  void photos('readwrite', store => store.delete(pending.requestId)).catch(() => {})
}

export async function restore(model: string): Promise<Pending[]> {
  const saved: Pending[] = []
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue
      try {
        const item = JSON.parse(localStorage.getItem(key) || 'null')
        if (item?.model === model) saved.push(item)
      } catch { /* Skip the damaged entry and keep reading. */ }
    }
  } catch { /* Storage is optional. */ }
  const large = await photos('readonly', store => store.index('model').getAll(model)).catch(() => [])
  return saved.concat(large)
}
