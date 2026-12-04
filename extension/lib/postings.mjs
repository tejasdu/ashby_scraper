const ashbyOrigin = 'https://jobs.ashbyhq.com'
const jobId = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const postingPath = new RegExp(`^/([^/]+)/(${jobId})(?:/application)?/?$`, 'i')
const dayMs = 86400000
const usCountry = /\b(?:united states(?: of america)?|usa|u\.s\.(?:a\.)?)(?=\W|$)|\bUS\b/i
const usStates = /\b(?:Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|District of Columbia)\b/i
const usStateCode = /(?:^|,\s*)(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI)(?:\s+\d{5}(?:-\d{4})?)?(?=$|[,;)])/
const foreignLocation = /\b(?:Canada|Toronto|Vancouver|Montreal|Europe|EU|EMEA|APAC|LATAM|UK|United Kingdom|London|Ireland|Dublin|India|Bengaluru|Bangalore|China|Japan|Singapore|Australia|New Zealand|Germany|Berlin|France|Paris|Spain|Netherlands|Amsterdam|Mexico|Brazil|Argentina|Poland|Portugal|Sweden|Israel|South Africa|Philippines|Ukraine)\b/i
const normalize = (text) => typeof text === 'string' ? text.trim() : ''
const list = (value) => Array.isArray(value) ? value : []

export function isValidAshbyBoard(board) {
  return typeof board === 'string' && /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(board)
}

export function parseAshbyLink(rawUrl) {
  if (typeof rawUrl !== 'string') return null
  const rawPath = rawUrl.trim().match(/^https:\/\/[^/?#]+(\/[^?#]*)/i)?.[1]
  const match = rawPath?.match(postingPath)
  if (!match || !isValidAshbyBoard(match[1])) return null
  try {
    const parsed = new URL(rawUrl)
    if (parsed.origin !== ashbyOrigin || parsed.username || parsed.password || parsed.pathname !== rawPath) return null
    const board = match[1]
    const id = match[2].toLowerCase()
    const key = `${board.toLowerCase()}/${id}`
    return {key, board, id, url: `${ashbyOrigin}/${board}/${id}`}
  } catch {
    return null
  }
}

export function postingFingerprint(job) {
  const {title, company, companyName, location, secondaryLocations, address, descriptionPlain,
    publishedAt, compensation, isRemote, workplaceType} = job
  return JSON.stringify({
    title, company, companyName, location, secondaryLocations, address, descriptionPlain, publishedAt, compensation, isRemote, workplaceType,
  }, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)))
    : value)
}

function classifyLocation(location, address) {
  const country = normalize(address?.addressCountry)
  if (/^(?:US|USA|United States(?: of America)?)$/i.test(country)) return 'us'
  if (usCountry.test(location)) return /\b(?:outside|excluding|except)\b/i.test(location) ? 'foreign' : 'us'
  if (country || foreignLocation.test(location)) return 'foreign'
  if (usStates.test(location) || usStateCode.test(location)) return 'us'
  return 'unknown'
}

function locationFacts(job, description) {
  const places = [
    {location: job.location, address: job.address?.postalAddress},
    ...list(job.secondaryLocations),
  ].filter(Boolean)
  const location = [...new Set(places.map(({location}) => normalize(location)).filter(Boolean))].join(' · ')
  const classes = places.map(({location, address}) => classifyLocation(normalize(location), address))
  const remote = job.isRemote === true || /^remote$/i.test(job.workplaceType) || places.some(({location}) => /\bremote\b/i.test(location))
  const usRemote = remote && description.split(/[.!?;\n]+/).some((line) =>
    /\b(?:remote(?:ly)?\s+(?:within|in|from|across)|(?:candidates|applicants|you)\s+(?:must be\s+|are\s+)?(?:based|located)\s+in)\b/i.test(line)
      && usCountry.test(line) && !/\b(?:unavailable|outside|excluding|except|not)\b/i.test(line))
  const disposition = classes.includes('us') || usRemote ? 'us'
    : classes.every((place) => place === 'foreign') ? 'foreign' : 'unknown'
  return {location: location || 'Location undisclosed', disposition}
}

function annualSalary(component) {
  if (component?.compensationType !== 'Salary' || component.currencyCode !== 'USD'
      || !/^1 YEAR$/i.test(component.interval)) return null
  const {minValue, maxValue} = component
  if (!Number.isFinite(minValue) || !Number.isFinite(maxValue) || minValue <= 0 || maxValue < minValue) return null
  return {min: minValue, max: maxValue}
}

