import {$, action, counts, fill, poll, privacy, report, send, settings} from './ui.mjs'
import {parseAshbyLink} from './lib/postings.mjs'

const runId = new URLSearchParams(location.search).get('runId')
let snapshot, initialized = false, all = false, previous = ''
function element(tag, text, className) {
  const node = document.createElement(tag)
  node.textContent = text
  if (className) node.className = className
  return node
}
function card(row) {
  const article = document.createElement('article')
  article.append(element('p',row.company+' · '+row.location,'company'),element('h3',row.title))
  const date = new Date(row.publishedAt).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'})
  article.append(element('p',row.change+' · Last published '+date,'meta'))
  const facts = element('div','','facts')
  facts.append(element('span',row.payLabel),element('span',row.experienceLabel))
  article.append(facts)
  if (row.reasons.length) article.append(element('p',row.reasons.join(' · '),'reasons'))
  const identity = parseAshbyLink(row.applyUrl)
  if (identity && identity.key === row.key) {
    const link = element('a','Apply','apply')
    link.href = identity.url+'/application'
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    article.append(link)
  }
  return article
}
let previousSources = ''
function renderSourceResults(query, pages = []) {
  $('sourceResults').hidden = !pages.length
  const signature = JSON.stringify([query,pages])
  if (previousSources === signature) return
  previousSources = signature
  $('sourcePages').replaceChildren(element('p','Query sent · '+query), ...pages.map(({page,results,queryReported}) => {
    const section = element('section','')
    const list = element('ol','')
    section.append(element('h3','Google page '+page))
    if (queryReported) section.append(element('p','Query reported by Bright Data · '+queryReported))
    section.append(list)
    for (const result of results) {
      const item = element('li','')
      const title = result.title || result.url || 'Untitled result'
      if (result.url) {
        const link = element('a',title)
        link.href = result.url
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        item.append(link)
      } else item.append(title)
      const check = result.check
      let status = result.problem || 'Exact Ashby posting URL unavailable in result'
      if (result.url) {
        if (check?.publishedAt) status = 'Checked · Published '+check.publishedAt.slice(0,10)
        else if (check?.missing) status = 'Posting missing from the Ashby board'
        else if (check?.status === 'failed') status = 'Ashby board check failed'
        else if (check?.status === 'incomplete') status = 'Publication date unavailable'
        else if (check?.status === 'pending') status = 'Waiting for Ashby check'
        else status = 'Posting not queued'
      }
      item.append(' · '+status)
      list.append(item)
    }
    return section
  }))
}
function render() {
  const s = snapshot
  $('title').textContent = s.runId ? s.settings.role : 'Search unavailable'
  $('progress').textContent = s.runId ? counts(s) : 'This search is no longer saved.'
  const notes = []
  const discovering = s.phase === 'collecting' && s.source === 'brightData'
  if (discovering) notes.push('Searching Google through Bright Data…')
  if (s.searchError) notes.push(s.searchError)
  if (s.pending) notes.push(s.pending+' checks pending')
  if (s.failed) notes.push(s.failed+' failed checks')
  if (s.incomplete) notes.push(s.incomplete+' postings with incomplete data')
  $('checks').textContent = notes.join(' · ')
  renderSourceResults(s.googleQuery,s.googleResults)
  $('retry').hidden = !s.failed
  $('filters').hidden = !s.runId
  $('new').textContent = 'New and updated ('+s.newUpdated.length+')'
  $('all').textContent = 'All matches ('+s.allMatches.length+')'
  $('new').setAttribute('aria-pressed',String(!all))
  $('all').setAttribute('aria-pressed',String(all))
  const rows = all ? s.allMatches : s.newUpdated
  const key = JSON.stringify([rows,all,s.allMatches.length,s.pending,discovering,s.collected])
  if (previous === key) return
  previous = key
  const content = document.createDocumentFragment()
  for (const [kind,label] of [['match','Matches'],['review','Location needs review']]) {
    const group = rows.filter(row=>row.disposition===kind)
    if (group.length) {
      const section = element('section','','group')
      section.append(element('h2',label),...group.map(card))
      content.append(section)
    }
  }
  if (!rows.length) {
    const message = discovering ? 'Looking for Ashby postings…'
      : s.pending ? 'Checking collected postings…'
      : s.runId && !s.collected ? 'No Ashby links collected.'
      : s.allMatches.length ? 'No new or updated postings.' : 'No matching postings.'
    content.append(element('p',message,'empty'))
  }
  $('rows').replaceChildren(content)
}
async function refresh() {
  snapshot = await send('getResults',{runId})
  if (!initialized) { fill(snapshot.settings); initialized = true }
  render()
}
for (const id of ['new','all']) action(id,()=>{all = id==='all'; render()})
action('retry',async ()=>{await send('retryFailures',{runId}); await refresh()})
$('filters').addEventListener('submit', async event => {
  event.preventDefault()
  $('update').disabled = true
  try {
    await send('reevaluate',{runId,settings:settings(snapshot.settings.role)})
    await refresh()
    $('message').textContent = 'Shortlist updated.'
  } catch (error) { report(error) }
  finally { $('update').disabled = false }
})
privacy(refresh)
poll(refresh)
