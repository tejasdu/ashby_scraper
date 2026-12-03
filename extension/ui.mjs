import {validateSettings} from './lib/search-session.mjs'

export const $ = id => document.getElementById(id)
export async function send(type, payload = {}) {
  const result = await chrome.runtime.sendMessage({type, ...payload})
  if (result?.error) throw Error(result.error)
  return result
}
export function report(error) { $('message').textContent = error.message }
export function action(id, handler) {
  $(id).addEventListener('click', async () => {
    $(id).disabled = true
    $('message').textContent = ''
    try { await handler() } catch (error) { report(error) }
    finally { $(id).disabled = false }
  })
}
export function fill(settings) {
  for (const field of ['role','days','minPay','maxPay','resume']) {
    if ($(field)) $(field).value = settings[field]
  }
}
export function settings(role) {
  return validateSettings({role, days:$('days').valueAsNumber, minPay:$('minPay').valueAsNumber,
    maxPay:$('maxPay').valueAsNumber, resume:$('resume').value})
}
export function counts(s) {
  return s.pages+'/10 pages · '+s.collected+'/100 links · '+s.checked+' checked'
}
export function poll(load) {
  async function tick() {
    try { await load() } catch (error) { report(error) }
    setTimeout(tick,900)
  }
  tick()
}
// Clearing saved resume text also discards drafts in every open extension view.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.resumeClearGeneration) $('resume').value = ''
})

export function privacy(after) {
  action('clearResume',async () => {
    await send('clearResume')
    $('resume').value = ''
    await after()
    $('message').textContent = 'Saved resume cleared.'
  })
  action('clearHistory',async () => {
    if (!confirm('Clear all saved searches and posting history in this Chrome profile? Your search preferences and resume will be kept.')) return
    await send('clearHistory')
    await after()
    $('message').textContent = 'Search history cleared.'
  })
}
