;(async function () {
  const pageUrl = location.href
  async function send(type,extra={}) {
    const result = await chrome.runtime.sendMessage({type,pageUrl,...extra})
    if (result?.error) throw Error(result.error)
    return result
  }
  let initial
  try {initial=await send('pageStatus')} catch {return}
  if (initial.phase !== 'collecting') return
  const host=document.createElement('div')
  host.style.cssText='all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483647'
  const panel=host.attachShadow({mode:'closed'})
  const style=document.createElement('style')
  style.textContent='section{box-sizing:border-box;width:min(340px,92vw);padding:16px;background:#fff;color:#192b25;border:1px solid #668477;border-radius:12px;box-shadow:0 4px 24px #18352b33;font:14px/1.5 system-ui}p{margin:6px 0}button{font:inherit;border:1px solid #527467;border-radius:6px;background:white;color:#173b2e;padding:4px 10px;margin:6px 8px 0 0;cursor:pointer}button:disabled{opacity:.5}'
  const section=document.createElement('section')
  const title=document.createElement('strong')
  title.textContent='Ashby Job Shortlist'
  const progress=document.createElement('p')
  const status=document.createElement('p')
  status.setAttribute('role','status')
  const retry=document.createElement('button')
  retry.textContent='Retry page'
  const finish=document.createElement('button')
  finish.textContent='Finish search'
  section.append(title,progress,status,retry,finish)
  panel.append(style,section)
  document.documentElement.append(host)
  function counts(state) {
    progress.textContent=state.pages+' / 10 pages · '+state.collected+' / 100 links · '+state.checked+' checked'
  }
  function done() {
    retry.hidden=true
    finish.disabled=true
    status.textContent='Search finished. Your shortlist is open.'
  }
  function resultLinks() {
    const results=document.querySelector('#search, #rso, main, [role="main"]')
    if (!results && !document.querySelector('#topstuff')) throw Error('Could not read Google results on this page.')
    const links=[]
    for (const anchor of results?.querySelectorAll('a[href]') ?? []) {
      if (!anchor.getClientRects().length || getComputedStyle(anchor).visibility==='hidden') continue
      const url=new URL(anchor.href,location.href)
      if (url.origin===location.origin && url.pathname==='/url') links.push(url.searchParams.get('q') || url.searchParams.get('url'))
      else if (url.origin===location.origin && url.pathname==='/goto' && anchor.querySelector('h3')
        && /https:\/\/jobs\.ashbyhq\.com(?=$|[\s/›])/i.test(anchor.innerText)) links.push(url.href)
      else if (url.origin==='https://jobs.ashbyhq.com') links.push(url.href)
    }
    return links
  }
  async function collect() {
    retry.hidden=true
    status.textContent='Saving links from this page…'
    try {
      const state=await send('collectPage',{links:resultLinks()})
      counts(state)
      if (state.phase==='finished') done()
      else {
        status.textContent='Page '+state.pageNumber+' saved · '+state.newLinks+' new links. Ready for the next page.'
        if (state.unresolved) {
          status.textContent+=' '+state.unresolved+' Google links could not be opened.'
          retry.hidden=false
        }
      }
    } catch(error) {
      status.textContent=error.message
      retry.hidden=false
    }
  }
  retry.onclick=collect
  finish.onclick=async()=>{
    finish.disabled=true
    try {counts(await send('finish')); done()}
    catch(error) {finish.disabled=false;status.textContent=error.message}
  }
  function changedPage() {
    if (location.href===pageUrl) return false
    status.textContent='Google changed pages. Reload this page to save its results.'
    retry.hidden=false
    retry.textContent='Reload page'
    retry.onclick=()=>location.reload()
    finish.disabled=true
    return true
  }
  window.navigation?.addEventListener('currententrychange',changedPage)
  window.addEventListener('popstate',changedPage)
  counts(initial)
  await collect()
  changedPage()
  const timer=setInterval(async()=>{
    if (changedPage() || finish.disabled || !host.isConnected) {clearInterval(timer);return}
    try {
      const state=await send('pageStatus')
      if (changedPage()) return
      counts(state)
      if (state.phase==='finished') done()
    } catch {if (!changedPage()) host.remove();clearInterval(timer)}
  },2000)
})()

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id === chrome.runtime.id && message.type === 'currentSearchUrl') reply(location.href)
})