const dollars = '(?:USD\\s*)?\\$\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*([kK])?'
const annualRange = new RegExp(`${dollars}\\s*(?:[-–—]|to)\\s*${dollars}`, 'i')
const annualAmount = new RegExp(dollars, 'i')
const usdAmount = (amount, suffix) => Number(amount.replaceAll(',', '')) * (suffix ? 1000 : 1)

function describedPay(description) {
  const ranges = []
  for (const clause of description.split(/\n|(?<!\d)\.\s+|;|(?<=\d)\.\s+(?=[A-Z])|,\s+(?=with\b)|\s+(?=plus\b)/i)) {
    if (!/\b(?:base (?:salary|pay|compensation)|annual salary|salary range)\b/i.test(clause)
        || /\b(?:CAD|AUD|NZD|HKD|SGD|MXN|hourly|weekly|monthly|daily|biweekly|per (?:hour|week|month|day)|OTE)\b|\b(?:CA|AU)\$/i.test(clause)) continue
    if (foreignLocation.test(clause) && !usCountry.test(clause)) continue
    const amount = clause.match(annualAmount)
    if (amount && (/\b(?:bonus(?:es)?|equity|commission|stock)\b/i.test(clause.slice(0,amount.index))
        || /^\s*(?:(?:signing|annual|performance)\s+)?(?:bonus\b|stock\b|equity\b|commission\b)/i.test(clause.slice(amount.index+amount[0].length)))) continue
    const range = clause.match(annualRange)
    if (range) {
      const min = usdAmount(range[1], range[2] || range[4])
      const max = usdAmount(range[3], range[4])
      if (min > 0 && max >= min) ranges.push({min, max})
      continue
    }
    if (amount && !/\b(?:up to|as much as|maximum)\b/i.test(clause)) {
      const min = usdAmount(amount[1], amount[2])
      if (min > 0) ranges.push({min, max: /\b(?:starting at|at least|minimum)\b/i.test(clause) ? null : min})
    }
  }
  return ranges
}

const money = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: 0})
function payFacts(job, description) {
  const compensation = job.compensation
  const tiers = list(compensation?.compensationTiers).flatMap((tier) => list(tier?.components)).map(annualSalary).filter(Boolean)
  const summary = list(compensation?.summaryComponents).map(annualSalary).filter(Boolean)
  const ranges = tiers.length ? tiers : summary.length ? summary : describedPay(description)
  const labels = ranges.map(({min, max}) => {
    if (max === null) return `${money.format(min)}+`
    return min === max ? money.format(min) : `${money.format(min)}–${money.format(max)}`
  })
  return {ranges, label: labels.length ? `${[...new Set(labels)].join(' / ')} per year` : 'Annual base pay undisclosed or unclear'}
}

