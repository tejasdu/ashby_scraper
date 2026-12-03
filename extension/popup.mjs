import {$, action, counts, fill, poll, privacy, report, send, settings} from './ui.mjs'

let runId
function updateSource() {
  $('brightDataFields').hidden = $('source').value !== 'brightData'
}
async function refreshBrightData() {
  const {zone,hasKey} = await send('getBrightDataSettings')
  $('brightDataZone').value = zone
  $('brightDataKey').placeholder = hasKey ? 'Saved key available' : ''
}
async function refresh() {
  const s = await send('getStatus')
  runId = s.runId
  $('active').hidden = !runId
  const collecting = s.phase === 'collecting'
  $('phase').textContent = (collecting ? 'Collecting · ' : 'Latest shortlist · ') + s.settings.role
  $('counts').textContent = counts(s)
  $('resumeSearch').hidden = !collecting || s.source === 'brightData'
  $('finish').hidden = !collecting
  $('open').hidden = collecting && s.source !== 'brightData'
}
$('source').addEventListener('change',updateSource)
updateSource()
$('search').addEventListener('submit',async event => {
  event.preventDefault()
  if ($('start').disabled) return
  $('start').disabled = true
  try {
    const source = $('source').value
    const config = source === 'brightData' ? {zone:$('brightDataZone').value,apiKey:$('brightDataKey').value} : {}
    await send('start',{settings:settings($('role').value),source,...config})
    $('brightDataKey').value = ''
    await refreshBrightData()
    $('message').textContent = ''
    await refresh()
  } catch (error) { report(error) }
  finally { $('start').disabled = false }
})
action('clearBrightData',async () => {
  await send('clearBrightData')
  $('brightDataKey').value = ''
  await refreshBrightData()
  $('message').textContent = 'Saved Bright Data credentials cleared.'
})
action('resumeSearch',()=>send('resumeSearch',{runId}))
action('finish',async ()=>{ await send('finish',{runId}); await refresh() })
action('open',()=>chrome.tabs.create({url:chrome.runtime.getURL('results.html?runId='+encodeURIComponent(runId))}))
privacy(refresh)
try {
  fill((await send('getSettings')).settings)
  await refreshBrightData()
  $('start').disabled = false
  poll(refresh)
} catch (error) {
  report(['Unknown command.','Unregistered search page.'].includes(error.message)
    ? Error('Reload Ashby Job Shortlist in chrome://extensions, then reopen the popup.') : error)
}
