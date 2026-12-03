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
        globalThis.fetch=async input=>{
          const company=new URL(input).pathname.split('/').pop()
          calls.push(company)
          if (company==='beta' && globalThis.broken) return Response.json({jobs:[{}]})
          return Response.json({jobs:jobs.filter(job=>job.jobUrl.includes('/'+company+'/'))})
        }
      },{jobs,broken})
    }
    await mockBoards(worker,true)
    await context.route('https://www.google.com/search**',route=>{
      const n=new URL(route.request().url()).searchParams.has('start')?2:1
      return route.fulfill({contentType:'text/html',body:'<main id="search">'+['alpha','beta'].map(c=>'<a href="'+url(c,n)+'">'+c+'</a>').join(' ')+'</main>'})
    })
    const popup=await context.newPage()
    await popup.goto(base+'/popup.html')
    const send=m=>popup.evaluate(m=>chrome.runtime.sendMessage(m),m)
    async function start() {
      const [google,response]=await Promise.all([context.waitForEvent('page'),send({type:'start',settings:{role:'Data Analyst'}})])
      assert(response.runId,JSON.stringify(response))
      await google.waitForURL('https://www.google.com/search**')
      return {google,id:response.runId}
    }
    const {google,id}=await start()
    const snapshot=()=>send({type:'getResults',runId:id})
    await until(snapshot,s=>s.checked===1 && s.failed===1)
    assert.deepEqual((await worker.evaluate(()=>calls)).sort(),['alpha','beta','beta'])
    // Kill the actual service worker. The next page's message wakes a fresh module.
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
    await mockBoards(worker,true)
    const next=new URL(google.url())
    next.searchParams.set('start','10')
    await google.evaluate(href=>history.pushState(null,'',href),next.href)
    const googleDevtools=await context.newCDPSession(google)
    await until(async()=>JSON.stringify(await googleDevtools.send('DOM.getDocument',{depth:-1,pierce:true})),tree=>tree.includes('Reload this page to save its results.'))
    await google.reload()
    await until(snapshot,s=>s.checked===2 && s.failed===2)
    assert.deepEqual(await worker.evaluate(()=>calls),[])
    await worker.evaluate(()=>{globalThis.broken=false})
    await send({type:'retryFailures',runId:id})
    await until(snapshot,s=>s.checked===4)
    assert.deepEqual(await worker.evaluate(()=>calls),['beta'])
    await send({type:'finish',runId:id})
    const first=await snapshot()
    assert.equal(first.newUpdated.length,4)
    const reopened=await context.newPage()
    await reopened.goto(base+'/results.html?runId='+id)
    const viewed=await reopened.evaluate(id=>chrome.runtime.sendMessage({type:'getResults',runId:id}),id)
    assert.deepEqual(viewed.newUpdated,first.newUpdated)
    const nextRun=await start()
    const second=await until(()=>send({type:'getResults',runId:nextRun.id}),s=>s.checked===2)
    assert.equal(second.allMatches.length,2)
    assert.equal(second.newUpdated.length,0)
    assert.equal((await snapshot()).newUpdated.length,4)
    console.log('PASS board failure, restart, retry, frozen shortlist and repeat search')
  } finally {await context.close(); await rm(profile,{recursive:true,force:true})}
}
main().catch(error=>{console.error(error);process.exitCode=1})
