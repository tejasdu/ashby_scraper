import assert from 'node:assert/strict'
import test from 'node:test'
import {
  evaluatePosting, extractPosting, parseAshbyLink, postingFingerprint,
} from '../extension/lib/postings.mjs'

const id = 'cedc8928-e850-47e8-a510-e412f61d068a'
const url = `https://jobs.ashbyhq.com/example/${id}`
const now = new Date('2026-12-03T12:00:00Z')
const defaults = {role: 'Software Engineer', days: 30, minPay: 75000, maxPay: 100000}
const sample = {
  title: 'Software Engineer, Infrastructure',
  location: 'Boston, MA',
  publishedAt: '2026-12-02T12:00:00Z',
  jobUrl: url,
}
const record = (job = {}) => extractPosting({...sample, ...job}, parseAshbyLink(url))
const result = (job, settings) => evaluatePosting(record(job), {...defaults, ...settings}, now)
const salary = (minValue, maxValue, extra = {}) => ({
  compensation: {summaryComponents: [
    {compensationType: 'Salary', currencyCode: 'USD', interval: '1 YEAR', minValue, maxValue, ...extra},
  ]},
})

test('posting identity ignores tracking and application-route variants', () => {
  const expected = {key: `example/${id}`, board: 'example', id, url}
  assert.deepEqual(parseAshbyLink(url), expected)
  assert.deepEqual(parseAshbyLink(`https://jobs.ashbyhq.com/Example/${id.toUpperCase()}/application/?utm_source=foo#job`), {...expected, board: 'Example', url: url.replace('example', 'Example')})
})

test('posting identity requires an exact host, path and job ID', () => {
  for (const badUrl of [
    url.replace('ashbyhq.com', 'ashbyhq.com.evil.test'), url.replace('https', 'http'),
    url.replace('jobs.', 'person@jobs.'), url.replace('.com/', '.com:8080/'),
    `${url}0`, `${url}/another-job`, url.replace(id, 'jobs'),
    url.replace('/example/', '/example/../example/'),
  ]) assert.equal(parseAshbyLink(badUrl), null, badUrl)
  assert.notEqual(parseAshbyLink(url.replace('068a', '068b')).key, parseAshbyLink(url).key)
})

test('application URL must point at the same trusted posting', () => {
  assert.equal(record({applyUrl: `${url}/application?utm_source=foo`}).applyUrl, `${url}/application`)
  assert.equal(record({applyUrl: 'https://evil.test/application'}).applyUrl, `${url}/application`)
  assert.equal(record({applyUrl: url.replace('068a', '068b') + '/application'}).applyUrl, `${url}/application`)
})

test('fingerprint changes when the fields used by the shortlist change', () => {
  const original = postingFingerprint(sample)
  assert.equal(postingFingerprint({...sample, irrelevant: 'ignored'}), original)
  for (const field of [
    {title: 'Data Engineer'}, {descriptionPlain: 'Python'}, {location: 'Detroit, MI'},
    {secondaryLocations: [{location: 'London'}]}, salary(80000, 95000), {publishedAt: now.toISOString()},
  ]) assert.notEqual(postingFingerprint({...sample, ...field}), original)
})

test('role variants match titles without counting description-only mentions', () => {
  assert.equal(result({title: 'Staff Software Engineer, Cloud'}).disposition, 'match')
  assert.equal(result({title: 'Software Development Engineer'}).disposition, 'match')
  assert.equal(result({title: 'Design Lead', descriptionPlain: 'Partner with a Software Engineer.'}).disposition, 'excluded')
})

test('date cutoff includes exact seven-day and thirty-day boundaries', () => {
  assert.equal(result({publishedAt: '2026-11-26T12:00:00Z'}, {days: 7}).disposition, 'match')
  assert.equal(result({publishedAt: '2026-11-26T11:59:59Z'}, {days: 7}).disposition, 'excluded')
  assert.equal(result({publishedAt: '2026-11-03T12:00:00Z'}).disposition, 'match')
  assert.equal(result({publishedAt: '2026-11-03T11:59:59Z'}).disposition, 'excluded')
  assert.equal(result({publishedAt: undefined}).disposition, 'incomplete')
  assert.equal(result({publishedAt: 'invalid'}).disposition, 'incomplete')
})

