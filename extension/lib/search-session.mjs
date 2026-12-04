import {isValidAshbyBoard, parseAshbyLink, publicationCutoff} from './postings.mjs'

export const defaults = {role:'', days:30, minPay:75000, maxPay:100000, resume:''}

export function validateSettings(input) {
  const settings = {...defaults, ...input}
  if (typeof settings.role !== 'string' || !settings.role.trim() || settings.role.length > 200) throw Error('Enter a role of 1–200 characters.')
  if (typeof settings.resume !== 'string' || settings.resume.length > 200000) throw Error('Resume text exceeds 200,000 characters.')
  for (const key of ['days','minPay','maxPay']) {
    if (!Number.isSafeInteger(settings[key]) || settings[key] < (key === 'days' ? 1 : 0)) throw Error('Enter valid date and salary values.')
  }
  if (settings.minPay > settings.maxPay) throw Error('Minimum pay exceeds maximum pay.')
  const {role,days,minPay,maxPay,resume} = settings
  return {role:role.trim().replace(/\s+/g,' '), days,minPay,maxPay,resume}
}

export function createRun(id, settings, tabId, started = Date.now()) {
  const {resume, ...filters} = settings
  const cutoff = new Date(publicationCutoff(filters,started))
  const year = cutoff.getUTCFullYear()
  const after = year >= 1 && year <= 9999 ? ' after:'+cutoff.toISOString().slice(0,10) : ''
  const query = 'site:jobs.ashbyhq.com "'+filters.role+'"'+after
  return {id, settings:filters, tabId, query, phase:'collecting', pages:[], items:{}, started, opened:false}
}

export function pageOffset(run, tabId, url) {
  const page = new URL(url)
  if (tabId !== run.tabId || page.origin !== 'https://www.google.com' || page.pathname !== '/search' || page.searchParams.get('q') !== run.query) throw Error('This page is outside the active search.')
  const start = page.searchParams.get('start') ?? '0'
  if (!/^\d+$/.test(start) || !Number.isSafeInteger(Number(start))) throw Error('Invalid Google page offset.')
  return Number(start)
}

export function pageCounts(run) {
  const items = Object.values(run.items)
  const failed = items.filter(item => item.status === 'failed').length
  const pending = items.filter(item => item.status === 'pending').length
  return {phase:run.phase,pages:run.pages.length,collected:items.length,checked:items.length-failed-pending,failed,pending,incomplete:items.filter(item=>item.status==='incomplete').length}
}

export function collectPage(run, tabId, url, links) {
  const offset = pageOffset(run,tabId,url)
  let newLinks = 0
  if (run.phase === 'collecting') {
    if (!run.pages.includes(offset)) run.pages.push(offset)
    let total = Object.keys(run.items).length
    for (const link of links) {
      const identity = parseAshbyLink(link)
      if (!identity || run.items[identity.key]) continue
      run.items[identity.key] = {...identity,status:'pending'}
      newLinks++
      if (++total >= 100) break
    }
    if (total >= 100 || run.pages.length >= 10) run.phase = 'finished'
  }
  return {...pageCounts(run),newLinks,pageNumber:run.pages.indexOf(offset)+1}
}

export async function readBoard(board, fetcher = fetch) {
  if (!isValidAshbyBoard(board)) throw Error('Invalid board name.')
  const response = await fetcher('https://api.ashbyhq.com/posting-api/job-board/'+encodeURIComponent(board)+'?includeCompensation=true',{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000)})
  if (!response.ok) throw Error('Board returned HTTP '+response.status)
  const {jobs} = await response.json()
  if (!Array.isArray(jobs)) throw Error('Unrecognized board response.')
  const matches = new Map()
  for (const job of jobs) {
    const identity = parseAshbyLink(job?.jobUrl)
    if (!identity || identity.board.toLowerCase() !== board.toLowerCase() || !job.title?.trim?.()) {
      throw Error('Board returned a malformed posting or an unexpected company.')
    }
    if (job.isListed === false) continue
    const {title,company,companyName,location,secondaryLocations,address,descriptionPlain,
      publishedAt,compensation,isRemote,workplaceType} = job
    matches.set(identity.key,{title,company,companyName,location,secondaryLocations,address,
      descriptionPlain,publishedAt,compensation,isRemote,workplaceType})
  }
  return matches
}
