# Ashby Job Shortlist

A local Chrome extension that collects Ashby job links from Google result pages you visit and checks the listings against your preferences. No account or API key is required.

## Install

1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Choose **Load unpacked** and select the `extension` folder in this project.
3. Open **Ashby Job Shortlist** from Chrome’s extensions menu. Pin it for quick access.

## Search

Enter a role and choose **Start search**. Under **Search preferences**, adjust the posting age, preferred annual USD base pay, or paste optional resume text. The defaults are 30 days and $75,000–$100,000. Resume matching runs in your Chrome profile.

### Bright Data Google search

1. Create a [Bright Data SERP API free-tier account and zone](https://docs.brightdata.com/products/serp-api/send-your-first-request). Copy the SERP zone name and API key from your dashboard.
2. In the extension, open **Search preferences** and choose **Bright Data Google API** under **Search source**. Enter the zone and API key, then select **Start search**.
3. The shortlist opens immediately and updates as links and Ashby checks complete. A run uses up to 10 Google page requests and stops after 100 unique Ashby postings, the first empty results page, or an API error. If the API reports an error, the shortlist retains any results collected so far.

The extension stores the API key and zone in your Chrome profile. **Clear saved key and zone** removes both. Bright Data receives the Google role query and your API credentials. Ashby receives requests for the public company boards. Resume matching still runs locally. Use a free-tier zone to keep searches within the provider's free allowance.

### Manual Google search

In the dedicated Google tab, wait for **Ready for the next page**, then click Google's **Next** yourself. A saved page can have zero new links. Posting checks continue in the background. Reloading a page doesn't use another page slot. Click **Finish search** whenever you're ready, or collect up to 10 distinct pages or 100 distinct postings. The toolbar popup can resume or finish an unfinished search.

The shortlist opens in a separate tab. It shows ranked matches, uncertain locations, pending checks and failures. Use **Retry failed checks** to try unresolved boards again. Select **Apply** to open the Ashby application. **Search preferences → Update shortlist** reapplies filters and resume ranking to the collected facts. Use the popup to reopen the latest shortlist or start another search.

Repeat a search for the same role to see **New and updated** postings. **All matches** includes unchanged jobs. **Clear resume** removes the stored text and recalculates resume evidence. **Clear history** removes saved runs and posting history while retaining preferences and resume text. Use both controls to remove both kinds of data.

## Verify

Run the dependency-free rule and session tests from the project root:

```sh
node --test tests/*.test.mjs
```

For the browser scenarios, install Playwright and its Chromium browser in a separate directory, or use existing installations. Point `PLAYWRIGHT_PATH` at the Playwright package directory and optionally set `CHROME_PATH` to a compatible Chrome for Testing executable. Then run:

```sh
node tests/shortlist-ui.cjs
node tests/board-recovery.cjs
```

These tests load the unpacked extension in a temporary browser profile and use fixture Google pages and Ashby responses. Live search results depend on Google's indexing and what each employer publishes.
