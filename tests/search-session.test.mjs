import test from 'node:test'
import assert from 'node:assert/strict'
import {createRun, collectPage, readBoard, pageCounts} from '../extension/lib/search-session.mjs'
import {checkPosting, shortlistRow} from '../extension/lib/history.mjs'
import {parseAshbyLink} from '../extension/lib/postings.mjs'
const settings = {role:'Data Analyst',days:30,minPay:75000,maxPay:100000,resume:''}
const link = (i, board='Acme') => 'https://jobs.ashbyhq.com/'+board+'/00000000-0000-0000-0000-'+String(i).padStart(12,'0')
const started = Date.parse('2026-12-03T20:45:00Z')
const page = (i=0) => 'https://www.google.com/search?q=site%3Ajobs.ashbyhq.com+%22Data+Analyst%22+after%3A2026-11-03&start='+i
const run = () => createRun('r', settings, 4, started)
test('the search query uses the selected posting window on the day the run starts', () => {
  const search = createRun('recent', {...settings,role:'Forward Deployed Engineer',days:31}, null, started)
  assert.equal(search.query,'site:jobs.ashbyhq.com "Forward Deployed Engineer" after:2026-11-02')
  assert.equal(search.started,started)
})
test('only the registered tab and query count, and reloads share a page', () => {
  const r = run()
  assert.throws(()=>collectPage(r,9,page(),[link(1)]))
  assert.throws(()=>collectPage(r,4,page().replace('Analyst','Other'),[link(1)]))
  assert.equal(collectPage(r,4,page(),[link(1),link(1)+'?x']).newLinks,1)
  assert.equal(collectPage(r,4,page()+'&extra=x',[link(1)]).newLinks,0)
  for(let i=1;i<10;i++) collectPage(r,4,page(i*10),[])
  assert.equal(r.phase,'finished')
  assert.equal(pageCounts(r).pages,10)
})
test('100 distinct links across multiple companies stop collection',async()=>{
  const r=run()
  const links=Array.from({length:102},(_,i)=>link(i,i%2?'one':'two'))
  collectPage(r,4,page(),links)
  assert.equal(r.phase,'finished')
  assert.equal(pageCounts(r).pending,100)
  const calls=[]
  const respond=async url=>{calls.push(url);return {ok:true,json:async()=>({jobs:links.filter(link=>link.includes('/'+new URL(url).pathname.split('/').pop()+'/')).map(jobUrl=>({jobUrl,title:'Data Analyst'}))})}}
  const groups=Object.groupBy(Object.values(r.items),item=>item.board)
  for(const [board,items] of Object.entries(groups)){
    const jobs=await readBoard(board,respond)
    assert.equal(items.filter(item=>jobs.has(item.key)).length,50)
  }
  assert.equal(calls.length,2)
  assert.match(calls[0],/includeCompensation=true/)
})
test('a failed board is unresolved and does not invalidate another board',async()=>{
  const fetchBoard=async url=>url.includes('/bad?')?{ok:false,status:503}:{ok:true,json:async()=>({jobs:[]})}
  const checks=await Promise.allSettled(['bad','good'].map(board=>readBoard(board,fetchBoard)))
  assert.deepEqual(checks.map(check=>check.status),['rejected','fulfilled'])
  assert.equal(checks[1].value.size,0)
})
test('dotted board slugs use the exact posting ID and preserve the board casing for lookup',async()=>{
  const r=run()
  const posting=link(1,'Spellbook.com')
  assert.equal(collectPage(r,4,page(),[posting+'?tracking']).newLinks,1)
  const [item]=Object.values(r.items)
  assert.equal(item.board,'Spellbook.com')
  assert.equal(item.url,posting)
  const jobs=await readBoard(item.board,async url=>{
    assert.equal(url,'https://api.ashbyhq.com/posting-api/job-board/Spellbook.com?includeCompensation=true')
    return {ok:true,json:async()=>({jobs:[{jobUrl:link(2,'spellbook.com'),title:'Data Analyst'},{jobUrl:link(1,'spellbook.com'),title:'Selected posting'}]})}
  })
  assert.equal(jobs.get(item.key).title,'Selected posting')
})
test('board slugs reject empty dot-separated segments and path escapes before fetching',async()=>{
  const unexpectedFetch=async()=>assert.fail('Invalid board slug was fetched')
  for (const board of ['.','..','.acme','acme.','acme..com','../acme','%2e%2e','acme\n']) {
    assert.equal(parseAshbyLink(link(1,board)),null)
    await assert.rejects(readBoard(board,unexpectedFetch),{message:'Invalid board name.'})
  }
})
test('saved facts survive failures, are reused unchanged, and updated or removed on success',async()=>{
  const identity=parseAshbyLink(link(2))
  const now=Date.parse('2026-12-03')
  const job={title:'Data Analyst',publishedAt:'2026-11-25',location:'United States',jobUrl:link(2)}
  const first=await checkPosting(identity,job,null,now)
  assert.equal((await checkPosting(identity,job,first,now+1)).facts,first.facts)
  const stale={...first,facts:{...first.facts,analysisVersion:undefined,payRanges:[{min:130000,max:140000}]}}
  const reanalyzed=await checkPosting(identity,job,stale,now+1)
  assert.equal(reanalyzed.fingerprint,first.fingerprint)
  assert.equal(shortlistRow(reanalyzed,first.fingerprint,settings,now).disposition,'match')
  assert.equal(shortlistRow(reanalyzed,first.fingerprint,settings,now).change,'Unchanged')
  assert.equal(shortlistRow(first,null,settings,now).change,'New')
  assert.equal(shortlistRow(first,null,settings,now).change,'New')
  assert.equal(shortlistRow(first,first.fingerprint,settings,now).change,'Unchanged')
  const changed=await checkPosting(identity,{...job,title:'Senior Data Analyst'},first,now)
  assert.equal(shortlistRow(changed,first.fingerprint,settings,now).change,'Updated')
  assert.equal(await checkPosting(identity,null,first,now),null)
  assert.equal(shortlistRow(first,null,{...settings,days:1},now).disposition,'excluded')
  assert.equal(shortlistRow(first,null,settings,now).change,'New')
})
test('malformed jobs or identities from another company do not mean a known job closed',async()=>{
  for (const jobs of [[{}],[{jobUrl:link(3,'Other')}],[{jobUrl:link(3),title:'Data Analyst'},null]]) {
    await assert.rejects(readBoard('Acme',async()=>({ok:true,json:async()=>({jobs})})))
  }
})
