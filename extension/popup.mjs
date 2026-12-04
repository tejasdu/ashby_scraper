import {$, action, clearFieldErrorOnInput, counts, fill, poll, privacy, report, send, setFieldError, settings, validateForm} from './ui.mjs'

if (chrome.extension.getViews({type:'popup'}).includes(window)) {
  document.documentElement.classList.add('toolbar-popup')
}

let runId
let collecting = false
let starting = false
let shownKeyErrorFor
let editedKeyFor
function updateKey(hasSerperKey) {
  $('clearSerperKey').hidden = !hasSerperKey
  $('serperKey').required = !hasSerperKey
  $('serperKey').placeholder = hasSerperKey ? 'Saved key' : ''
}
async function refresh() {
  const s = await send('getStatus')
  runId = s.runId
  $('active').hidden = !runId
  collecting = s.phase === 'collecting'
  $('phase').textContent = (collecting ? 'Searching · ' : 'Latest shortlist · ') + s.settings.role
  $('counts').textContent = counts(s)
  const searchStatus = s.searchStatus ?? ''
  if ($('searchStatus').textContent !== searchStatus) $('searchStatus').textContent = searchStatus
  if (s.serperKeyError && runId !== shownKeyErrorFor && runId !== editedKeyFor && !$('serperKey').value) {
    setFieldError('serperKey',s.serperKeyError)
    shownKeyErrorFor = runId
  }
  $('finish').hidden = !collecting
  $('start').disabled = collecting || starting
}
const preferences = await send('getSettings')
fill(preferences.settings)
updateKey(preferences.hasSerperKey)
$('pageLimit').value = preferences.pageLimit ?? 2
clearFieldErrorOnInput($('search'))
$('serperKey').addEventListener('input',()=>{ editedKeyFor = runId })
$('search').addEventListener('submit',async event => {
  event.preventDefault()
  if (collecting || starting || !validateForm($('search'))) return
  starting = true
  $('start').disabled = true
  try {
    await send('start',{
      settings:settings($('role').value),
      serperKey:$('serperKey').value,
      pageLimit:$('pageLimit').valueAsNumber,
    })
    $('serperKey').value = ''
    updateKey(true)
    $('message').textContent = ''
    await refresh()
  } catch (error) { report(error) }
  finally {
    starting = false
    $('start').disabled = collecting
  }
})
action('finish',async ()=>{ await send('finish',{runId}); await refresh() })
action('open',()=>chrome.tabs.create({url:chrome.runtime.getURL('results.html?runId='+encodeURIComponent(runId))}))
action('openDone',()=>chrome.tabs.create({url:chrome.runtime.getURL('results.html?view=done')}))
action('clearSerperKey',async ()=>{
  await send('clearSerperKey')
  $('serperKey').value = ''
  setFieldError('serperKey','')
  updateKey(false)
  $('message').textContent = 'Saved Serper key cleared.'
})
privacy(refresh)
poll(refresh)
