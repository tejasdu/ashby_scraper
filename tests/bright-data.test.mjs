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
    return Response.json({organic:[{link:posting+'?utm_source=search'},{link:posting},{link:'https://example.com/job'}]})
  })
  assert.deepEqual(page, {links:[posting], exhausted:false})
})

test('distinguishes empty pages, authentication, quota, and invalid responses', async () => {
  assert.deepEqual(await fetchGooglePage(query, 0, credentials, async () => Response.json({organic:[]})), {links:[],exhausted:true})
  await assert.rejects(fetchGooglePage(query, 0, credentials, async () => new Response('',{status:401})), /API key/i)
  await assert.rejects(fetchGooglePage(query, 0, credentials, async () => new Response('',{status:429})), /quota|rate/i)
  await assert.rejects(fetchGooglePage(query, 0, credentials, async () => Response.json({message:'Unexpected'})), /format/i)
  await assert.rejects(fetchGooglePage(query, 10, credentials, async () => assert.fail('Must not request page 11')), /page/i)
})

test('validates local configuration without revealing a key in errors', () => {
  assert.deepEqual(validateBrightData({zone:' serp_api1 ',apiKey:' key '}), {zone:'serp_api1',apiKey:'key'})
  assert.throws(() => validateBrightData({zone:'serp_api1',apiKey:'abc\ndef'}), /API key/i)
  assert.throws(() => validateBrightData({zone:'zone with spaces',apiKey:'key'}), /zone/i)
})
