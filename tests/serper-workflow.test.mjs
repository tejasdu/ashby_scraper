import assert from 'node:assert/strict'
import test from 'node:test'
import {discoverSerper, checkSerperPostings} from '../scripts/serper-pagination.mjs'

const now = Date.parse('2026-12-03T15:00:00Z')
const board = 'spellbook.com'
const first = `https://jobs.ashbyhq.com/${board}/fdb0291c-6d1e-482b-94bc-b974e77ebb31`
const second = `https://jobs.ashbyhq.com/${board}/4d8a5268-715e-4459-998d-bb938847a819`
const unrelated = `https://jobs.ashbyhq.com/${board}/c5db93fd-9263-4fa4-8b44-58909e2b19cc`
const missing = 'https://jobs.ashbyhq.com/sample/ffce0272-5290-4459-998d-bb938847a819'

test('Serper results use the exact Ashby job IDs and apply the standard shortlist rules', async () => {
  const resultPages = [[first, missing], [
    `${first}?utm_source=sample`, second, 'https://www.google.com/goto?url=opaque',
  ]]
  const serper = await discoverSerper('Solutions Engineer', 2, 'fixture-key', async (url, request) => {
    assert.equal(url, 'https://google.serper.dev/search')
    assert.equal(request.headers['X-API-KEY'], 'fixture-key')
    const {q, page} = JSON.parse(request.body)
    assert.equal(q, 'site:jobs.ashbyhq.com "Solutions Engineer"')
    return Response.json({organic: resultPages[page - 1].map(link => ({link})), credits: 1})
  }, () => {})
  assert.equal(serper.pagesWithGaps, 1)
  assert.deepEqual(serper.postings.map(posting => posting.url), [first, missing, second])

  const boardsRequested = []
  const job = {title:'Solutions Engineer', location:'Remote, United States',
    descriptionPlain:'0-2 years of experience with Kubernetes. Base salary $85,000 to $95,000.',
    publishedAt:'2026-11-27T00:00:00Z'}
  const result = await checkSerperPostings(serper.postings, {role:'Solutions Engineer', resume:'Kubernetes'}, async (url, request) => {
    assert.equal(request.headers, undefined)
    boardsRequested.push(url)
    const jobs = url.includes(board) ? [
      {...job, jobUrl: unrelated},
      {...job, jobUrl: first},
      {...job, jobUrl: second, descriptionPlain: 'We do not offer visa sponsorship.'},
    ] : []
    return Response.json({jobs})
  }, now)
  assert.deepEqual(boardsRequested, [
    `https://api.ashbyhq.com/posting-api/job-board/${board}?includeCompensation=true`,
    'https://api.ashbyhq.com/posting-api/job-board/sample?includeCompensation=true',
  ])
  assert.deepEqual(result.rows.map(row => row.applyUrl), [first + '/application'])
  assert.ok(result.rows[0].reasons.some(reason => reason.includes('Resume overlap')))
  assert.deepEqual(result.counts, {match:1, review:0, excluded:1, incomplete:0, missing:1, failed:0})
  assert.equal([...result.exclusions.values()].reduce((sum, count) => sum + count, 0), 1)
})

test('Ashby board errors remain visible and other boards continue', async () => {
  const serper = await discoverSerper('Solutions Engineer', 1, 'fixture-key',
    async () => Response.json({organic:[{link:first},{link:missing}]}), () => {})
  const result = await checkSerperPostings(serper.postings, {role:'Solutions Engineer'}, async url =>
    url.includes(board) ? new Response(null, {status:503}) : Response.json({jobs:[]}), now)
  assert.equal(result.counts.failed, 1)
  assert.equal(result.counts.missing, 1)
  assert.deepEqual(result.failures, [{board, reason:'Board returned HTTP 503'}])
})
