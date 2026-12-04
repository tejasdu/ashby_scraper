import {createRun, collectPage, pageCounts, readBoard, defaults, validateSettings} from './lib/search-session.mjs'
import {checkPosting, shortlistRow, read, readMany, readAll, write, clearHistory, allKeys, textDigest} from './lib/history.mjs'
import {readSerperPage} from './lib/serper.mjs'
import {eligibilityExclusions, publicationCutoff} from './lib/postings.mjs'

const storage = chrome.storage.local
const own = chrome.runtime.getURL('')
const busy = new Set()
const storageCooldown = new Map()
const trustedStorage = storage.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'})
let chain = Promise.resolve()
let discovering
function serialized(action) {
  const next = chain.then(action)
  chain = next.catch(()=>{})
  return next
}
const visible = row => ['match','review'].includes(row?.disposition)
const protectedExclusions = new Set(Object.values(eligibilityExclusions))
const roleKey = run => run.settings.role.toLowerCase()
const versionKey = (item, fingerprint) => [item.key,fingerprint]
async function current() {
  const {current:saved} = await storage.get('current')
  // IndexedDB can be ahead if the worker stopped while updating the mirror.
  return saved ? (await read('runs',saved.id)) ?? saved : undefined
}
async function getRun(id) {
  const run = await current()
  if (!id || run?.id === id) return run
  return read('runs',id)
}
async function save(run) {
  await write([['runs',run.id,run]])
  if ((await current())?.id === run.id) await storage.set({current:run})
}
async function openResults(run) {
  if (run.opened) return
  const url = own+'results.html?runId='+encodeURIComponent(run.id)
  const tabs = await chrome.tabs.query({})
  if (!tabs.some(tab=>tab.url===url)) await chrome.tabs.create({url})
  run.opened = true
  await save(run)
}
async function loadSettings() {
  return (await storage.get('settings')).settings ?? {...defaults}
}
async function runSettings(run) {
  const resume = run.resumeKey ? await read('resumes',run.resumeKey) : ''
  return {...run.settings,resume:resume ?? ''}
}
async function saveResume(run,resume) {
  run.resumeKey = resume ? await textDigest(resume) : null
  if (resume) await write([['resumes',run.resumeKey,resume]])
}
async function rowChanges(run,item,record,entry,seen,settings) {
  const baseline = entry ? entry.baseline : seen?.fingerprint ?? null
  const row = record ? shortlistRow(record,baseline,settings,run.started) : null
  const fingerprint = record?.fingerprint ?? null
  item.status = row?.disposition === 'incomplete' ? 'incomplete' : 'checked'
  const changes = [['rows',[run.id,item.key],{baseline,row,fingerprint}]]
  if (!seen || seen.started <= run.started) changes.push(['seen',[roleKey(run),item.key],{started:run.started,fingerprint:visible(row)?fingerprint:null}])
  return changes
}
async function applyBoard(id,board,jobs,fetched) {
  const run = await getRun(id)
  if (!run) return
  const items = Object.values(run.items).filter(item=>item.board.toLowerCase()===board && item.status==='pending')
  const settings = await runSettings(run)
  const batches = await Promise.all(items.map(async item=>{
    if (!jobs) {item.status='failed'; return []}
    const [prior,entry,seen] = await Promise.all([read('history',item.key), read('rows',[id,item.key]), read('seen',[roleKey(run),item.key])])
    const old = prior && {fingerprint:prior.fingerprint,facts:await read('versions',versionKey(item,prior.fingerprint))}
    const record = await checkPosting(item,jobs.get(item.key),old,Date.now())
    const changes = await rowChanges(run,item,record,entry,seen,settings)
    changes.push(['history',item.key,record ? {fingerprint:record.fingerprint,lastChecked:record.lastChecked} : undefined])
    if (record && record.facts !== old?.facts) changes.push(['versions',versionKey(item,record.fingerprint),record.facts])
    return changes
  }))
  const changes = batches.flat()
  if (fetched) changes.push(['boards',[id,board],{jobs}])
  if (run.phase==='finished' && !pageCounts(run).pending) changes.push(...forgetBoards(run))
  await write([...changes,['runs',id,run]])
  if ((await current())?.id === id) await storage.set({current:run})
  if (!pageCounts(run).pending) {
    const {queue=[]} = await storage.get('queue')
    await storage.set({queue:queue.filter(other=>other!==id)})
  }
}
function forgetBoards(run) {
  const boards = new Set(Object.values(run.items).map(item=>item.board.toLowerCase()))
  return [...boards].map(board=>['boards',[run.id,board]])
}
async function boardWork(run,slug) {
  const board = slug.toLowerCase()
  const saved = await read('boards',[run.id,board])
  let jobs = saved?.jobs
  if (!saved) {
    for (let attempt=0;attempt<2;attempt++) {
      try {jobs=await readBoard(slug); break}
      catch {if (!attempt) await new Promise(resolve=>setTimeout(resolve,350))}
    }
  }
  await serialized(()=>applyBoard(run.id,board,jobs,!saved))
}
async function pump() {
  for (const [key,until] of storageCooldown) if (until<=Date.now()) storageCooldown.delete(key)
  const {queue=[]} = await storage.get('queue')
  for (const id of queue) {
    const run = await getRun(id)
    if (!run) continue
    for (const item of Object.values(run.items)) {
      if (busy.size>=3) return
      if (item.status!=='pending') continue
      const key=id+'/'+item.board.toLowerCase()
      if (busy.has(key) || storageCooldown.has(key)) continue
      busy.add(key)
      boardWork(run,item.board).catch(error=>{
        console.error('Unable to save board progress',error)
        storageCooldown.set(key,Date.now()+60000)
      }).finally(()=>{
        busy.delete(key)
        serialized(pump).catch(console.error)
      })
    }
  }
}
async function enqueue(run) {
  const {queue=[]} = await storage.get('queue')
  if (pageCounts(run).pending && !queue.includes(run.id)) await storage.set({queue:[...queue,run.id]})
  await pump()
}
async function finishDiscovery(run, status) {
  run.phase = 'finished'
  run.searchStatus = status
  delete run.requestedSerperPage
  await save(run)
  if (!pageCounts(run).pending) await write(forgetBoards(run))
  await enqueue(run)
}
async function beginPage(id) {
  const run = await current()
  if (run?.id !== id || run.phase !== 'collecting') return
  const page = run.pages.length+1
  const {serperKey} = await storage.get('serperKey')
  if (!serperKey) {
    await finishDiscovery(run,'Serper API key removed. Search stopped.')
    return
  }
  // Record the request before contacting Serper so a restarted worker can
  // preserve the partial run without repeating a possibly charged request.
  run.requestedSerperPage = page
  run.searchStatus = 'Searching Serper page '+page+' of '+run.pageLimit+'…'
  await save(run)
  return {page, query:run.query, serperKey}
}
async function completePage(id,page,result,error) {
  const run = await current()
  if (run?.id !== id || run.phase !== 'collecting' || run.requestedSerperPage !== page) return false
  if (error) {
    if (error.serperKeyError) run.serperKeyError = error.serperKeyError
    await finishDiscovery(run,'Page '+page+': '+error.message+' Search stopped.')
    return false
  }

  // Reuse exact-URL validation, deduplication and limits from normal collection.
  // This URL identifies the page in storage only. Chrome never navigates to it.
  const pageUrl = new URL('https://www.google.com/search')
  pageUrl.searchParams.set('q',run.query)
  pageUrl.searchParams.set('start',String((page-1)*10))
  collectPage(run,null,pageUrl.href,result.links)
  delete run.requestedSerperPage
  if (result.credits !== null) run.serperCredits = (run.serperCredits ?? 0) + result.credits
  const skipped = result.organic-result.links.length
  run.skippedSearchResults = (run.skippedSearchResults ?? 0) + skipped
  if (!result.organic) {
    (run.emptySerperPages ??= []).push(page)
  } else if (!result.links.length) {
    (run.serperPagesWithoutAshbyLinks ??= []).push(page)
  }
  if (run.phase === 'finished' || page >= run.pageLimit) {
    await finishDiscovery(run,'Serper search complete.')
    return false
  }
  await save(run)
  await enqueue(run)
  return true
}
async function discover(id) {
  for (;;) {
    const next = await serialized(()=>beginPage(id))
    if (!next) return
    const {page, query, serperKey} = next
    let result, error
    try { result = await readSerperPage(query,page,serperKey) }
    catch (failure) { error = failure }
    if (!await serialized(()=>completePage(id,page,result,error))) return
  }
}
function startDiscovery(id) {
  discovering = id
  discover(id).catch(console.error).finally(()=>{
    if (discovering === id) discovering = undefined
  })
}
async function snapshot(run,withRows=false) {
  if (!run) return {phase:'idle',runId:null,settings:await loadSettings(),resumeUsed:false,
    pages:0,collected:0,checked:0,pending:0,failed:0,incomplete:0,allMatches:[],newUpdated:[],exclusions:{}}
  const status={runId:run.id,settings:await runSettings(run),...pageCounts(run),
    pageLimit:run.pageLimit ?? 10,searchStatus:run.searchStatus ?? '',serperKeyError:run.serperKeyError,
    serperCredits:run.serperCredits ?? null,skippedSearchResults:run.skippedSearchResults ?? 0,
    emptySerperPages:run.emptySerperPages ?? [],serperPagesWithoutAshbyLinks:run.serperPagesWithoutAshbyLinks ?? []}
  if (withRows) {
    status.query=run.query
    status.resumeUsed=Boolean(status.settings.resume.trim())
    const keys=Object.keys(run.items)
    const [entries,done]=await Promise.all([
      readMany('rows',keys.map(key=>[run.id,key])),readMany('doneJobs',keys),
    ])
    const activeRows=entries.flatMap((entry,index)=>entry?.row && !done[index] ? [entry.row] : [])
    status.doneHidden=done.filter(Boolean).length
    status.allMatches=activeRows.filter(visible).sort((a,b)=>b.score-a.score || a.title.localeCompare(b.title) || a.key.localeCompare(b.key))
    status.newUpdated=status.allMatches.filter(row=>row.change!=='Unchanged')
    const excluded=activeRows.filter(row=>row.disposition==='excluded')
    status.excluded=excluded.length
    status.missing=entries.filter(entry=>entry && !entry.row).length
    status.cutoff=publicationCutoff(run.settings,run.started)
    status.auditRows=excluded.filter(row=>!row.reasons.some(reason=>protectedExclusions.has(reason)))
      .sort((a,b)=>(Date.parse(b.publishedAt)||0)-(Date.parse(a.publishedAt)||0) || a.key.localeCompare(b.key))
    status.exclusions={}
    for (const row of excluded) {
      for (const reason of row.reasons) status.exclusions[reason]=(status.exclusions[reason] ?? 0)+1
    }
  }
  return status
}
async function markDone(run,keys) {
  if (!Array.isArray(keys) || !keys.length || keys.length>100
      || keys.some(key=>typeof key!=='string' || !Object.hasOwn(run.items,key))) {
    throw Error('Select postings from this shortlist.')
  }
  const selected=[...new Set(keys)]
  const [entries,done]=await Promise.all([
    readMany('rows',selected.map(key=>[run.id,key])),readMany('doneJobs',selected),
  ])
  const doneAt=Date.now()
  const changes=[]
  for (const [index,key] of selected.entries()) {
    const row=entries[index]?.row
    if (done[index] || !visible(row)) continue
    const {title,company}=row
    changes.push(['doneJobs',key,{key,title,company,url:run.items[key].url,doneAt}])
  }
  await write(changes)
  return {count:changes.length}
}
async function reevaluate(run,settings) {
  if (roleKey(run)!==settings.role.toLowerCase()) throw Error('Start a new search to change the role.')
  const {resume,...filters}=settings
  run.settings=filters
  await saveResume(run,resume)
  const batches=await Promise.all(Object.values(run.items).map(async item=>{
    const entry=await read('rows',[run.id,item.key])
    if (!entry?.fingerprint) return []
    const facts=await read('versions',versionKey(item,entry.fingerprint))
    const seen=await read('seen',[roleKey(run),item.key])
    return rowChanges(run,item,{facts,fingerprint:entry.fingerprint},entry,seen,settings)
  }))
  await write([...batches.flat(),['runs',run.id,run]])
  await save(run)
}
async function command(message,sender) {
  await trustedStorage
  const {type,runId}=message
  const trusted=sender.url===own+'popup.html' || sender.url?.split('?')[0]===own+'results.html'
  if (!trusted) throw Error('Unregistered extension page.')
  if (type==='getSettings') {
    const {serperKey, pageLimit=2}=await storage.get(['serperKey','pageLimit'])
    return {settings:await loadSettings(),hasSerperKey:!!serperKey,pageLimit}
  }
  if (type==='clearSerperKey') {
    await storage.remove('serperKey')
    const run=await current()
    if (run?.phase==='collecting') await finishDiscovery(run,'Serper API key removed. Search stopped.')
    return {ok:true}
  }
  if (type==='start') {
    const settings=validateSettings(message.settings)
    const pageLimit=message.pageLimit ?? 2
    if (!Number.isInteger(pageLimit) || pageLimit<1 || pageLimit>10) throw Error('Search 1 to 10 pages.')
    const entered=message.serperKey
    if (entered!==undefined && typeof entered!=='string') throw Error('Enter a valid Serper API key.')
    const key=entered?.trim() || (await storage.get('serperKey')).serperKey
    if (!key) throw Error('Enter your Serper API key.')
    if (key.length>512 || !/^[!-~]+$/.test(key)) throw Error('Enter a valid Serper API key.')
    const previous=await current()
    if (previous?.phase==='collecting') throw Error('A Serper search is already running.')
    const run={...createRun(crypto.randomUUID(),settings,null),pageLimit,searchStatus:'Starting Serper search…'}
    await saveResume(run,settings.resume)
    await write([['runs',run.id,run]])
    await storage.set({settings,current:run,serperKey:key,pageLimit})
    await openResults(run)
    startDiscovery(run.id)
    return {runId:run.id}
  }
  if (type==='clearHistory') {
    await clearHistory()
    await storage.remove(['queue','current'])
    storageCooldown.clear()
    return {ok:true}
  }
  if (type==='getDoneJobs') {
    const jobs=await readAll('doneJobs')
    return {jobs:jobs.sort((a,b)=>b.doneAt-a.doneAt || a.title.localeCompare(b.title) || a.key.localeCompare(b.key))}
  }
  if (type==='restoreDone') {
    if (typeof message.key!=='string' || !message.key) throw Error('Select a done posting.')
    await write([['doneJobs',message.key]])
    return {ok:true}
  }
  if (type==='clearResume') {
    const settings={...await loadSettings(),resume:''}
    await storage.set({settings,resumeClearGeneration:crypto.randomUUID()})
    await write([['resumes']])
    for (const id of await allKeys('runs')) {
      const run=await getRun(id)
      await reevaluate(run,{...run.settings,resume:''})
    }
    return {ok:true}
  }
  const run=await getRun(runId)
  if (type==='getStatus' || type==='getResults') return snapshot(run,type==='getResults')
  if (!run) throw Error('Search not found.')
  if (type==='markDone') return markDone(run,message.keys)
  if (type==='finish') {
    if (run.phase==='collecting') await finishDiscovery(run,'Search stopped.')
    return snapshot(run)
  }
  if (type==='retryFailures') {
    const failedBoards = new Set()
    for (const item of Object.values(run.items)) {
      if (item.status !== 'failed') continue
      item.status='pending'
      failedBoards.add(item.board.toLowerCase())
    }
    await write([...failedBoards].map(board=>['boards',[run.id,board]]))
  } else if (type==='reevaluate') {
    const settings=validateSettings(message.settings)
    await reevaluate(run,settings)
    await storage.set({settings})
  } else throw Error('Unknown command.')
  await save(run)
  await enqueue(run)
  await openResults(run)
  return snapshot(run)
}

chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  serialized(()=>command(message,sender)).then(reply,error=>reply({error:error.message}))
  return true
})
async function wake() {
  await trustedStorage
  const run=await current()
  if (run) {
    if (run.phase==='collecting' && discovering!==run.id) {
      await finishDiscovery(run,'Search was interrupted. Collected postings are still available.')
    }
    await openResults(run)
    await enqueue(run)
  }
  else await pump()
}
chrome.alarms.onAlarm.addListener(()=>serialized(wake).catch(console.error))
chrome.alarms.create('resume-board-checks',{periodInMinutes:1})
serialized(wake).catch(console.error)
