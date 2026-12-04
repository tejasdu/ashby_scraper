# Ashby Job Shortlist

Ashby Job Shortlist is a Chrome extension for finding U.S. job postings on Ashby. It uses Serper to discover links through Google, checks the exact postings on Ashby's public job boards, and builds a shortlist you can review in Chrome.

## Demo

![35-second captioned walkthrough of searching, reviewing matches, and marking jobs done](media/ashby-shortlist-demo.webp)

[Watch in full resolution (MP4)](media/ashby-shortlist-demo.mp4)

## Install

1. Get a [Serper API key](https://serper.dev/).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select this repository's `extension` folder.
4. Open **Ashby Job Shortlist** from Chrome's extensions menu. Pin it if you use it regularly.

After updating the repository, click **Reload** on the extension card in `chrome://extensions`.

## Run a search

1. Enter a job title such as **Forward Deployed Engineer**, your Serper key, and a page limit from 1 to 10.
2. Under **Search preferences**, set the posting age and preferred annual base pay. The defaults are **30 days** and **$75,000–$100,000**. Paste optional resume text to rank matches by shared keywords.
3. Click **Start search**. The shortlist opens automatically and updates as postings are checked.

The extension builds a query such as `site:jobs.ashbyhq.com "Forward Deployed Engineer" after:2026-11-03`. It calculates the `after:` date from **Posted within (days)** when the search starts and verifies each posting's actual publication timestamp against Ashby.

The search collects direct Ashby posting links, deduplicates them by company slug and posting ID, and stops at the selected page limit or 100 unique postings. Empty pages and pages without direct Ashby links are reported as the search continues. **Stop search** stops additional Serper requests. Requests already sent, including empty responses, can use credits. The shortlist keeps any postings collected before a stop or request error.

## Review results

- **All matches** opens by default and includes eligible jobs from earlier searches unless you've marked them done. **New and updated** shows qualifying postings that are new for the role or whose saved details changed. Postings with uncertain U.S. location are grouped under **Location needs review**.
- **Search details** shows the submitted query, page and posting counts, and credits reported by Serper. **Why postings were excluded** shows counts and provides per-posting details where available. Citizenship, clearance, and sponsorship exclusions are shown only in aggregate.
- **Apply** opens the posting's application in Ashby. Use **Retry failed checks** to retry Ashby board lookups without spending Serper credits.
- **Update shortlist** reapplies local filters and resume ranking to the saved postings without spending credits. Start a new search to fetch results using a different date window.

A valid title, publication date, and U.S. location are checked against the search settings. Explicit citizenship or security clearance requirements and unavailable sponsorship exclude a posting. A clear base-pay floor of $120,000 or more or a mandatory minimum of 3 years of experience can also exclude it. Unclear pay and experience can pass. Preferred pay, early-career experience, and exact resume keyword overlap improve ranking. The shortlist shows whether resume text was used and the overlapping keywords for each eligible posting.

## Mark reviewed jobs done

Select jobs you've applied to or ruled out, then click **Mark selected done**. The selection bar stays visible while you scroll with jobs selected. A posting marked done stays out of shortlists for every role. Open **Done jobs** from the popup or shortlist to view those jobs or **Restore to shortlist**.

Search history, done jobs, the API key, and optional resume text are stored in your Chrome profile. Serper receives the search query and API key. Ashby requests use the company board, and resume matching runs locally. **Clear history** removes past runs and resets which postings are considered new while keeping the done list, key, preferences, and resume. The popup also has separate **Clear resume** and **Clear Serper key** controls.

## Test locally

Run the dependency-free rule and session tests from the repository root:

```sh
node --test tests/*.test.mjs
```

For the Chrome fixtures, install Playwright and its Chromium browser in a separate directory or use existing installations. Set `PLAYWRIGHT_PATH` to the Playwright package directory and optionally set `CHROME_PATH` to a compatible Chrome for Testing executable.

```sh
node tests/shortlist-ui.cjs
node tests/interface-forms.cjs
node tests/board-recovery.cjs
node tests/done-jobs-storage.cjs
```

These tests load the extension in temporary Chrome profiles with fixture Serper and Ashby responses.

### Terminal diagnostic

Run a separate, two-page Serper and Ashby test in zsh. This probe prints results in the terminal and uses its own search query and settings.

```zsh
(
  read -rs 'SERPER_API_KEY?Paste your Serper API key, then press Enter: '
  echo
  SERPER_API_KEY="$SERPER_API_KEY" node scripts/serper-pagination.mjs "Solutions Engineer" 2 --workflow
)
```

Use `--days`, `--min-pay`, `--max-pay`, and `--resume path/to/resume.md` to adjust the Ashby evaluation. To check saved links without using Serper credits, pass `--links path/to/urls.txt` with the role and omit the page count. Put one direct Ashby posting URL on each line.