const preferredTerms = /\b(?:preferred|a plus|nice to have|bonus|desired|optional|ideally)\b/i
const spelledYears = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const yearValue = (value) => /^\d/.test(value) ? Number(value) : spelledYears.indexOf(value.toLowerCase())
const yearCount = `\\d{1,2}|${spelledYears.join('|')}`
const years = new RegExp(`\\b(${yearCount})(?:\\s*(?:[-–—]|to)\\s*(${yearCount})|\\s*\\+)?\\s*(?:years?|yrs?)\\b`, 'gi')
function experienceFacts(description) {
  let preferredSection = false
  let requirementSection = false
  const facts = []
  for (const line of description.split(/\n+/)) {
    if (/^\s*(?:preferred qualifications|nice to have|bonus|desired qualifications)\b[^\d]*$/i.test(line)) {
      preferredSection = true
      requirementSection = false
    } else if (/^\s*(?:minimum|basic|required) (?:qualifications|requirements)|^\s*(?:requirements|qualifications|what you bring)\s*:?\s*$/i.test(line)) {
      preferredSection = false
      requirementSection = true
    } else if (/^\s*(?:benefits(?: and perks)?|perks(?: and benefits)?|compensation(?: and benefits)?|responsibilities|what you(?:'|’)ll do|what we offer|about (?:us|the role|the company))\s*:?\s*$/i.test(line)) {
      preferredSection = false
      requirementSection = false
    }
    for (const clause of line.split(/(?<=[.!?])\s+|;|,\s+with\s+|\s+(?:and|but)\s+(?=(?:at least |minimum of )?(?:\d|zero|one|two|three|four|five|six|seven|eight|nine|ten)\b)/i)) {
      if (/\b(?:company was founded|years ago|for over|every|in the past)\b/i.test(clause)) continue
      if (/\b(?:degree|education)\b.*\bor\b|\bor\b.*\b(?:degree|education)\b/i.test(clause)) continue
      if (/\b(?:not required|not necessary|no (?:minimum |prior )?experience (?:is )?required)\b/i.test(clause)) continue
      const clauseFacts = []
      for (const match of clause.matchAll(years)) {
        if (/\b(?:up to|at most|no more than|maximum of)\s*$/i.test(clause.slice(0, match.index))) continue
        const nextText = clause.slice(match.index + match[0].length)
        const relevant = /^(?:['’])?\s+(?:(?:of|in)\s+)?(?:[\w-]+\s+){0,6}experience\b|^\s+(?:working|developing|building|using|with)\b/i.test(nextText)
        if (!relevant && !requirementSection && !/\b(?:required|preferred)\.?$/i.test(nextText.trim())) continue
        const fact = {
          min: yearValue(match[1]), max: match[2] ? yearValue(match[2]) : null,
          preferred: preferredSection || preferredTerms.test(clause) || /\brecommended\b/i.test(clause),
          label: match[0],
        }
        const previous = clauseFacts.at(-1)
        if (previous && /\bor\s+(?:(?:at least|a minimum of|minimum of)\s+)?$/i.test(clause.slice(0,match.index))) {
          if (fact.min < previous.min) clauseFacts[clauseFacts.length-1] = fact
        } else {
          clauseFacts.push(fact)
        }
      }
      facts.push(...clauseFacts)
    }
  }
  const labels = facts.map(({label, preferred}) => preferred ? `${label} preferred` : label)
  return {facts, label: labels.length ? [...new Set(labels)].join(' / ') : 'Experience unclear'}
}

const citizenship = /\b(?:U\.?S\.?|United States)\s+citizen(?:ship|s)?\b/i
const citizensOnly = /\b(?:only (?:U\.?S\.?|United States) citizens?\b|(?:U\.?S\.?|United States) citizens? only[.!?]?$)/i
const clearance = /\b(?:security clearance|(?:obtain(?: and maintain)?|maintain|hold|possess) (?:an? )?clearance|(?:(?:active|current|secret|top secret|federal|government|DoD)\s+){1,4}clearance|TS\/SCI)\b/i
const required = /\b(?:must|required|require[sd]?|mandatory|minimum qualification|condition of employment|need to)\b/i
const unavailableSponsorship = /\b(?:no (?:visa |employment |immigration |work )?sponsorship(?! experience)\b|sponsorship (?:is |will be )?(?:not (?:currently )?(?:available|offered|provided)|unavailable)|(?:cannot|can’t|can't|unable to|not able to|will not|won’t|won't|do not|does not)\s+(?:(?:provide|offer) (?:visa |employment |immigration |work )?sponsorship|sponsor\b)|without (?:current or future |visa |employment |immigration |work )?sponsorship)\b/i
export const eligibilityExclusions = {
  citizenship:'U.S. citizenship required',
  clearance:'Security clearance required',
  sponsorship:'Sponsorship unavailable',
}
function eligibilityFacts(description) {
  const reasons = new Set()
  const sentences = description.split(/(?<=[.!?])\s+|[;\n]+|,?\s+(?:and|but)\s+(?=(?:(?:a |an )?(?:security |active |current |secret )?clearance|(?:US|United States) citizenship)\b)/i)
  for (const sentence of sentences) {
    const negated = /\b(?:not required|no (?:[\w.-]+\s+){0,3}(?:citizenship|clearance) required|do not require|does not require|never required|without a clearance)\b/i.test(sentence)
    if (!negated && !preferredTerms.test(sentence)) {
      const requirement = required.test(sentence)
      const citizenshipRequired = citizensOnly.test(sentence.trim()) || (requirement && citizenship.test(sentence) && !/\bcitizens? only need to\b/i.test(sentence))
      if (citizenshipRequired && !/\b(?:permanent residents?|green card|citizenship status)\b/i.test(sentence)) {
        reasons.add(eligibilityExclusions.citizenship)
      }
      if (requirement && clearance.test(sentence) && !/\b(?:document|disclose|declare|report|list)\b/i.test(sentence)) {
        reasons.add(eligibilityExclusions.clearance)
      }
    }
    if (unavailableSponsorship.test(sentence) && !/\b(?:some|other) (?:positions|roles)\b/i.test(sentence)) {
      reasons.add(eligibilityExclusions.sponsorship)
    }
  }
  return [...reasons]
}

const roleSynonyms = new Map([
  ['developer', 'engineer'], ['development', 'engineering'], ['swe', 'software engineer'],
])
const roleStops = new Set(['a', 'an', 'and', 'for', 'of', 'the'])
function titleTerms(value) {
  const normalized = normalize(value).toLowerCase().replace(/\b(front|back|full)[ -](end|stack)\b/g, '$1$2')
  return normalized.match(/[a-z0-9]+/g)?.filter((term) => !roleStops.has(term))
    .flatMap((term) => (roleSynonyms.get(term) ?? term).split(' ')) ?? []
}

const commonTerms = new Set((
  'about across also and are build company could experience from have help includes into join looking make more most must our people position required role skills team than that their them these they this using want well were what when where which will with work working would years your'
).split(' '))
function descriptionTerms(text) {
  return [...new Set((normalize(text).toLowerCase().match(/[a-z][a-z0-9+#.-]*/g) ?? [])
    .map((term) => term.replace(/[.-]+$/, ''))
    .filter((term) => (term.length > 3 || /^(?:aws|sql|gcp|etl|api|css|c\+\+|c#|go|r)$/.test(term)) && !commonTerms.has(term)))]
}

export function extractPosting(job, identity) {
  const description = normalize(job.descriptionPlain).replace(/\bU\.S\.(?:A\.)?/gi, 'United States')
  const title = normalize(job.title)
  const geography = locationFacts(job, description)
  const pay = payFacts(job, description)
  const experience = experienceFacts(description)
  return {
    ...identity,
    title,
    company: normalize(job.company) || normalize(job.companyName) || identity.board,
    location: geography.location,
    publishedAt: normalize(job.publishedAt) || null,
    payLabel: pay.label,
    experienceLabel: experience.label,
    applyUrl: `${identity.url}/application`,
    geography: geography.disposition,
    payRanges: pay.ranges,
    experience: experience.facts,
    exclusions: eligibilityFacts(description),
    descriptionTerms: descriptionTerms(description),
  }
}

export function publicationCutoff(settings, now) {
  return Number(now) - (settings.days ?? 30) * dayMs
}

export function evaluatePosting(record, settings, now = Date.now()) {
  const excluded = [...record.exclusions]
  const title = new Set(titleTerms(record.title))
  if (!titleTerms(settings.role).every((term) => title.has(term))) excluded.push('Title does not match the search role')
  const published = Date.parse(record.publishedAt)
  const age = Number(now) - published
  if (published < publicationCutoff(settings,now)) excluded.push('Published outside the selected date range')
  if (record.geography === 'foreign') excluded.push('Location outside the United States')
  if (record.payRanges.length && record.payRanges.every(({min}) => min >= 120000)) excluded.push('Base pay starts at $120,000 or more')
  if (record.experience.some(({min, preferred}) => min >= 3 && !preferred)) excluded.push('At least 3 years of experience required')
  if (excluded.length) return {disposition: 'excluded', score: 0, reasons: excluded}
  if (!Number.isFinite(age) || age < 0) return {disposition: 'incomplete', score: 0, reasons: ['Publication date unavailable or invalid']}

  let score = 0
  const reasons = []
  if (record.payRanges.some(({min, max}) => min <= (settings.maxPay ?? 100000) && (max ?? Infinity) >= (settings.minPay ?? 75000))) {
    score += 20
    reasons.push('Base pay overlaps preferred range')
  } else if (!record.payRanges.length) {
    score += 6
  }
  if (record.experience.some(({min, max, preferred}) => min <= 2 && (max === null || max <= 2) && !preferred)) {
    score += 12
    reasons.push('Experience requested starts at 0–2 years')
  } else if (record.experience.some(({min, preferred}) => min <= 2 && preferred)) {
    score += 4
  }

  const resume = new Set(descriptionTerms(settings.resume))
  const shared = record.descriptionTerms.filter((term) => resume.has(term)).slice(0, 6)
  if (shared.length) {
    score += shared.length * 2
    reasons.push(`Resume overlap: ${shared.join(', ')}`)
  }
  const disposition = record.geography === 'unknown' ? 'review' : 'match'
  if (disposition === 'review') reasons.push('U.S. location could not be verified')
  return {disposition, score, reasons}
}
