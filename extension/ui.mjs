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
const salaryRangeError = 'Maximum pay must be at least the minimum pay.'
function fieldError(field) {
  const value = field.value.trim()
  const number = field.valueAsNumber
  switch (field.id) {
    case 'role':
      return !value || value.length > 200 ? 'Enter a job title of 1–200 characters.' : ''
    case 'pageLimit':
      return !Number.isInteger(number) || number < 1 || number > 10 ? 'Enter a whole number from 1 to 10.' : ''
    case 'serperKey':
      if (!value) return field.required ? 'Enter your Serper API key.' : ''
      if (value.length > 512) return 'Enter a Serper API key of 512 characters or fewer.'
      return /^[!-~]+$/.test(value) ? '' : 'Paste your Serper API key without spaces.'
    case 'days':
      return !Number.isSafeInteger(number) || number < 1 ? 'Enter a whole number of days, at least 1.' : ''
    case 'minPay':
      return !Number.isSafeInteger(number) || number < 0 ? 'Enter minimum pay in whole dollars, 0 or more.' : ''
    case 'maxPay':
      if (!Number.isSafeInteger(number) || number < 0) return 'Enter maximum pay in whole dollars, 0 or more.'
      return number < $('minPay').valueAsNumber ? salaryRangeError : ''
    case 'resume':
      return field.value.length > 200000 ? 'Use a resume shorter than 200,000 characters.' : ''
    default:
      return ''
  }
}
export function setFieldError(id, message) {
  const field = $(id)
  const feedback = $(id+'Error')
  if (!field || !feedback) return
  if (feedback.textContent !== message) feedback.textContent = message
  feedback.hidden = !message
  if (message) field.setAttribute('aria-invalid','true')
  else field.removeAttribute('aria-invalid')
}
export function validateForm(form) {
  let firstInvalid
  for (const field of form.querySelectorAll('input, textarea')) {
    const message = fieldError(field)
    setFieldError(field.id,message)
    if (message && !firstInvalid) firstInvalid = field
  }
  if (!firstInvalid) return true
  for (let disclosure = firstInvalid.closest('details'); disclosure; disclosure = disclosure.parentElement.closest('details')) {
    disclosure.open = true
  }
  firstInvalid.focus()
  return false
}
export function clearFieldErrorOnInput(form) {
  form.addEventListener('input',event=>{
    const field = event.target
    setFieldError(field.id,'')
    if (field.id === 'minPay' && $('maxPayError')?.textContent === salaryRangeError) {
      setFieldError('maxPay',fieldError($('maxPay')))
    }
  })
}
export function counts(s) {
  return s.pages+'/'+(s.pageLimit ?? 10)+' pages · '+s.collected+'/100 links · '+s.checked+' checked'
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
    if (!confirm('Clear all saved searches and posting history in this Chrome profile? Done jobs, search preferences, and resume will be kept.')) return
    await send('clearHistory')
    await after()
    $('message').textContent = 'Search history cleared.'
  })
}
