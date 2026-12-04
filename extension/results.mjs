import {$, action, clearFieldErrorOnInput, counts, fill, poll, privacy, report, send, settings, validateForm} from './ui.mjs'
import {parseAshbyLink} from './lib/postings.mjs'

const params = new URLSearchParams(location.search)
const runId = params.get('runId')
const selected = new Set()
function readView() {
  const value = new URLSearchParams(location.search).get('view')
  return value === 'done' || value === 'new' ? value : 'all'
}
let view = readView()
let snapshot, doneJobs, initialized = false, marking = false
let previous = '', previousAudit = '', refreshVersion = 0
function element(tag, text, className) {
  const node = document.createElement(tag)
  node.textContent = text
  if (className) node.className = className
  return node
}
function findControl(container, key, action) {
  return container.querySelector('[data-job-key="'+CSS.escape(key)+'"] [data-job-action="'+CSS.escape(action)+'"]')
}
function replaceJobList(container, ...content) {
  const active = document.activeElement
  const row = container.contains(active) && active.closest('[data-job-key]')
  const action = active?.dataset.jobAction
  const index = row && [...container.querySelectorAll('[data-job-key]')].indexOf(row)
  container.replaceChildren(...content)
  if (!row || !action) return
  const control = findControl(container,row.dataset.jobKey,action)
  const alternatives = container.querySelectorAll('[data-job-action="'+CSS.escape(action)+'"]')
  const next = control ?? alternatives[Math.min(index,alternatives.length-1)] ?? $(view)
  next.focus({preventScroll:true})
}
function card(row, resumeUsed) {
  const article = document.createElement('article')
  article.dataset.jobKey = row.key
  article.append(element('p',row.title,'job-role'),element('h3',row.company,'company'))
  const date = new Date(row.publishedAt).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'})
  article.append(element('p',row.location+' · '+row.change+' · Last published '+date,'meta'))
  const facts = element('div','','facts')
  facts.append(element('span',row.payLabel),element('span',row.experienceLabel))
  article.append(facts)
  const resumeEvidence = row.reasons.find(reason=>reason.startsWith('Resume overlap:'))
  const reasons = row.reasons.filter(reason=>!reason.startsWith('Resume overlap:'))
  if (reasons.length) article.append(element('p',reasons.join(' · '),'reasons'))
  if (resumeUsed) article.append(element('p',resumeEvidence ?? 'No keyword overlap','resume-evidence'))
  const identity = parseAshbyLink(row.applyUrl)
  if (identity && identity.key === row.key) {
    const link = element('a','Apply','apply')
    link.href = identity.url+'/application'
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.dataset.jobAction = 'apply'
    article.append(link)
  }
  const label = element('label','Select','job-selection')
  const checkbox = element('input','')
  checkbox.type = 'checkbox'
  checkbox.setAttribute('aria-label','Select '+row.title)
  checkbox.dataset.jobAction = 'select'
  checkbox.checked = selected.has(row.key)
  checkbox.addEventListener('change',()=>{
    if (checkbox.checked) selected.add(row.key)
    else selected.delete(row.key)
    updateSelectionBar()
  })
  label.prepend(checkbox)
  article.append(label)
  return article
}
function doneCard(job) {
  const article = element('article','')
  article.dataset.jobKey = job.key
  const title = element('h3',job.title)
  const identity = parseAshbyLink(job.url)
  if (identity?.key === job.key) {
    const link = element('a',job.title)
    link.href = identity.url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.dataset.jobAction = 'open'
    title.replaceChildren(link)
  }
  article.append(element('p',job.company,'company'),title)
  const date = new Date(job.doneAt).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'})
  article.append(element('p','Marked done '+date,'meta'))
  const restore = element('button','Restore to shortlist','restore-job')
  restore.setAttribute('aria-label','Restore '+job.title+' to shortlist')
  restore.dataset.jobAction = 'restore'
  restore.addEventListener('click',async ()=>{
    if (restore.getAttribute('aria-disabled') === 'true') return
    restore.setAttribute('aria-disabled','true')
    try {
      await send('restoreDone',{key:job.key})
      await refresh()
      $('doneMessage').textContent = 'Job restored.'
    } catch (error) {
      $('doneMessage').textContent = error.message
      restore.removeAttribute('aria-disabled')
    }
  })
  article.append(restore)
  return article
}
function updateSelectionBar() {
  const active = selected.size > 0
  $('selectionBar').classList.toggle('has-selection',active)
  $('selectedCount').hidden = !active
  setText('selectedCount',active ? selected.size+' selected' : '')
  $('clearSelection').hidden = !active
  $('clearSelection').disabled = marking
  setText('markDone','Mark selected done'+(active ? ' ('+selected.size+')' : ''))
  $('markDone').disabled = !active
  $('markDone').setAttribute('aria-disabled',String(marking || !active))
}
function selectFocus(key) {
  const first = $('rows').querySelector('[data-job-action="select"]')
  const target = (key && findControl($('rows'),key,'select')) || first || $(view)
  target.focus()
}
function setText(id, text) {
  const node = $(id)
  if (node.textContent !== text) node.textContent = text
}
function auditItem(row) {
  const item = element('li','')
  item.dataset.jobKey = row.key
  const identity = parseAshbyLink(row.applyUrl)
  const title = row.title+' @ '+row.company
  if (identity && identity.key === row.key) {
    const link = element('a',title)
    link.href = identity.url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.dataset.jobAction = 'audit'
    item.append(link)
  } else {
    item.append(element('strong',title))
  }
  const facts = ['Published '+(row.publishedAt ?? 'date unavailable'),row.location,row.payLabel,row.experienceLabel]
  item.append(element('p',facts.join(' · '),'meta'),element('p',row.reasons.join(' · ')))
  return item
}
function renderAudit(s) {
  const exclusions = Object.entries(s.exclusions ?? {}).sort((a,b)=>b[1]-a[1])
  const audit = s.auditRows ?? []
  const cutoff = new Date(s.cutoff)
  const hidden = (s.excluded ?? 0)-audit.length
  $('exclusionDetails').hidden = !exclusions.length
  $('auditDetails').hidden = !audit.length
  $('cutoff').textContent = Number.isFinite(cutoff.getTime()) ? 'Publication cutoff · '+cutoff.toISOString() : ''
  $('hiddenExclusions').textContent = hidden ? hidden+' postings hidden under your eligibility rules.' : ''
  const key = JSON.stringify([exclusions,audit])
  if (key === previousAudit) return
  previousAudit = key
  $('exclusions').replaceChildren(...exclusions.map(([reason,count])=>element('li',count+' · '+reason)))
  replaceJobList($('auditRows'),...audit.map(auditItem))
}
function render() {
  const s = snapshot
  const isDone = view === 'done'
  $('title').textContent = isDone ? 'Done jobs' : s.runId ? s.settings.role : 'Search unavailable'
  $('summary').hidden = isDone
  $('filters').hidden = isDone || !s.runId
  setText('new','New and updated ('+s.newUpdated.length+')')
  setText('all','All matches ('+s.allMatches.length+')')
  for (const id of ['all','new','done']) $(id).setAttribute('aria-pressed',String(view === id))
  if (isDone) {
    $('exclusionDetails').hidden = true
    $('selectionBar').hidden = true
    const key = JSON.stringify([view,doneJobs])
    if (previous === key) return
    previous = key
    const rows = doneJobs?.length ? doneJobs.map(doneCard)
      : [element('p',doneJobs ? 'No jobs marked done.' : 'Loading done jobs…','empty')]
    replaceJobList($('rows'),...rows)
    return
  }
  const reviews = s.allMatches.filter(row=>row.disposition === 'review').length
  const matches = s.allMatches.length - reviews
  setText('outcomes',s.runId ? [
    matches+' '+(matches === 1 ? 'match' : 'matches'),
    reviews+' '+(reviews === 1 ? 'needs' : 'need')+' location review',
    (s.excluded ?? 0)+' excluded',
  ].join(' · ') : 'This search is no longer saved.')
  setText('resumeStatus',s.resumeUsed ? 'Resume used' : 'No resume added')
  $('resumeStatus').hidden = !s.runId
  $('searchDetails').hidden = !s.runId
  setText('progress',s.runId ? counts(s) : '')
  setText('searchStatus',s.searchStatus ?? '')
  $('settingsLink').hidden = !s.serperKeyError
  setText('query',s.query ?? '')
  const notes = []
  if (s.pending) notes.push(s.pending+' checks pending')
  if (s.failed) notes.push(s.failed+' failed checks')
  if (s.incomplete) notes.push(s.incomplete+' postings with incomplete data')
  if (s.missing) notes.push(s.missing+' postings missing from their Ashby board')
  if (s.excluded) notes.push(s.excluded+' postings excluded')
  if (s.doneHidden) notes.push(s.doneHidden+' marked done')
  if (s.emptySerperPages?.length) {
    notes.push('No results on Serper '+(s.emptySerperPages.length === 1 ? 'page ' : 'pages ')+s.emptySerperPages.join(', '))
  }
  if (s.serperPagesWithoutAshbyLinks?.length) {
    notes.push('No direct Ashby links on Serper '+(s.serperPagesWithoutAshbyLinks.length === 1 ? 'page ' : 'pages ')+s.serperPagesWithoutAshbyLinks.join(', '))
  }
  if (s.skippedSearchResults) notes.push(s.skippedSearchResults+' results without a direct Ashby posting URL')
  if (s.serperCredits != null) notes.push(s.serperCredits+' Serper credits reported')
  setText('checks',notes.join(' · '))
  renderAudit(s)
  $('stop').hidden = s.phase !== 'collecting'
  $('retry').hidden = !s.failed
  const rows = view === 'all' ? s.allMatches : s.newUpdated
  for (const jobKey of selected) if (!rows.some(row=>row.key === jobKey)) selected.delete(jobKey)
  $('selectionBar').hidden = !rows.length
  updateSelectionBar()
  const key = JSON.stringify([rows,view,s.resumeUsed,!rows.length && [s.allMatches.length,s.phase,s.pending,s.collected,s.doneHidden]])
  if (previous === key) return
  previous = key
  const content = document.createDocumentFragment()
  for (const [kind,label] of [['match','Matches'],['review','Location needs review']]) {
    const group = rows.filter(row=>row.disposition===kind)
    if (group.length) {
      const section = element('section','','group')
      section.append(element('h2',label),...group.map(row=>card(row,s.resumeUsed)))
      content.append(section)
    }
  }
  if (!rows.length) {
    const message = s.phase === 'collecting' ? 'Searching for postings…'
      : s.pending ? 'Checking collected postings…'
      : s.runId && !s.collected ? 'No Ashby links collected. No postings were checked.'
      : s.allMatches.length ? 'No new or updated postings.'
      : s.doneHidden ? 'No matching jobs left to review.' : 'No matching postings.'
    content.append(element('p',message,'empty'))
  }
  replaceJobList($('rows'),content)
}
async function refresh() {
  const version = ++refreshVersion
  const [next, done] = await Promise.all([
    send('getResults',{runId}),
    view === 'done' ? send('getDoneJobs') : undefined,
  ])
  if (version !== refreshVersion) return
  snapshot = next
  if (done) doneJobs = done.jobs
  if (!initialized) { fill(snapshot.settings); initialized = true }
  render()
}
async function changeView(id, recordHistory = true) {
  if (id === view) return
  if (recordHistory) {
    const url = new URL(location.href)
    if (id === 'all') url.searchParams.delete('view')
    else url.searchParams.set('view',id)
    history.pushState(null,'',url)
  }
  view = id
  selected.clear()
  $('doneMessage').textContent = ''
  if (snapshot) render()
  await refresh()
}
for (const id of ['new','all','done']) action(id,()=>changeView(id))
window.addEventListener('popstate',()=>changeView(readView(),false).catch(report))
$('clearSelection').addEventListener('click',()=>{
  const first = selected.values().next().value
  for (const key of selected) {
    const checkbox = findControl($('rows'),key,'select')
    if (checkbox) checkbox.checked = false
  }
  selected.clear()
  updateSelectionBar()
  selectFocus(first)
})
$('markDone').addEventListener('click',async ()=>{
  if (marking || !selected.size) return
  const keys = [...selected]
  marking = true
  updateSelectionBar()
  try {
    const {count} = await send('markDone',{runId:snapshot.runId,keys})
    for (const key of keys) selected.delete(key)
    await refresh()
    if (document.activeElement === $('markDone') || document.activeElement === document.body) selectFocus()
    $('doneMessage').textContent = count ? 'Marked '+count+' '+(count === 1 ? 'job' : 'jobs')+' done.' : 'These jobs are already marked done.'
  } catch (error) {
    $('doneMessage').textContent = error.message
  } finally {
    marking = false
    updateSelectionBar()
  }
})
action('retry',async ()=>{await send('retryFailures',{runId}); await refresh()})
action('stop',async ()=>{await send('finish',{runId}); await refresh()})
$('filters').addEventListener('submit', async event => {
  event.preventDefault()
  if (!validateForm($('filters'))) return
  $('update').disabled = true
  try {
    await send('reevaluate',{runId,settings:settings(snapshot.settings.role)})
    await refresh()
    $('message').textContent = 'Shortlist updated.'
  } catch (error) { report(error) }
  finally { $('update').disabled = false }
})
clearFieldErrorOnInput($('filters'))
privacy(refresh)
poll(refresh)
