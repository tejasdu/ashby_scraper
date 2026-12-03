import {readFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {checkPosting, shortlistRow} from '../extension/lib/history.mjs'
import {parseAshbyLink} from '../extension/lib/postings.mjs'
import {readBoard, validateSettings} from '../extension/lib/search-session.mjs'

export async function discoverSerper(role, pages, apiKey, fetcher = fetch, log = console.log) {
  const q = `site:jobs.ashbyhq.com "${role}"`
  const seen = new Map()
  let pagesWithGaps = 0
  for (let page = 1; page <= pages; page++) {
    const response = await fetcher('https://google.serper.dev/search', {
      method: 'POST',
      headers: {'X-API-KEY': apiKey, 'Content-Type': 'application/json'},
      body: JSON.stringify({q, gl: 'us', hl: 'en', num: 10, page}),
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    })
    if (!response.ok) throw Error(`Page ${page}: Serper returned HTTP ${response.status}.`)
    const {organic, credits} = await response.json()
    if (!Array.isArray(organic)) throw Error(`Page ${page}: response is missing organic results.`)

    const before = seen.size
    let direct = 0
    const rows = organic.map((result) => {
      const posting = parseAshbyLink(result?.link)
      if (posting) {
        const duplicate = seen.has(posting.key)
        direct++
        if (!duplicate) seen.set(posting.key, posting)
        return `${posting.url}${duplicate ? ' (duplicate)' : ''}`
      }
      const link = typeof result?.link === 'string' ? URL.parse(result.link) : null
      return link ? `No direct Ashby posting URL (${link.hostname})` : 'Missing or invalid link'
    })
    const newPostings = seen.size - before
    const creditLabel = Number.isFinite(credits) ? ` · ${credits} credit(s) reported` : ''
    log(`Page ${page}: ${organic.length} organic · ${direct} direct · ${newPostings} new${creditLabel}`)
    for (const [index, row] of rows.entries()) log(`  ${index + 1}. ${row}`)
    if (direct < organic.length || newPostings === 0) pagesWithGaps++
  }
  log(`Total: ${seen.size} unique Ashby postings across ${pages} requested pages.`)
  return {postings: [...seen.values()], pagesWithGaps}
}

export async function checkSerperPostings(postings, settings, fetcher = fetch, now = Date.now()) {
  const counts = {match:0, review:0, excluded:0, incomplete:0, missing:0, failed:0}
  const rows = []
  const failures = []
  const exclusions = new Map()
  const boards = Map.groupBy(postings, posting => posting.board.toLowerCase())
  for (const items of boards.values()) {
    const {board} = items[0]
    let jobs
    try {
      jobs = await readBoard(board, fetcher)
    } catch (error) {
      counts.failed += items.length
      failures.push({board, reason:error.message})
      continue
    }
    for (const item of items) {
      const record = await checkPosting(item, jobs.get(item.key), null, now)
      if (!record) {
        counts.missing++
        continue
      }
      const row = shortlistRow(record, null, settings, now)
      counts[row.disposition]++
      if (row.disposition === 'match' || row.disposition === 'review') rows.push(row)
      if (row.disposition === 'excluded') {
        for (const reason of row.reasons) exclusions.set(reason, (exclusions.get(reason) ?? 0) + 1)
      }
    }
  }
  rows.sort((a,b) => b.score - a.score || a.title.localeCompare(b.title) || a.key.localeCompare(b.key))
  return {counts, exclusions, failures, rows}
}

async function main() {
  const {values, positionals} = parseArgs({
    allowPositionals:true,
    options:{
      workflow:{type:'boolean'},
      links:{type:'string'},
      days:{type:'string'},
      'min-pay':{type:'string'},
      'max-pay':{type:'string'},
      resume:{type:'string'},
    },
  })
  const [role = 'Solutions Engineer', pagesArg = '2', ...extra] = positionals
  const pages = Number(pagesArg)
  if (!Number.isInteger(pages) || pages < 1 || pages > 10 || extra.length || (values.links && positionals.length > 1)) {
    throw Error('Usage: node scripts/serper-pagination.mjs "Solutions Engineer" [pages 1–10] [--workflow] [--links FILE]')
  }
  const settings = validateSettings({
    role,
    ...(values.days !== undefined && {days:Number(values.days)}),
    ...(values['min-pay'] !== undefined && {minPay:Number(values['min-pay'])}),
    ...(values['max-pay'] !== undefined && {maxPay:Number(values['max-pay'])}),
    ...(values.resume && {resume:await readFile(values.resume, 'utf8')}),
  })

  let postings
  let pagesWithGaps = 0
  if (values.links) {
    const urls = (await readFile(values.links, 'utf8')).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    const parsed = urls.map(parseAshbyLink)
    if (!urls.length || parsed.some(posting => !posting)) throw Error('Provide one direct Ashby posting URL per line.')
    postings = [...new Map(parsed.map(posting => [posting.key, posting])).values()]
    console.log(`Replaying ${postings.length} distinct Ashby URLs from file.`)
  } else {
    const apiKey = process.env.SERPER_API_KEY?.trim()
    if (!apiKey) throw Error('Set SERPER_API_KEY locally before running this probe.')
    const discovery = await discoverSerper(settings.role, pages, apiKey)
    postings = discovery.postings
    pagesWithGaps = discovery.pagesWithGaps
  }

  if (values.workflow || values.links) {
    const {counts, exclusions, failures, rows} = await checkSerperPostings(postings, settings)
    console.log(`Ashby: ${counts.match} matches · ${counts.review} location reviews · ${counts.excluded} excluded · ${counts.incomplete} incomplete · ${counts.missing} missing from board · ${counts.failed} failed checks`)
    for (const [reason, count] of [...exclusions].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${count} excluded · ${reason}`)
    }
    for (const row of rows) {
      console.log(`  ${row.disposition === 'review' ? 'Location review' : 'Match'} · ${row.title} @ ${row.company} · ${row.payLabel} · ${row.experienceLabel} · ${row.applyUrl}`)
    }
    for (const {board, reason} of failures) console.error(`  ${board}: ${reason}`)
    if (counts.failed) process.exitCode = 1
  }
  if (pagesWithGaps) throw Error(`${pagesWithGaps} page(s) had unresolved results or no new Ashby postings.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
