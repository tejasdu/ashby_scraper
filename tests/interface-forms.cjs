// Check responsive layout and inline validation in the unpacked extension.
const assert = require('node:assert/strict')
const {mkdtemp, rm} = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright')

async function main() {
  const extension = path.resolve(__dirname, '../extension')
  const profile = await mkdtemp(path.join(os.tmpdir(), 'ashby-forms-'))
  const context = await chromium.launchPersistentContext(profile, {
    executablePath:process.env.CHROME_PATH, headless:true,
    viewport:{width:320,height:740},
    ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+extension, '--disable-extensions-except='+extension],
  })
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    const base = worker.url().replace(/\/[^/]+$/, '')
    await worker.evaluate(() => {
      globalThis.serperCalls = 0
      globalThis.fetch = async (input, request) => {
        if (String(input) !== 'https://google.serper.dev/search') throw Error('Unexpected fetch')
        globalThis.serperCalls++
        return new Headers(request.headers).get('X-API-KEY') === 'rejected-key'
          ? new Response(null,{status:401})
          : Response.json({organic:[],credits:1})
      }
    })
    const popup = await context.newPage()
    await popup.goto(base+'/popup.html')
    const viewport = await popup.evaluate(()=>({
      width:document.documentElement.clientWidth,
      content:document.documentElement.scrollWidth,
    }))
    assert.equal(viewport.content,viewport.width,'Popup must fit a 320px viewport without horizontal scrolling')

    const role = popup.getByLabel('Role',{exact:true})
    const key = popup.getByLabel('Serper API key')
    const submit = popup.getByRole('button',{name:'Start search',exact:true})
    await role.fill('Data Analyst')
    await key.fill('contains whitespace')
    await submit.click()
    await popup.locator('#serperKeyError').waitFor()
    assert.match(await popup.locator('#serperKeyError').innerText(),/key/i)
    await assertFieldError(key,'serperKeyError',true)

    await key.fill('rejected-key')
    await popup.getByText('Search preferences',{exact:true}).click()
    const popupMinimum = popup.getByLabel('Minimum',{exact:true})
    const popupMaximum = popup.getByLabel('Maximum',{exact:true})
    await popupMinimum.fill('100000')
    await popupMaximum.fill('90000')
    await popup.getByText('Search preferences',{exact:true}).click()
    await submit.click()
    await assertPayError(popup,popupMaximum)
    assert.equal(await worker.evaluate(()=>globalThis.serperCalls),0)

    await popupMaximum.fill('120000')
    const [rejected] = await Promise.all([context.waitForEvent('page'),submit.click()])
    await rejected.waitForURL(base+'/results.html?**')
    await popup.locator('#serperKeyError').waitFor()
    assert.match(await popup.locator('#serperKeyError').innerText(),/key/i)
    await assertFieldError(key,'serperKeyError',false)
    assert.equal(await worker.evaluate(()=>globalThis.serperCalls),1)

    await key.fill('accepted-key')
    const [results] = await Promise.all([context.waitForEvent('page'),submit.click()])
    await results.waitForURL(base+'/results.html?**')
    await results.getByText('Search preferences',{exact:true}).click()
    const resultsMaximum = results.getByLabel('Maximum',{exact:true})
    await resultsMaximum.fill('80000')
    await results.getByRole('button',{name:'Update shortlist',exact:true}).click()
    await assertPayError(results,resultsMaximum)
    await resultsMaximum.fill('125000')
    await results.getByRole('button',{name:'Update shortlist',exact:true}).click()
    await results.getByText('Shortlist updated.',{exact:true}).waitFor()
    assert.equal(await resultsMaximum.getAttribute('aria-invalid'),null)

    await popup.bringToFront()
    await popup.evaluate(()=>chrome.action.openPopup())
    await popup.waitForFunction(()=>{
      const toolbar = chrome.extension.getViews({type:'popup'})[0]
      const root = toolbar?.document.documentElement
      return root?.clientWidth>=360 && root.scrollWidth===root.clientWidth
    },null,{timeout:5000})
    console.log('PASS native toolbar width, narrow settings, inline errors, and form correction')
  } finally { await context.close(); await rm(profile,{recursive:true,force:true}) }
}

async function assertFieldError(input,id,focused) {
  assert.equal(await input.getAttribute('aria-invalid'),'true')
  assert((await input.getAttribute('aria-describedby')).split(/\s+/).includes(id))
  if (focused) assert(await input.evaluate(field=>field === document.activeElement))
}

async function assertPayError(page,maximum) {
  await page.locator('#maxPayError').waitFor()
  assert.equal(await page.locator('#maxPayError').innerText(),'Maximum pay must be at least the minimum pay.')
  await assertFieldError(maximum,'maxPayError',true)
}

main().catch(error=>{console.error(error);process.exitCode=1})
