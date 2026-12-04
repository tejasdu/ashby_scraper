// Exercise the unpacked extension with deterministic Serper and Ashby responses.
const assert = require('node:assert/strict')
const {mkdtemp, rm} = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright')

async function main() {
  const extension = path.resolve(__dirname, '../extension')
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ashby-ui-'))
  const context = await chromium.launchPersistentContext(profile, {
    executablePath:process.env.CHROME_PATH, headless:true,
    ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+extension, '--disable-extensions-except='+extension],
  })
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    const base = worker.url().replace(/\/[^/]+$/, '')
    const jobs = ['United States', 'Remote', 'United States', 'United States', 'United States', 'United States'].map((location,i) => ({
      title:'Data Analyst '+(i+1), location,
      descriptionPlain:i === 2 ? 'We do not offer visa sponsorship.' : i === 1 ? 'Python notebooks' : 'SQL dashboards',
      publishedAt:new Date(Date.now()-(i === 4 ? 45 : 2)*86400000).toISOString(),
      jobUrl:'https://jobs.ashbyhq.com/example.com/00000000-0000-4000-8000-00000000000'+i,
    }))
    await worker.evaluate(jobs => {
      const gate = new Promise(resolve => {globalThis.allowSecondPage = resolve})
      globalThis.requests = []
      globalThis.fetch = async (input, request) => {
        const url = new URL(input)
        if (url.href === 'https://google.serper.dev/search') {
          const body = JSON.parse(request.body)
          globalThis.requests.push({body, key:new Headers(request.headers).get('X-API-KEY')})
          if (body.page === 2) await gate
          if (body.page === 5) return Response.json({organic:[],credits:1})
          if (body.page === 6) return Response.json({organic:[{link:jobs[5].jobUrl}],credits:1})
          if (body.page === 7) return Response.json({organic:[{link:'https://example.com/job'}],credits:1})
          if (body.page !== 1) return Response.json({organic:[{link:jobs[0].jobUrl}],credits:1})
          return Response.json({organic:[
            ...jobs.slice(0,3).map(job=>({link:job.jobUrl})),
            {link:jobs[4].jobUrl},
            {link:jobs[0].jobUrl+'?ref=fixture'},
            {link:'https://www.google.com/goto?url=opaque'},
          ],credits:1})
        }
        if (url.href !== 'https://api.ashbyhq.com/posting-api/job-board/example.com?includeCompensation=true') {
          throw Error('Unexpected fetch')
        }
        if (new Headers(request.headers).has('X-API-KEY')) throw Error('Key reached Ashby')
        return Response.json({jobs})
      }
    }, jobs)
    const popup = await context.newPage()
    await popup.goto(base+'/popup.html')
    await popup.getByLabel('Role', {exact:true}).fill('Data Analyst')
    await popup.getByLabel('Serper API key').fill('fixture-secret')
    await popup.getByLabel('Maximum search pages').fill('10')
    await popup.getByText('Search preferences',{exact:true}).click()
    await popup.getByLabel('Posted within (days)').fill('31')
    await popup.getByLabel('Resume text').fill('SQL dashboards')

    async function openShortlist(page, button) {
      const [opened] = await Promise.all([
        context.waitForEvent('page', {timeout:5000}),
        page.getByRole('button',{name:button,exact:true}).click(),
      ])
      await opened.waitForURL(base+'/results.html?**')
      return opened
    }
    async function showSearchDetails(page) {
      const details = page.locator('#searchDetails')
      await details.waitFor({state:'visible',timeout:4000})
      assert.equal(await details.getAttribute('open'),null)
      assert.equal(await page.locator('#progress').isVisible(),false)
      await page.getByText('Search details',{exact:true}).click()
    }
    const results = await openShortlist(popup,'Start search')
    await results.getByRole('link',{name:'Apply',exact:true}).first().waitFor()
    await showSearchDetails(results)
    await results.getByText('1/10 pages · 4/100 links · 4 checked').waitFor()
    const hierarchy = await results.locator('#rows article').first().evaluate(card => {
      const role = card.querySelector('.job-role')
      const company = card.querySelector('h3.company')
      return role && company && role.textContent === 'Data Analyst 1' && company.textContent === 'example.com'
        && role.nextElementSibling === company
        && parseFloat(getComputedStyle(company).fontSize) > parseFloat(getComputedStyle(role).fontSize)
        && Number(getComputedStyle(company).fontWeight) > Number(getComputedStyle(role).fontWeight)
    })
    assert.equal(hierarchy,true,'Company should be more prominent, below the job title')
    const firstCheckbox = results.getByRole('checkbox',{name:'Select '+jobs[0].title,exact:true})
    await firstCheckbox.focus()
    await worker.evaluate(()=>allowSecondPage())
    await results.getByText('10/10 pages · 5/100 links · 5 checked').waitFor({timeout:5000})
    await results.getByText(/No results on Serper page 5/).waitFor()
    await results.getByText(/No direct Ashby links on Serper page 7/).waitFor()
    assert(await firstCheckbox.evaluate(input=>input === document.activeElement), 'A search update must preserve checkbox focus')
    const outcomes = await results.locator('#outcomes').innerText()
    assert.match(outcomes,/2 matches/)
    assert.match(outcomes,/1 needs? location review/)
    assert.match(outcomes,/2 excluded/)
    await results.getByText('Resume used',{exact:true}).waitFor()
    await results.locator('#rows article').filter({hasText:jobs[1].title}).getByText(/No keyword overlap/).waitFor()
    await results.getByText('Location needs review',{exact:true}).waitFor()
    await results.getByText(/Resume overlap:/).first().waitFor()
    const applyLinks = await results.getByRole('link',{name:'Apply',exact:true}).evaluateAll(links=>links.map(link=>link.href))
    assert.deepEqual(applyLinks, [jobs[0],jobs[5],jobs[1]].map(job=>job.jobUrl+'/application'))
    assert.equal(await results.locator('#rows').getByText(jobs[2].title,{exact:true}).count(),0)
    assert.equal(await results.locator('#rows').getByText(jobs[3].title,{exact:true}).count(),0)
    await results.getByText('Why postings were excluded',{exact:true}).click()
    await results.getByText(/1 · .*sponsorship/i).waitFor()
    await results.getByText('Review excluded postings',{exact:true}).click({timeout:3000})
    const audited=results.getByRole('link',{name:jobs[4].title+' @ example.com',exact:true})
    assert.equal(await audited.getAttribute('href'),jobs[4].jobUrl)
    await results.getByText(/Published outside the selected date range/,{exact:false}).last().waitFor()
    assert.equal(await results.getByRole('link',{name:jobs[2].title+' @ example.com',exact:true}).count(),0)
    await results.getByText(/10 Serper credits reported/).waitFor()
    const {current} = await worker.evaluate(()=>chrome.storage.local.get('current'))
    const after = new Date(current.started-31*86400000).toISOString().slice(0,10)
    const query = 'site:jobs.ashbyhq.com "Data Analyst" after:'+after
    await results.getByText(query,{exact:true}).waitFor()
    assert.deepEqual(await worker.evaluate(()=>globalThis.requests), Array.from({length:10},(_, i)=>i+1).map(page=>({
      body:{q:query,gl:'us',hl:'en',num:10,page},key:'fixture-secret',
    })))
    assert(context.pages().every(page=>!page.url().startsWith('https://www.google.com/')))

    await results.getByText('Search preferences',{exact:true}).click()
    await results.getByLabel('Posted within (days)').fill('1')
    await results.getByRole('button',{name:'Update shortlist'}).click()
    await results.getByText('No matching postings.').waitFor()
    await results.getByLabel('Posted within (days)').fill('30')
    await results.getByRole('button',{name:'Update shortlist'}).click()
    await results.getByRole('link',{name:'Apply',exact:true}).first().waitFor()
    await results.getByLabel('Posted within (days)').fill('60')
    await results.getByRole('button',{name:'Update shortlist'}).click()
    await results.locator('#rows').getByText(jobs[4].title,{exact:true}).waitFor()
    assert.equal(await audited.count(),0)
    assert.equal(await worker.evaluate(()=>globalThis.requests.length),10)
    await results.getByText(query,{exact:true}).waitFor()

    assert.equal(await popup.getByLabel('Serper API key').inputValue(),'')
    const second = await openShortlist(popup,'Start search')
    await showSearchDetails(second)
    await second.getByText(/No results on Serper page 5/).waitFor()
    await second.getByRole('link',{name:'Apply',exact:true}).first().waitFor({timeout:3000})
    await second.getByRole('button',{name:/New and updated/}).click()
    await second.waitForURL(/view=new/)
    await second.getByText('No new or updated postings.').waitFor()
    await second.reload()
    await second.getByText('No new or updated postings.').waitFor()
    await second.getByRole('button',{name:/All matches/}).click()
    await second.getByRole('link',{name:'Apply',exact:true}).first().waitFor()
    await second.getByRole('button',{name:'Clear resume'}).click()
    await second.getByText('No resume added',{exact:true}).waitFor()
    await second.getByText(/Resume overlap:/).first().waitFor({state:'detached'})
    assert.equal(await results.getByLabel('Resume text').inputValue(),'')
    assert.equal(await popup.getByLabel('Resume text').inputValue(),'')

    const selections = [jobs[0],jobs[5]].map(job=>second.getByRole('checkbox',{name:'Select '+job.title,exact:true}))
    const firstSelection=selections[0]
    await firstSelection.check()
    await second.locator('#selectedCount').getByText('1 selected',{exact:true}).waitFor()
    assert.equal(await second.locator('#selectionBar').evaluate(bar=>getComputedStyle(bar).position),'sticky')
    await second.getByRole('button',{name:'Clear selection',exact:true}).click()
    assert.equal(await firstSelection.isChecked(),false)
    for (const job of [jobs[0],jobs[5]]) {
      await second.getByRole('checkbox',{name:'Select '+job.title,exact:true}).check()
    }
    await second.locator('#selectedCount').getByText('2 selected',{exact:true}).waitFor()
    await second.getByRole('button',{name:'Mark selected done (2)',exact:true}).click()
    await second.locator('#rows').getByText(jobs[0].title,{exact:true}).waitFor({state:'detached'})
    await second.getByRole('button',{name:'Done jobs',exact:true}).click()
    await second.waitForURL(/view=done/)
    await second.getByRole('heading',{name:jobs[0].title,exact:true}).waitFor()
    await second.getByRole('heading',{name:jobs[5].title,exact:true}).waitFor()
    await second.goBack()
    await second.getByRole('link',{name:'Apply',exact:true}).first().waitFor()
    assert(!new URL(second.url()).searchParams.has('view'))

    await popup.getByLabel('Role',{exact:true}).fill('Analyst')
    const anotherRole = await openShortlist(popup,'Start search')
    await showSearchDetails(anotherRole)
    await anotherRole.getByText(/No results on Serper page 5/).waitFor()
    await anotherRole.locator('#rows').getByText(jobs[1].title,{exact:true}).waitFor()
    assert.equal(await anotherRole.locator('#rows').getByText(jobs[0].title,{exact:true}).count(),0)
    assert.equal(await anotherRole.locator('#rows').getByText(jobs[5].title,{exact:true}).count(),0)
    anotherRole.once('dialog', dialog=>dialog.accept())
    await anotherRole.getByRole('button',{name:'Clear history'}).click()
    await anotherRole.getByText('Search history cleared.').waitFor()

    const [done] = await Promise.all([
      context.waitForEvent('page'),
      popup.getByRole('button',{name:'Done jobs',exact:true}).click(),
    ])
    await done.waitForURL(base+'/results.html?view=done')
    await done.getByRole('heading',{name:jobs[0].title,exact:true}).waitFor()
    await done.getByRole('heading',{name:jobs[5].title,exact:true}).waitFor()
    await done.getByRole('button',{name:'Restore '+jobs[0].title+' to shortlist',exact:true}).click()
    await done.getByRole('heading',{name:jobs[0].title,exact:true}).waitFor({state:'detached'})

    await worker.evaluate(() => {
      const previousFetch = globalThis.fetch
      const held = new Promise(resolve => {globalThis.releaseStoppedPage = resolve})
      globalThis.fetch = async (input, request) => {
        if (String(input) === 'https://google.serper.dev/search' && JSON.parse(request.body).page === 2) {
          await held
        }
        return previousFetch(input, request)
      }
    })
    const stopped = await openShortlist(popup,'Start search')
    await showSearchDetails(stopped)
    await stopped.getByText(/Searching Serper page 2/).waitFor()
    await stopped.getByRole('button',{name:'Stop search'}).click()
    await worker.evaluate(()=>releaseStoppedPage())
    await stopped.getByText('Search stopped.',{exact:true}).waitFor()
    await stopped.getByText('1/10 pages · 4/100 links · 4 checked').waitFor()
    await stopped.locator('#rows').getByText(jobs[0].title,{exact:true}).waitFor()
    await popup.getByRole('button',{name:'Clear Serper key'}).click()
    await popup.getByText('Saved Serper key cleared.').waitFor()
    assert.equal(await popup.getByLabel('Serper API key').getAttribute('required'),'')
    console.log('PASS Serper shortlist, repeat matches, mark done across roles, clear history, restore, and stop')
  } finally { await context.close(); await rm(profile,{recursive:true,force:true}) }
}
main().catch(error=>{console.error(error);process.exitCode=1})
