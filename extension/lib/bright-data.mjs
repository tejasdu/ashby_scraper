import {parseAshbyLink} from './postings.mjs'

export const googlePageLimit = 10

export function validateBrightData({zone, apiKey} = {}) {
  zone = typeof zone === 'string' ? zone.trim() : ''
  apiKey = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!/^[a-z0-9_-]{1,100}$/i.test(zone)) throw Error('Enter your Bright Data SERP zone name.')
  if (!/^[!-~]{1,4096}$/.test(apiKey)) throw Error('Enter your Bright Data API key.')
  return {zone, apiKey}
}

function readResultJson(body, pageNumber) {
  const text = body.trim()
  if (!text) throw Error('Bright Data returned an empty response on Google page '+pageNumber+'.')
  if (text.startsWith('<')) throw Error('Bright Data returned HTML on Google page '+pageNumber+'. Check that the SERP zone uses Parsed JSON.')
  try { return JSON.parse(text) } catch {
    throw Error('Bright Data returned non-JSON text on Google page '+pageNumber+'.')
  }
}

const googleOrigin = 'https://www.google.com'
const ashbyHost = 'jobs.ashbyhq.com'

function googleNextPage(value, query, page) {
  if (typeof value !== 'string' || value.length > 4096) return null
  const url = URL.parse(value,googleOrigin)
  if (url?.origin !== googleOrigin || url.pathname !== '/search' || url.username || url.password
    || url.searchParams.get('q') !== query || url.searchParams.get('start') !== String(page*10)) return null
  url.hash = ''
  return url
}

function postingFromResult({link,display_link:view} = {}) {
  const direct = parseAshbyLink(link)
  if (direct) return direct
  if (typeof link === 'string') {
    const wrapper = URL.parse(link,googleOrigin)
    if (wrapper?.origin === googleOrigin && ['/url','/goto'].includes(wrapper.pathname)) {
      const destination = parseAshbyLink(wrapper.searchParams.get('url')) || parseAshbyLink(wrapper.searchParams.get('q'))
      if (destination) return destination
    }
  }
  return parseAshbyLink(view)
}

function resultHost(result) {
  for (const value of [result?.link,result?.display_link]) {
    if (typeof value !== 'string') continue
    const host = URL.parse(value.trim().split(/\s+/,1)[0])?.hostname
    if (host && !/(^|\.)google\.com$/.test(host)) return host
  }
}

function boardFromResult(result) {
  for (const value of [result?.display_link,result?.link]) {
    if (typeof value !== 'string') continue
    const match = value.trim().match(/^(?:https:\/\/)?jobs\.ashbyhq\.com(?:\/|\s*[›»]\s*)([a-z0-9_][a-z0-9_.-]*)(?=$|[/?#\s›»])/i)
    if (match) return match[1]
  }
}

export async function fetchGooglePage(query, page, {zone, apiKey, nextPageUrl}, fetcher = fetch) {
  if (!Number.isInteger(page) || page < 0 || page >= googlePageLimit) throw Error('Invalid Google results page.')
  const url = googleNextPage(nextPageUrl,query,page) || new URL('/search',googleOrigin)
  const exactRole = query.match(/^site:jobs\.ashbyhq\.com "(.+)"$/)?.[1]
  const params = {q:query, as_sitesearch:ashbyHost, udm:'14', start:String(page*10), gl:'us', hl:'en', brd_json:'1'}
  if (exactRole) params.as_epq = exactRole
  for (const [key,value] of Object.entries(params)) {
    url.searchParams.set(key,value)
  }
  let response
  try {
    response = await fetcher('https://api.brightdata.com/request', {
      method:'POST',
      headers:{Authorization:'Bearer '+apiKey, 'Content-Type':'application/json'},
      body:JSON.stringify({zone,url:url.href,format:'raw'}),
      credentials:'omit',
      redirect:'error',
      signal:AbortSignal.timeout(20000),
    })
  } catch {
    throw Error('Bright Data could not be reached. Any results already found are saved.')
  }
  if (response.status === 401 || response.status === 403) throw Error('Bright Data rejected the API key or SERP zone. Check both in Search preferences.')
  if (response.status === 402 || response.status === 429) throw Error('Bright Data reported a quota, balance, or rate limit. Check your free-tier usage.')
  if (!response.ok) throw Error('Bright Data returned HTTP '+response.status+'. Any results already found are saved.')

  const pageNumber = page + 1
  let data = readResultJson(await response.text(),pageNumber)
  if (data && !Array.isArray(data.organic) && Object.hasOwn(data,'body')) {
    if (Number.isInteger(data.status_code) && data.status_code >= 400) {
      throw Error('Bright Data reported HTTP '+data.status_code+' for Google page '+pageNumber+'.')
    }
    data = typeof data.body === 'string' ? readResultJson(data.body,pageNumber) : data.body
  }
  const pagination = data?.pagination
  const lastPage = pagination?.current_page === pageNumber
    && Array.isArray(pagination.pages)
    && pagination.pages.every(entry => Number.isInteger(entry?.page) && entry.page <= pageNumber)
    && pagination.next_page == null && pagination.next_page_start == null && !pagination.next_page_link
  if (data?.general?.search_engine === 'google' && (data.general.results_cnt === 0 || lastPage) && data.organic == null) {
    return {links:[], exhausted:true}
  }
  if (!Array.isArray(data?.organic)) throw Error('Bright Data returned JSON without organic results or an end-of-results marker on Google page '+pageNumber+'.')
  const links = new Set()
  const results = data.organic.map(result => {
    const posting = postingFromResult(result ?? {})
    if (posting) links.add(posting.url)
    return {title:typeof result?.title === 'string' ? result.title.slice(0,240) : '', ...(posting && {url:posting.url})}
  })
  const destinations = [...new Set(data.organic.map(resultHost).filter(Boolean))]
  const allOffSite = !links.size && data.organic.length > 0 && data.organic.every(result => {
    const host = resultHost(result)
    return !boardFromResult(result) && host && host !== ashbyHost
  })
  const reported = data.general?.query
  const next = googleNextPage(pagination?.next_page_link,query,page+1)
  return {
    links:[...links], results, exhausted:allOffSite || data.organic.length===0 || lastPage,
    ...(next && !allOffSite && {nextPageUrl:next.href}),
    ...(typeof reported === 'string' && {querySent:query,queryReported:reported.slice(0,500)}),
    ...(allOffSite && {searchError:'Bright Data returned only results outside jobs.ashbyhq.com on Google page '+pageNumber+'. Search stopped. Returned domains: '+destinations.slice(0,10).join(', ')+'.'}),
  }
}
