import test from 'node:test'
import assert from 'node:assert/strict'
import {fetchGooglePage, validateBrightData} from '../extension/lib/bright-data.mjs'

const credentials = {zone:'serp_api1',apiKey:'test-key'}
const posting = 'https://jobs.ashbyhq.com/spellbook.com/fdb0291c-6d1e-482b-94bc-b974e77ebb31'
const query = 'site:jobs.ashbyhq.com "Solutions Engineer"'

test('requests a US Google results page and returns only canonical Ashby posting links', async () => {
  const page = await fetchGooglePage(query, 2, credentials, async (endpoint, request) => {
    assert.equal(endpoint, 'https://api.brightdata.com/request')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.Authorization, 'Bearer test-key')
    const {zone, url, format} = JSON.parse(request.body)
    assert.equal(zone, 'serp_api1')
    assert.equal(format, 'raw')
    const search = new URL(url)
    assert.equal(search.searchParams.get('q'), query)
    assert.equal(search.searchParams.get('start'), '20')
    assert.equal(search.searchParams.get('gl'), 'us')
    assert.equal(search.searchParams.get('brd_json'), '1')
    assert.equal(search.searchParams.get('as_sitesearch'), 'jobs.ashbyhq.com')
    assert.equal(search.searchParams.get('as_epq'), 'Solutions Engineer')
    assert.equal(search.searchParams.get('udm'), '14')
    return Response.json({organic:[{link:posting+'?utm_source=search'},{link:posting},{link:'https://example.com/job'}]})
  })
  assert.deepEqual(page, {links:[posting], results:[{title:'',url:posting},{title:'',url:posting},{title:''}], exhausted:false})
})

test('accepts a JSON body envelope and a Google zero-results response', async () => {
  const data = {organic:[{link:posting}]}
  for (const body of [data, JSON.stringify(data)]) {
    assert.deepEqual(await fetchGooglePage(query, 2, credentials, async () => Response.json({body})), {links:[posting],results:[{title:'',url:posting}],exhausted:false})
  }
  assert.deepEqual(await fetchGooglePage(query, 2, credentials, async () => Response.json({general:{search_engine:'google',results_cnt:0}})), {links:[],exhausted:true})
  await assert.rejects(fetchGooglePage(query, 2, credentials, async () => new Response('<html>Unexpected</html>',{headers:{'Content-Type':'text/html'}})), /HTML.*page 3/i)
  await assert.rejects(fetchGooglePage(query, 2, credentials, async () => Response.json({body:'<html>Unexpected</html>'})), /HTML.*page 3/i)
  await assert.rejects(fetchGooglePage(query, 2, credentials, async () => Response.json({status_code:429,body:'Rate limit'})), /HTTP 429.*page 3/i)
  const end = {current_page:3,pages:[{page:1},{page:2}]}
  assert.deepEqual(await fetchGooglePage(query, 2, credentials, async () => Response.json({organic:data.organic,pagination:end})), {links:[posting],results:[{title:'',url:posting}],exhausted:true})
})

test('distinguishes empty pages, authentication, quota, and invalid responses', async () => {
  assert.deepEqual(await fetchGooglePage(query, 0, credentials, async () => Response.json({organic:[]})), {links:[],results:[],exhausted:true})
  await assert.rejects(fetchGooglePage(query, 0, credentials, async () => new Response('',{status:401})), /API key/i)
  await assert.rejects(fetchGooglePage(query, 0, credentials, async () => new Response('',{status:429})), /quota|rate/i)
  await assert.rejects(fetchGooglePage(query, 0, credentials, async () => Response.json({message:'Unexpected'})), /without organic results/i)
  await assert.rejects(fetchGooglePage(query, 10, credentials, async () => assert.fail('Must not request page 11')), /page/i)
})

test('validates local configuration without revealing a key in errors', () => {
  assert.deepEqual(validateBrightData({zone:' serp_api1 ',apiKey:' key '}), {zone:'serp_api1',apiKey:'key'})
  assert.throws(() => validateBrightData({zone:'serp_api1',apiKey:'abc\ndef'}), /API key/i)
  assert.throws(() => validateBrightData({zone:'zone with spaces',apiKey:'key'}), /zone/i)
})

test('collects Ashby destinations embedded in Google result links', async () => {
  const wrapped = '/url?url='+encodeURIComponent(posting+'?utm_source=google')
  const response = await fetchGooglePage(query, 0, credentials, async () => Response.json({organic:[
    {link:wrapped},
    {link:'https://www.google.com/goto?url=opaque',display_link:posting},
    {link:'https://example.com/url?url='+encodeURIComponent(posting)},
  ]}))
  assert.deepEqual(response.links,[posting])
})

test('retains Google’s validated next-page URL and its pagination parameters', async () => {
  const next = new URL('https://www.google.com/search')
  next.search = new URLSearchParams({q:query,start:'10',sstk:'page-token'})
  const first = await fetchGooglePage(query, 0, credentials, async () => Response.json({
    organic:[{link:posting}],pagination:{next_page_link:next.href},
  }))
  assert.equal(first.nextPageUrl,next.href)
  await fetchGooglePage(query, 1, {...credentials,nextPageUrl:first.nextPageUrl}, async (_endpoint,request) => {
    const url = new URL(JSON.parse(request.body).url)
    assert.equal(url.searchParams.get('sstk'),'page-token')
    assert.equal(url.searchParams.get('brd_json'),'1')
    assert.equal(url.searchParams.get('as_sitesearch'),'jobs.ashbyhq.com')
    return Response.json({organic:[]})
  })
  const unrelated = await fetchGooglePage(query, 0, credentials, async () => Response.json({
    organic:[{link:posting}],pagination:{next_page_link:next.href.replace('www.google.com','example.com')},
  }))
  assert.equal(unrelated.nextPageUrl,undefined)
})

test('identifies an off-site response before requesting additional pages', async () => {
  const response = await fetchGooglePage(query, 0, credentials, async () => Response.json({
    general:{query:'Solutions Engineer'},
    organic:[{title:'What is a solutions engineer?',link:'https://example.com/article'}],
  }))
  assert.deepEqual(response.links,[])
  assert.equal(response.querySent,query)
  assert.equal(response.queryReported,'Solutions Engineer')
  assert.match(response.searchError,/only results outside jobs\.ashbyhq\.com/)
  assert.equal(response.exhausted,true)
})

test('does not infer a posting from an opaque result and a company board', async () => {
  const result = await fetchGooglePage(query,0,credentials,async ()=>Response.json({organic:[
    {title:'Solutions Engineer @ Spellbook',link:'https://www.google.com/goto?url=opaque',display_link:'https://jobs.ashbyhq.com › spellbook.com'},
  ]}))
  assert.deepEqual(result.results,[{title:'Solutions Engineer @ Spellbook'}])
  assert.deepEqual(result.links,[])
  assert.equal(result.exhausted,false)
})
