import {createRun, collectPage, addPage, pageCounts, pageOffset, readBoard, defaults, validateSettings} from './lib/search-session.mjs'
import {checkPosting, shortlistRow, read, write, clearDatabase, allKeys, textDigest} from './lib/history.mjs'
import {fetchGooglePage, googlePageLimit, validateBrightData} from './lib/bright-data.mjs'

const storage = chrome.storage.local
const own = chrome.runtime.getURL('')
const busy = new Set()
const storageCooldown = new Map()
let chain = Promise.resolve()
function serialized(action) {
  const next = chain.then(action)
  chain = next.catch(()=>{})
  return next
}
const visible = row => ['match','review'].includes(row?.disposition)
const roleKey = run => run.settings.role.toLowerCase()
const versionKey = (item, fingerprint) => [item.key,fingerprint]
async function current() {
  return (await storage.get('current')).current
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
  if (run.phase === 'finished' && !pageCounts(run).pending) await write(forgetBoards(run))
  if ((run.phase !== 'finished' && run.source !== 'brightData') || run.opened) return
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
    if (record && record.fingerprint !== prior?.fingerprint) changes.push(['versions',versionKey(item,record.fingerprint),record.facts])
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
let brightDataSearch
async function nextBrightDataPage() {
  const run = await current()
  if (run?.source !== 'brightData' || run.phase !== 'collecting') return
  const {brightData} = await storage.get('brightData')
  if (!brightData || run.searchAttempts !== run.pages.length) {
    run.searchError = brightData
      ? 'Chrome interrupted the Bright Data request. Start a new search to try again.'
      : 'Bright Data settings were cleared. Enter a key and zone to start again.'
    run.phase = 'finished'
    await save(run)
    await openResults(run)
    return
  }
  const page = run.pages.length
  run.searchAttempts++
  await save(run)
  return {runId:run.id, page, query:run.query, credentials:{...brightData,nextPageUrl:run.nextPageUrl}}
}
async function discoverBrightData() {
  while (true) {
    const request = await serialized(nextBrightDataPage)
    if (!request) return
    let result
    let error
    try {
      result = await fetchGooglePage(request.query,request.page,request.credentials)
    } catch (failure) {
      error = failure.message
    }
    await serialized(async () => {
      const run = await current()
      if (run?.id !== request.runId || run.phase !== 'collecting') return
      if (error) {
        run.searchError = error
        run.phase = 'finished'
      } else {
        addPage(run,request.page*10,result.links)
        run.nextPageUrl = result.nextPageUrl
        run.googleResults ??= []
        run.googleResults.push({page:request.page+1,results:result.results ?? [],queryReported:result.queryReported})
        if (result.searchError) run.searchError = result.searchError
        if (result.exhausted || run.searchAttempts >= googlePageLimit) run.phase = 'finished'
      }
      await save(run)
      await enqueue(run)
      if (run.phase === 'finished') await openResults(run)
    })
  }
}
function startBrightDataSearch() {
  if (brightDataSearch) return
  brightDataSearch = discoverBrightData().catch(console.error).finally(() => { brightDataSearch = undefined })
}
async function snapshot(run,withRows=false) {
  const settings=await loadSettings()
  if (!run) return {phase:'idle',runId:null,settings,pages:0,collected:0,checked:0,pending:0,failed:0,incomplete:0,allMatches:[],newUpdated:[]}
  const status={runId:run.id,settings:await runSettings(run),source:run.source,searchError:run.searchError,...pageCounts(run)}
  if (withRows) {
    const items = Object.values(run.items)
    const entries=await Promise.all(items.map(({key})=>read('rows',[run.id,key])))
    const inferredOnly = new Set()
    if (run.googleResults) {
      const exactUrls = new Set(run.googleResults.flatMap(page=>page.results)
        .filter(result=>result.url && !result.matchedByTitle).map(result=>result.url.toLowerCase()))
      const checks = Object.fromEntries(items.map((item,index)=>[item.url.toLowerCase(),{
        status:item.status,
        publishedAt:entries[index]?.row?.publishedAt,
        missing:item.status==='checked' && entries[index]?.row === null,
      }]))
      status.googleResults = run.googleResults.map(({page,results,queryReported})=>({
        page,queryReported,
        results:results.map(result=>{
          if (result.matchedByTitle && result.url) {
            const url = result.url.toLowerCase()
            if (!exactUrls.has(url)) inferredOnly.add(url)
            return {title:result.title,problem:'Exact posting URL was unavailable in the Google result'}
          }
          return {...result,check:result.url ? checks[result.url.toLowerCase()] : undefined}
        }),
      }))
      status.googleQuery = run.query
    }
    status.allMatches=entries.map((entry,index)=>inferredOnly.has(items[index].url.toLowerCase()) ? null : entry?.row)
      .filter(visible).sort((a,b)=>b.score-a.score || a.title.localeCompare(b.title) || a.key.localeCompare(b.key))
    status.newUpdated=status.allMatches.filter(row=>row.change!=='Unchanged')
  }
  return status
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
  const {type,runId}=message
  const senderPage=sender.url?.split(/[?#]/,1)[0]
  const trusted=senderPage===own+'popup.html' || senderPage===own+'results.html'
  if (!trusted) {
    if (!['pageStatus','collectPage','finish'].includes(type) || sender.frameId!==0) throw Error('Unregistered search page.')
    const run=await current()
    if (!run || sender.url!==message.pageUrl) throw Error('Unregistered search page.')
    pageOffset(run,sender.tab?.id,message.pageUrl)
    if (type==='pageStatus') return pageCounts(run)
    if (type==='finish') run.phase='finished'
    const counts=type==='collectPage'?collectPage(run,sender.tab.id,message.pageUrl,message.links):pageCounts(run)
    await save(run)
    await enqueue(run)
    await openResults(run)
    return counts
  }
  if (type==='getSettings') return {settings:await loadSettings()}
  if (type==='getBrightDataSettings') {
    const {brightData} = await storage.get('brightData')
    return {zone:brightData?.zone ?? '', hasKey:Boolean(brightData?.apiKey)}
  }
  if (type==='clearBrightData') {
    await storage.remove('brightData')
    return {ok:true}
  }
  if (type==='start') {
    const settings=validateSettings(message.settings)
    let brightData
    if (message.source === 'brightData') {
      const saved = (await storage.get('brightData')).brightData
      brightData = validateBrightData({zone:message.zone,apiKey:message.apiKey || saved?.apiKey})
    }
    const previous=await current()
    if (previous?.phase==='collecting') {
      previous.phase='finished'
      await save(previous)
      await openResults(previous)
    }
    const tab=brightData ? null : await chrome.tabs.create({url:'about:blank'})
    const run=createRun(crypto.randomUUID(),settings,tab?.id)
    if (brightData) {
      run.source = 'brightData'
      run.searchAttempts = 0
      await storage.set({brightData})
    }
    await saveResume(run,settings.resume)
    await write([['runs',run.id,run]])
    await storage.set({settings,current:run})
    if (brightData) {
      await openResults(run)
      startBrightDataSearch()
      return {runId:run.id}
    }
    const url=new URL('https://www.google.com/search')
    url.searchParams.set('q',run.query)
    await chrome.tabs.update(tab.id,{url:url.href})
    return {runId:run.id}
  }
  if (type==='clearHistory') {
    await clearDatabase()
    await storage.remove(['queue','current'])
    storageCooldown.clear()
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
  if (type==='resumeSearch') {
    if (run.phase !== 'collecting') throw Error('This search has finished.')
    if (run.source === 'brightData') throw Error('Bright Data searches run automatically. Open the shortlist to view progress.')
    const url = new URL('https://www.google.com/search')
    url.searchParams.set('q',run.query)
    const lastPage = run.pages.at(-1)
    if (lastPage) url.searchParams.set('start',String(lastPage))
    let tab = await chrome.tabs.get(run.tabId).catch(()=>null)
    if (!tab) {
      tab = await chrome.tabs.create({url:'about:blank'})
      run.tabId = tab.id
      await save(run)
    }
    // A user may have navigated elsewhere in the dedicated tab.
    const onSearch = await chrome.tabs.sendMessage(tab.id,{type:'currentSearchUrl'}).catch(()=>null)
    let valid = false
    try { pageOffset(run,tab.id,onSearch); valid=true } catch {}
    await chrome.tabs.update(tab.id,valid ? {active:true} : {active:true,url:url.href})
    await chrome.windows.update(tab.windowId,{focused:true})
    return snapshot(run)
  }
  if (type==='finish') run.phase='finished'
  else if (type==='retryFailures') {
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
  const run=await current()
  if (run) {
    if (!run.opened) await openResults(run)
    await enqueue(run)
  }
  else await pump()
  if (run?.source === 'brightData' && run.phase === 'collecting') startBrightDataSearch()
}
chrome.alarms.onAlarm.addListener(()=>serialized(wake).catch(console.error))
chrome.alarms.create('resume-board-checks',{periodInMinutes:1})
storage.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'}).catch(console.error)
serialized(wake).catch(console.error)
