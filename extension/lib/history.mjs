import {evaluatePosting, extractPosting, postingFingerprint} from './postings.mjs'

const analysisVersion = 2

export async function textDigest(value) {
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('')
}

export async function checkPosting(identity, job, previous, now) {
  if (!job) return null
  const fingerprint = await textDigest(postingFingerprint(job))
  const reuseFacts = previous?.fingerprint === fingerprint && previous.facts?.analysisVersion === analysisVersion
  const facts = reuseFacts ? previous.facts : {...extractPosting(job,identity),analysisVersion}
  return {facts,fingerprint,lastChecked:now}
}

export function shortlistRow(record, previous, settings, now) {
  const {key,title,company,location,publishedAt,payLabel,experienceLabel,applyUrl} = record.facts
  return {key,title,company,location,publishedAt,payLabel,experienceLabel,applyUrl,
    ...evaluatePosting(record.facts,settings,now),
    change:previous === record.fingerprint ? 'Unchanged' : previous ? 'Updated' : 'New'}
}

const historyStores = ['runs','history','versions','seen','rows','resumes','boards']
const stores = [...historyStores,'doneJobs']
let database
async function open() {
  if (!database) database = new Promise((resolve,reject) => {
    const request = indexedDB.open('ashby-search',3)
    request.onupgradeneeded = () => { for (const store of stores) if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store) }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); database = undefined }
      resolve(db)
    }
    request.onerror = () => {database = undefined; reject(request.error)}
  })
  return database
}
function requestResult(request) {
  return new Promise((resolve,reject)=>{
    request.onsuccess = ()=>resolve(request.result)
    request.onerror = ()=>reject(request.error)
  })
}
export async function read(store,key) {
  const db = await open()
  return requestResult(db.transaction(store).objectStore(store).get(key))
}
export async function readMany(store,keys) {
  if (!keys.length) return []
  const db = await open()
  const table = db.transaction(store).objectStore(store)
  return Promise.all(keys.map(key=>requestResult(table.get(key))))
}
export async function readAll(store) {
  const db = await open()
  return requestResult(db.transaction(store).objectStore(store).getAll())
}
export async function write(changes) {
  if (!changes.length) return
  const db = await open()
  await new Promise((resolve,reject)=>{
    const tx = db.transaction([...new Set(changes.map(([store])=>store))],'readwrite')
    tx.oncomplete = resolve
    tx.onabort = ()=>reject(tx.error)
    for (const [store,key,value] of changes) {
      const table = tx.objectStore(store)
      if (key === undefined) table.clear()
      else if (value === undefined) table.delete(key)
      else table.put(value,key)
    }
  })
}
export const clearHistory = () => write(historyStores.map(store=>[store]))
export async function allKeys(store) {
  const db = await open()
  return requestResult(db.transaction(store).objectStore(store).getAllKeys())
}
