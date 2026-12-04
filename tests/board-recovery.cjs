// Optional Chromium integration test. Set PLAYWRIGHT_PATH and CHROME_PATH for local installations.
const assert = require('node:assert/strict')
const {mkdtemp,rm} = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms))
async function until(action, predicate) {
  const deadline = Date.now()+15000
  let value
  do {
    value = await action()
    if (predicate(value)) return value
    await delay(100)
  } while (Date.now()<deadline)
  throw Error('Timed out: '+JSON.stringify(value))
}
async function main() {
  const profile = await mkdtemp(path.join(os.tmpdir(),'ashby-recovery-'))
  const extension = process.env.EXTENSION_PATH || path.resolve(__dirname,'../extension')
  const context = await chromium.launchPersistentContext(profile,{
    executablePath:process.env.CHROME_PATH,headless:true,
    ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+extension,'--disable-extensions-except='+extension]
  })
  try {
    let worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    const origin = new URL(worker.url()).origin
    const base = origin==='null' ? worker.url().replace(/\/[^/]+$/,'') : origin
    const url=(company,n)=>'https://jobs.ashbyhq.com/'+company+'/00000000-0000-4000-8000-'+String(n).padStart(12,'0')
    const jobs=['alpha','beta'].flatMap(company=>[1,2].map(n=>({jobUrl:url(company,n),title:'Data Analyst',location:'United States',publishedAt:new Date(Date.now()-10000).toISOString()})))
    async function mockBoards(worker,broken) {
      await worker.evaluate(({jobs,broken})=>{
        globalThis.calls=[]
        globalThis.broken=broken
        const pageTwoGate = new Promise(resolve=>{globalThis.allowSecondPage=resolve})
        globalThis.fetch=async (input,options)=>{
          const request = new URL(input)
          if (request.href === 'https://google.serper.dev/search') {
            const {q,page} = JSON.parse(options.body)
            if (!/^site:jobs\.ashbyhq\.com "Data Analyst" after:\d{4}-\d{2}-\d{2}$/.test(q) || options.headers['X-API-KEY'] !== 'fixture-key') {
              throw Error('Unexpected Serper request')
            }
            if (page === 2) await pageTwoGate
            const organic = jobs.filter(job=>Number(job.jobUrl.at(-1))===page).map(job=>({link:job.jobUrl}))
            return Response.json({organic,credits:1})
          }
          if (request.origin !== 'https://api.ashbyhq.com') throw Error('Unexpected endpoint')
          const company=request.pathname.split('/').pop()
          calls.push(company)
          if (company==='beta' && globalThis.broken) return Response.json({jobs:[{}]})
          return Response.json({jobs:jobs.filter(job=>job.jobUrl.includes('/'+company+'/'))})
        }
      },{jobs,broken})
    }
    await mockBoards(worker,true)
    const popup=await context.newPage()
    await popup.goto(base+'/popup.html')
    const send=m=>popup.evaluate(m=>chrome.runtime.sendMessage(m),m)
    async function start(pageLimit) {
      const [shortlist,response]=await Promise.all([
        context.waitForEvent('page'),
        send({type:'start',settings:{role:'Data Analyst'},serperKey:'fixture-key',pageLimit}),
      ])
      assert(response.runId,JSON.stringify(response))
      await shortlist.waitForURL(base+'/results.html?runId='+response.runId)
      return response.runId
    }
    const id=await start(2)
    const snapshot=()=>send({type:'getResults',runId:id})
    await until(snapshot,s=>s.checked===1 && s.failed===1)
    const {current:beforeSecondPage}=await popup.evaluate(()=>chrome.storage.local.get('current'))
    assert.deepEqual((await worker.evaluate(()=>calls)).sort(),['alpha','beta','beta'])
    await worker.evaluate(()=>allowSecondPage())
    await until(snapshot,s=>s.phase==='finished' && s.checked===2 && s.failed===2)
    assert.deepEqual((await worker.evaluate(()=>calls)).sort(),['alpha','beta','beta'])
    // Simulate an interrupted write after IndexedDB was updated but before its storage mirror.
    await popup.evaluate(current=>chrome.storage.local.set({current}),beforeSecondPage)
    assert.equal((await snapshot()).pages,2)
    // Restart the service worker before retrying to exercise persistent board state.
    const cdp=await context.newCDPSession(popup)
    const versions=[]
    cdp.on('ServiceWorker.workerVersionUpdated',({versions:updates})=>versions.push(...updates))
    await cdp.send('ServiceWorker.enable')
    const active=await until(()=>versions.find(v=>v.scriptURL===worker.url() && v.runningStatus==='running'),Boolean)
    await cdp.send('ServiceWorker.stopWorker',{versionId:active.versionId})
    await until(()=>versions.some(v=>v.versionId===active.versionId && v.runningStatus==='stopped'),Boolean)
    await send({type:'getSettings'})
    worker=context.serviceWorkers().find(w=>w.url().startsWith(base)) || await context.waitForEvent('serviceworker')
    assert.equal(await worker.evaluate(()=>typeof globalThis.calls),'undefined')
    const recovered=await snapshot()
    assert.equal(recovered.checked,2)
    assert.equal(recovered.failed,2)
    await mockBoards(worker,false)
    await send({type:'retryFailures',runId:id})
    await until(snapshot,s=>s.checked===4)
    assert.deepEqual(await worker.evaluate(()=>calls),['beta'])
    const first=await snapshot()
    assert.equal(first.newUpdated.length,4)
    const reopened=await context.newPage()
    await reopened.goto(base+'/results.html?runId='+id)
    const viewed=await reopened.evaluate(id=>chrome.runtime.sendMessage({type:'getResults',runId:id}),id)
    assert.deepEqual(viewed.newUpdated,first.newUpdated)
    const nextId=await start(1)
    const second=await until(()=>send({type:'getResults',runId:nextId}),s=>s.checked===2)
    assert.equal(second.allMatches.length,2)
    assert.equal(second.newUpdated.length,0)
    assert.equal((await snapshot()).newUpdated.length,4)
    console.log('PASS board failure, restart, retry, frozen shortlist and repeat search')
  } finally {await context.close(); await rm(profile,{recursive:true,force:true})}
}
main().catch(error=>{console.error(error);process.exitCode=1})
