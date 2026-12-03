import {$, action, counts, fill, poll, privacy, report, send, settings} from './ui.mjs'

let runId
async function refresh() {
  const s = await send('getStatus')
  runId = s.runId
  $('active').hidden = !runId
  const collecting = s.phase === 'collecting'
  $('phase').textContent = (collecting ? 'Collecting · ' : 'Latest shortlist · ') + s.settings.role
  $('counts').textContent = counts(s)
  $('resumeSearch').hidden = $('finish').hidden = !collecting
  $('open').hidden = collecting
}
fill((await send('getSettings')).settings)
$('search').addEventListener('submit',async event => {
  event.preventDefault()
  $('start').disabled = true
  try {
    await send('start',{settings:settings($('role').value)})
    $('message').textContent = ''
    await refresh()
  } catch (error) { report(error) }
  finally { $('start').disabled = false }
})
action('resumeSearch',()=>send('resumeSearch',{runId}))
action('finish',async ()=>{ await send('finish',{runId}); await refresh() })
action('open',()=>chrome.tabs.create({url:chrome.runtime.getURL('results.html?runId='+encodeURIComponent(runId))}))
privacy(refresh)
poll(refresh)