test('annual USD base pay ranks by overlap and an explicit high minimum excludes', () => {
  assert.equal(result(salary(120000, 170000)).disposition, 'excluded')
  assert.equal(result(salary(110000, 170000)).disposition, 'match')
  assert.equal(result(salary(120000, 170000, {currencyCode: 'CAD'})).disposition, 'match')
  assert.equal(result(salary(120000, 170000, {interval: '1 HOUR'})).disposition, 'match')
  assert.ok(result(salary(85000, 110000)).score > result(salary(110000, 170000)).score)
  assert.equal(result({descriptionPlain: 'Annual base salary: $120,000–$135,000.'}).disposition, 'excluded')
  assert.equal(result({descriptionPlain: 'Annual total compensation: $120,000–$135,000.'}).disposition, 'match')
  assert.equal(result({descriptionPlain: 'Base salary up to $135,000 per year.'}).disposition, 'match')
  assert.match(record().payLabel, /undisclosed|unclear/i)
})

test('experience screening distinguishes minimums from preferred and unrelated durations', () => {
  for (const descriptionPlain of [
    'Requirements: 3+ years of professional experience.',
    'Minimum of 3 years working with Python.',
    'Qualifications\n- 3–5 years of experience in infrastructure.',
  ]) assert.equal(result({descriptionPlain}).disposition, 'excluded')
  for (const descriptionPlain of [
    '4+ years of experience preferred.', 'Nice to have:\n- 4 years of experience.',
    'The company was founded 4 years ago.', 'Bachelor’s degree or 4 years of experience.',
  ]) assert.equal(result({descriptionPlain}).disposition, 'match')
  assert.ok(result({descriptionPlain: '1–2 years of experience.'}).score > result({}).score)
})

test('unclear pay and optional or alternative experience do not block a match', () => {
  assert.equal(result({}).disposition, 'match')
  for (const descriptionPlain of [
    'Base salary is competitive. The signing bonus is $130,000.',
    'Base salary is competitive, with a $130,000 signing bonus.',
    'Base salary is competitive and a $130,000 signing bonus is available.',
    '3 years of experience is recommended.',
    '3 years of experience is not required.',
    '2 years working with Python or 4 years working with another language required.',
    '4 years working with another language or 2 years working with Python required.',
  ]) assert.equal(result({descriptionPlain}).disposition, 'match', descriptionPlain)
  assert.equal(result({descriptionPlain:'3 years working with Python or 4 years working with another language required.'}).disposition, 'excluded')
  assert.equal(result({descriptionPlain:'3 years working with Python or Java, plus 2 years working with SQL.'}).disposition, 'excluded')
  assert.equal(result({descriptionPlain:'Base salary is $130,000 plus a $15,000 signing bonus.'}).disposition, 'excluded')
})

test('citizenship, clearance and sponsorship require explicit evidence', () => {
  for (const descriptionPlain of [
    'U.S. citizenship is required.', 'Applicants must be U.S. citizens.',
    'Applicants must have an active Secret clearance.', 'Must be able to obtain a security clearance.',
    'Visa sponsorship is not available for this role.', 'We cannot sponsor employment visas.',
    'No sponsorship is offered.',
  ]) assert.equal(result({descriptionPlain}).disposition, 'excluded', descriptionPlain)
  for (const descriptionPlain of [
    'You must be authorized to work in the United States.',
    'Active Secret clearance preferred.', 'U.S. citizens and permanent residents may apply.',
    'Citizenship is not required.', 'No security clearance required.',
    'Visa sponsorship may be available.', 'Please let us know if you require visa sponsorship.',
    'Asking about citizenship or clearance is optional.',
  ]) assert.equal(result({descriptionPlain}).disposition, 'match', descriptionPlain)
})

test('location uses secondary addresses and sends unspecified remote scope to review', () => {
  assert.equal(result({location: 'Toronto, Canada'}).disposition, 'excluded')
  assert.equal(result({location: 'Toronto', address: {postalAddress: {addressCountry: 'CA'}}}).disposition, 'excluded')
  assert.equal(result({location: 'Toronto, Canada', secondaryLocations: [
    {location: 'Cheyenne', address: {addressCountry: 'USA'}},
  ]}).disposition, 'match')
  assert.equal(result({location: 'Remote'}).disposition, 'review')
  assert.equal(result({location: 'Remote', descriptionPlain: 'This position is remote within the U.S.'}).disposition, 'match')
  assert.equal(result({location: 'Remote - Europe'}).disposition, 'excluded')
})

test('resume overlap contributes named reasons without overriding a hard exclusion', () => {
  const job = {descriptionPlain: 'Build infrastructure using Kubernetes and Python.'}
  const matched = result(job, {resume: 'My background includes Kubernetes and Python'})
  assert.ok(matched.score > result(job).score)
  assert.match(matched.reasons.join(' '), /python/i)
  const excluded = result({descriptionPlain: `${job.descriptionPlain} U.S. citizenship is required.`}, {resume: 'Kubernetes Python'})
  assert.equal(excluded.disposition, 'excluded')
})

