import assert from 'node:assert/strict'
import test from 'node:test'
import {readSerperPage} from '../extension/lib/serper.mjs'

const query = 'site:jobs.ashbyhq.com "Solutions Engineer"'
const direct = 'https://jobs.ashbyhq.com/spellbook.com/fdb0291c-6d1e-482b-94bc-b974e77ebb31'

test('a Serper page returns only validated direct Ashby URLs and sends the key only to Serper', async () => {
  const result = await readSerperPage(query, 2, 'key', async (url, request) => {
    assert.equal(url, 'https://google.serper.dev/search')
    assert.equal(request.method, 'POST')
    assert.equal(request.redirect, 'error')
    assert.equal(request.credentials, 'omit')
    assert.equal(request.headers['X-API-KEY'], 'key')
    assert.deepEqual(JSON.parse(request.body), {q:query, gl:'us', hl:'en', num:10, page:2})
    return Response.json({organic:[
      {link:direct+'?utm_source=fixture'},
      {link:'https://www.google.com/goto?url=opaque'},
      {link:'https://jobs.ashbyhq.com/spellbook.com'},
      {link:'https://example.com'},
      {},
    ], credits:1})
  })
  assert.deepEqual(result, {links:[direct], organic:5, credits:1})
})

test('empty, malformed, and HTTP error responses are distinguishable', async () => {
  assert.deepEqual(await readSerperPage(query, 1, 'key',
    async () => Response.json({organic:[],credits:1})), {links:[],organic:0,credits:1})
  await assert.rejects(readSerperPage(query, 1, 'key',
    async () => Response.json({})), /missing organic results/i)
  await assert.rejects(readSerperPage(query, 1, 'key',
    async () => new Response('<html/>')), /invalid JSON/i)
  await assert.rejects(readSerperPage(query, 1, 'key',
    async () => new Response('key', {status:403})), /HTTP 403/)
})

test('only Serper authentication and permission errors get safe API key guidance', async () => {
  for (const [status, guidance] of [[401, /check.*api key/i], [403, /api key.*account.*access/i]]) {
    await assert.rejects(readSerperPage(query, 1, 'private-key-value',
      async () => new Response('private response body', {status})), error => {
      assert.match(error.serperKeyError, guidance)
      assert.match(error.message, new RegExp('HTTP '+status))
      assert.doesNotMatch(error.message+' '+error.serperKeyError, /private/i)
      return true
    })
  }
  for (const status of [400, 429, 500]) {
    await assert.rejects(readSerperPage(query, 1, 'key',
      async () => new Response(null, {status})), error => {
      assert.equal(error.serperKeyError, undefined)
      return true
    })
  }
})
