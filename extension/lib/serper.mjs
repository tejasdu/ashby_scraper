import {parseAshbyLink} from './postings.mjs'

export async function readSerperPage(query, page, apiKey, fetcher = fetch) {
  let response
  try {
    response = await fetcher('https://google.serper.dev/search', {
      method:'POST',
      headers:{'X-API-KEY':apiKey, 'Content-Type':'application/json'},
      body:JSON.stringify({q:query, gl:'us', hl:'en', num:10, page}),
      credentials:'omit',
      redirect:'error',
      signal:AbortSignal.timeout(20000),
    })
  } catch {
    throw Error('Could not reach Serper.')
  }
  if (!response.ok) {
    const guidance = {
      401:'Check your Serper API key and try again.',
      403:'Verify that your Serper API key and account have search access.',
    }[response.status]
    const error = Error('Serper returned HTTP '+response.status+'.'+(guidance ? ' '+guidance : ''))
    if (guidance) error.serperKeyError = guidance
    throw error
  }
  const data = await response.json().catch(()=>{throw Error('Serper returned invalid JSON.')})
  if (!Array.isArray(data?.organic)) throw Error('Serper response is missing organic results.')
  const links = data.organic.map(result=>parseAshbyLink(result?.link)?.url).filter(Boolean)
  const credits = Number.isSafeInteger(data.credits) && data.credits >= 0 ? data.credits : null
  return {links, organic:data.organic.length, credits}
}
