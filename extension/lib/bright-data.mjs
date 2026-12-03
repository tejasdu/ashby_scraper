import {parseAshbyLink} from './postings.mjs'

export const googlePageLimit = 10

export function validateBrightData({zone, apiKey} = {}) {
  zone = typeof zone === 'string' ? zone.trim() : ''
  apiKey = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!/^[a-z0-9_-]{1,100}$/i.test(zone)) throw Error('Enter your Bright Data SERP zone name.')
  if (!/^[!-~]{1,4096}$/.test(apiKey)) throw Error('Enter your Bright Data API key.')
  return {zone, apiKey}
}

export async function fetchGooglePage(query, page, {zone, apiKey}, fetcher = fetch) {
  if (!Number.isInteger(page) || page < 0 || page >= googlePageLimit) throw Error('Invalid Google results page.')
  const url = new URL('https://www.google.com/search')
  url.search = new URLSearchParams({q:query, start:String(page*10), gl:'us', hl:'en', brd_json:'1'})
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

  const data = await response.json().catch(() => null)
  if (!Array.isArray(data?.organic)) throw Error('Bright Data returned an unexpected results format.')
  const links = data.organic.map(result=>parseAshbyLink(result?.link)?.url).filter(Boolean)
  return {links:[...new Set(links)], exhausted:data.organic.length===0}
}
