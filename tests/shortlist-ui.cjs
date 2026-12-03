// Exercise the unpacked extension with deterministic Google and Ashby responses.
const assert = require('node:assert/strict')
const {mkdtemp, rm} = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright')

async function main() {
  const extension = path.resolve(__dirname, '../extension')
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ashby-ui-'))
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH, headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--load-extension='+extension, '--disable-extensions-except='+extension]
  })
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    const base = worker.url().replace(/\/[^/]+$/, '')
    const jobs = ['United States', 'Remote'].map((location,i) => ({
      title: 'Data Analyst '+(i+1), location, descriptionPlain:'SQL dashboards',
      publishedAt:new Date(Date.now()-2*86400000).toISOString(),
      jobUrl:'https://jobs.ashbyhq.com/example/00000000-0000-4000-8000-00000000000'+i
    }))
    await worker.evaluate(jobs => {
      const gate = new Promise(resolve => globalThis.allowBoard = resolve)
      globalThis.brightRequests = []
      globalThis.fetch = async (input, init) => {
        if (input === 'https://api.brightdata.com/request') {
          const {zone,url} = JSON.parse(init.body)
          const params = new URL(url).searchParams
          brightRequests.push({zone,offset:params.get('start'),query:params.get('q'),authorized:init.headers.Authorization==='Bearer mock-key'})
          if (zone === 'quota_test' && params.get('start') === '10') return new Response('',{status:429})
          return Response.json({organic:jobs.map(job=>({link:job.jobUrl}))})
        }
        await gate
        return Response.json({jobs})
      }
    }, jobs)
    await context.route('https://www.google.com/search**', route => route.fulfill({
      contentType:'text/html', body:'<main id="search">'+jobs.map(job=>'<a href="'+job.jobUrl+'">'+job.title+'</a>').join(' ')+'</main>'
    }))
    const popup = await context.newPage()
    await popup.goto(base+'/popup.html').catch(()=>{})
    assert(await popup.getByLabel('Role', {exact:true}).count(), 'Toolbar popup must provide a role field')
    await popup.getByLabel('Role', {exact:true}).fill('Data Analyst')
    await popup.getByText('Search preferences',{exact:true}).click()
    await popup.getByLabel('Resume text').fill('SQL dashboards')
    async function clickForPage(page, name) {
      const [opened] = await Promise.all([context.waitForEvent('page'), page.getByRole('button',{name,exact:true}).click()])
      return opened
    }
    const google = await clickForPage(popup,'Start search')
    await google.waitForURL('https://www.google.com/search**')
    await popup.getByText('1/10 pages · 2/100 links · 0 checked').waitFor()
    const cdp = await context.newCDPSession(google)
    async function saved(newLinks) {
      const expected = 'Page 1 saved · '+newLinks+' new links. Ready for the next page.'
      for (let attempt=0; attempt<80; attempt++) {
        const tree = await cdp.send('DOM.getDocument',{depth:-1,pierce:true})
        if (JSON.stringify(tree).includes(expected)) return
        await new Promise(resolve=>setTimeout(resolve,100))
      }
      assert.fail('Missing Google page acknowledgement: '+expected)
    }
    await saved(2)
    await google.reload()
    await saved(0)
    await popup.getByRole('button',{name:'Resume search'}).click()
    const results = await clickForPage(popup,'Finish search')
    await results.getByText('2 checks pending').waitFor()
    await worker.evaluate(()=>allowBoard())
    await results.getByText('Location needs review',{exact:true}).waitFor()
    await results.getByText(/Resume overlap:/).first().waitFor()
    assert.equal(await results.getByRole('link',{name:'Apply',exact:true}).count(),2)
    await results.getByText('Search preferences',{exact:true}).click()
    await results.getByLabel('Posted within (days)').fill('1')
    await results.getByRole('button',{name:'Update shortlist'}).click()
    await results.getByText('No matching postings.').waitFor()
    await results.getByLabel('Posted within (days)').fill('30')
    await results.getByRole('button',{name:'Update shortlist'}).click()
    await results.getByRole('link',{name:'Apply',exact:true}).first().waitFor()
    await results.close()
    const firstShortlist = await clickForPage(popup,'Open shortlist')
    await firstShortlist.getByText('Search preferences',{exact:true}).click()
    assert.equal(await firstShortlist.getByLabel('Resume text').inputValue(),'SQL dashboards')
    const secondGoogle = await clickForPage(popup,'Start search')
    await secondGoogle.waitForURL('https://www.google.com/search**')
    await popup.getByText('1/10 pages · 2/100 links · 2 checked').waitFor()
    const second = await clickForPage(popup,'Finish search')
    await second.getByText('No new or updated postings.').waitFor()
    await second.getByRole('button',{name:/All matches/}).click()
    await second.getByRole('link',{name:'Apply',exact:true}).first().waitFor()
    await second.getByRole('button',{name:'Clear resume'}).click()
    await second.getByText(/Resume overlap:/).first().waitFor({state:'detached'})
    assert.equal(await firstShortlist.getByLabel('Resume text').inputValue(),'','Other shortlist must discard the cleared resume')
    assert.equal(await popup.getByLabel('Resume text').inputValue(),'','Popup must discard the cleared resume')
    await firstShortlist.getByRole('button',{name:'Update shortlist'}).click()
    await firstShortlist.getByText('Shortlist updated.').waitFor()
    assert.equal(await firstShortlist.getByText(/Resume overlap:/).count(),0)
    second.once('dialog', dialog=>dialog.accept())
    await second.getByRole('button',{name:'Clear history'}).click()
    await second.getByText('Search history cleared.').waitFor()
    await popup.getByLabel('Search source').selectOption('brightData')
    await popup.getByLabel('SERP zone').fill('serp_api1')
    await popup.getByLabel('Bright Data API key').fill('mock-key')
    const brightResults = await clickForPage(popup,'Start search')
    await brightResults.getByText('10/10 pages · 2/100 links · 2 checked').waitFor()
    assert.equal(await brightResults.getByRole('link',{name:'Apply',exact:true}).count(),2)
    const requests = await worker.evaluate(()=>brightRequests)
    assert.deepEqual(requests, Array.from({length:10},(_,page)=>({zone:'serp_api1',offset:String(page*10),query:'site:jobs.ashbyhq.com "Data Analyst"',authorized:true})))
    assert.equal(await popup.getByLabel('Bright Data API key').inputValue(),'')
    await popup.getByLabel('SERP zone').fill('quota_test')
    const partialResults = await clickForPage(popup,'Start search')
    await partialResults.getByText(/Bright Data reported a quota/).waitFor()
    await partialResults.getByRole('button',{name:/All matches/}).click()
    await partialResults.getByRole('link',{name:'Apply',exact:true}).first().waitFor()
    assert.deepEqual(await worker.evaluate(()=>brightRequests.slice(10).map(request=>request.offset)), ['0','10'])
    await popup.getByRole('button',{name:'Clear saved key and zone'}).click()
    await popup.getByText('Saved Bright Data credentials cleared.').waitFor()
    console.log('PASS manual and 10-page Bright Data searches, shortlist, local filters, repeat search and clearing data')
  } finally { await context.close(); await rm(profile,{recursive:true,force:true}) }
}
main().catch(error=>{console.error(error);process.exitCode=1})