test('experience screening reads brief requirement bullets and keeps preferred requirements separate', () => {
  assert.equal(result({descriptionPlain: 'Required qualifications\n- 3+ years in product management'}).disposition, 'excluded')
  assert.equal(result({descriptionPlain: 'At least three years of relevant experience.'}).disposition, 'excluded')
  assert.equal(result({descriptionPlain: '2 years required; 5 years preferred.'}).disposition, 'match')
})

test('equivalent skills or experience can satisfy a stated minimum', () => {
  for (const descriptionPlain of [
    '3 years working with Python or equivalent scripting languages required',
    '3+ years of professional software engineering experience or equivalent experience required',
  ]) assert.equal(result({descriptionPlain}).disposition, 'excluded', descriptionPlain)
})

test('education and experience alternatives leave the minimum uncertain', () => {
  for (const descriptionPlain of [
    '3 years of experience or equivalent education required.',
    'Bachelor’s degree or equivalent experience, or 3 years of experience in Python.',
  ]) assert.equal(result({descriptionPlain}).disposition, 'match', descriptionPlain)
})

test('a benefits heading ends the requirements section', () => {
  const descriptionPlain = 'Requirements\n- 1 year in product management\nBenefits\n- Three years of service earns extra PTO'
  assert.equal(result({descriptionPlain}).disposition, 'match')
})

test('eligibility screening handles equivalent phrasing and unrelated requirements', () => {
  for (const descriptionPlain of [
    'You must be a US Citizen.', 'An active clearance is mandatory.',
    'Sponsorship is not currently available.', 'We are unable to provide visa sponsorship.',
    'Eligibility to obtain a clearance is required.', 'Candidates must obtain a security clearance.',
    'U.S. citizens only', 'We do not offer visa sponsorship.',
    'Applicants must be eligible to obtain and maintain a clearance.',
    'We are not able to sponsor work visas for this role.',
  ]) assert.equal(result({descriptionPlain}).disposition, 'excluded', descriptionPlain)
  for (const descriptionPlain of [
    'U.S. citizenship status must be disclosed.', 'You must document any existing clearance.',
    'No sponsorship experience is required.', 'We cannot sponsor visas for some roles.',
    'U.S. citizens only need to provide one form of identification.',
    'Visa sponsorship is available to candidates who qualify.',
  ]) assert.equal(result({descriptionPlain}).disposition, 'match', descriptionPlain)
})

test('a foreign office does not gain U.S. eligibility from unrelated location references', () => {
  assert.equal(result({location: 'London, UK', descriptionPlain: 'Collaborate with our colleagues based in the United States.'}).disposition, 'excluded')
  assert.equal(result({location: 'Remote', descriptionPlain: 'This role is unavailable to applicants based in the United States.'}).disposition, 'review')
  assert.equal(result({location: 'Remote', descriptionPlain: 'Open to candidates based in the United States.'}).disposition, 'match')
})

test('independent requirements survive a preferred qualification in the same line', () => {
  assert.equal(result({descriptionPlain: 'At least 4 years of experience required, with Python preferred.'}).disposition, 'excluded')
  assert.deepEqual(result({descriptionPlain: 'U.S. citizenship required and a clearance is preferred.'}).reasons, ['U.S. citizenship required'])
  assert.deepEqual(result({descriptionPlain: 'A clearance is preferred, but U.S. citizenship is required.'}).reasons, ['U.S. citizenship required'])
  assert.deepEqual(result({descriptionPlain: 'U.S. citizenship preferred; an active clearance is required.'}).reasons, ['Security clearance required'])
  assert.equal(result({descriptionPlain: 'Python is preferred and 4 years of experience is required.'}).disposition, 'excluded')
  assert.equal(result({descriptionPlain: 'Candidates must be able to obtain and maintain a clearance.'}).disposition, 'excluded')
  assert.equal(result({descriptionPlain: 'Up to 5 years of experience.'}).disposition, 'match')
})

test('foreign-only remote scope excludes, and nonannual or foreign pay does not set the U.S. minimum', () => {
  assert.equal(result({location: 'Remote (outside the US)'}).disposition, 'excluded')
  assert.equal(result({descriptionPlain: 'Base pay: $150,000 weekly.'}).disposition, 'match')
  assert.equal(result({descriptionPlain: 'Annual base salary for Canada: $90k–$110k; annual base salary for U.S. candidates: $120k–$150k.'}).disposition, 'excluded')
})
