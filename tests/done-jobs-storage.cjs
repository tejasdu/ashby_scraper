const assert = require('node:assert/strict')
const {mkdtemp, rm} = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright')

async function main() {
  const extension = path.resolve(__dirname, '../extension')
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ashby-done-jobs-'))
  const context = await chromium.launchPersistentContext(profile, {
    executablePath:process.env.CHROME_PATH, headless:true,
    ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+extension, '--disable-extensions-except='+extension],
  })
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    const key = 'acme/00000000-0000-0000-0000-000000000001'
    const url = 'https://jobs.ashbyhq.com/'+key
    await worker.evaluate(async ({key,url}) => {
      const db = await new Promise((resolve,reject)=>{
        const request = indexedDB.open('ashby-search',2)
        request.onupgradeneeded = () => {
          for (const store of ['runs','history','versions','seen','rows','resumes','boards']) {
            request.result.createObjectStore(store)
          }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      await new Promise((resolve,reject)=>{
        const transaction = db.transaction(['runs','rows'],'readwrite')
        transaction.oncomplete = resolve
        transaction.onabort = () => reject(transaction.error)
        for (const [id, role] of [['first','Data Analyst'],['second','Analytics Engineer']]) {
          transaction.objectStore('runs').put({id,settings:{role,days:30},started:Date.now(),
            items:{[key]:{key,url,status:'checked'}},phase:'finished',pages:[0],opened:true},id)
          transaction.objectStore('rows').put({row:{key,title:'A job',company:'Acme',applyUrl:url+'/application',
            score:0,disposition:'match',reasons:[],change:'Unchanged'}},[id,key])
        }
      })
      db.close()
    }, {key,url})

    const popup = await context.newPage()
    await popup.goto(worker.url().replace(/\/[^/]+$/, '/popup.html'))
    const send = message => popup.evaluate(payload=>chrome.runtime.sendMessage(payload),message)
    const saved = await send({type:'markDone',runId:'first',keys:[key,key]})
    assert.deepEqual(saved,{count:1})
    assert.deepEqual(await send({type:'markDone',runId:'first',keys:[key]}),{count:0})
    for (const runId of ['first','second']) {
      const result = await send({type:'getResults',runId})
      assert.equal(result.checked,1)
      assert.equal(result.doneHidden,1)
      assert.deepEqual(result.allMatches,[])
    }
    const {jobs} = await send({type:'getDoneJobs'})
    assert.deepEqual(jobs,[{key,url,title:'A job',company:'Acme',doneAt:jobs[0].doneAt}])
    assert.equal(Number.isFinite(jobs[0].doneAt),true)

    await send({type:'restoreDone',key})
    const result = await send({type:'getResults',runId:'second'})
    assert.deepEqual(result.allMatches.map(row=>row.key),[key])
    assert.deepEqual(await send({type:'markDone',runId:'first',keys:[key]}),{count:1})
    await send({type:'clearHistory'})
    assert.equal((await send({type:'getResults',runId:'first'})).runId,null)
    assert.deepEqual((await send({type:'getDoneJobs'})).jobs.map(job=>job.key),[key])
    console.log('PASS v2 history migration, global done records, restoration and history clearing')
  } finally {
    await context.close()
    await rm(profile,{recursive:true,force:true})
  }
}
main().catch(error=>{console.error(error);process.exitCode=1})
