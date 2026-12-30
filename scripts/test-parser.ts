import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { leadsToCsv } from '../src/scraper/csv.js';
import {
  buildSearchUrl,
  detectChallenge,
  parseDetailPageHtml,
  parseSearchPageHtml,
} from '../src/scraper/yelpScraper.js';

const fixturesDir = path.resolve(process.cwd(), 'tests', 'fixtures');
const searchHtml = fs.readFileSync(path.join(fixturesDir, 'yelp-search-sample.html'), 'utf8');
const detailHtml = fs.readFileSync(path.join(fixturesDir, 'yelp-detail-sample.html'), 'utf8');
const blockedHtml = fs.readFileSync(path.join(fixturesDir, 'yelp-blocked-sample.html'), 'utf8');

console.log('1. Testing search URL construction...');
const builtUrl = buildSearchUrl('Plumbers', 'Austin, TX', 20);
assert.equal(
  builtUrl,
  'https://www.yelp.com/search?find_desc=Plumbers&find_loc=Austin%2C+TX&start=20'
);

console.log('2. Testing search page HTML extraction & deduplication...');
const searchResult = parseSearchPageHtml(searchHtml, 200);
assert.equal(searchResult.diagnostics.challengeDetected, false);
assert.ok(searchResult.diagnostics.jsonLdCount >= 2, 'Expected JSON-LD leads');
assert.ok(searchResult.diagnostics.embeddedStateCount >= 3, 'Expected embedded state leads');
assert.ok(searchResult.diagnostics.domCardCount >= 4, 'Expected DOM card leads');
// 7 unique businesses across JSON-LD + embedded state + DOM cards (2 duplicates merged)
assert.equal(searchResult.leads.length, 7, `Expected 7 unique leads, got ${searchResult.leads.length}`);
assert.ok(
  searchResult.diagnostics.totalLeadsExtracted > searchResult.leads.length,
  'Expected raw signal count to exceed deduplicated count'
);

const barton = searchResult.leads.find((l) => l.name === 'Barton Creek Plumbing Co.');
assert.ok(barton, 'Expected Barton Creek Plumbing Co.');
assert.equal(barton.rating, 4.9);
assert.equal(barton.reviewCount, 318);
assert.equal(barton.phone, '(512) 555-0148');
assert.equal(barton.website, 'https://bartoncreekplumbing.example.com/');
assert.equal(barton.yelpUrl, 'https://www.yelp.com/biz/barton-creek-plumbing-austin');

const hillCountry = searchResult.leads.find((l) => l.name === 'Hill Country Drain & Pipe');
assert.ok(hillCountry, 'Expected merged duplicate Hill Country Drain & Pipe');
assert.equal(hillCountry.phone, '(512) 555-0192', 'Phone should be preserved from JSON-LD');
assert.equal(
  hillCountry.website,
  'https://hillcountrydrain.example.com/',
  'Website should be merged from DOM card /biz_redir'
);

const loneStar = searchResult.leads.find((l) => l.name === 'Lone Star Rooter & Repair');
assert.ok(loneStar, 'Leading numeric prefix should be stripped from DOM card heading');
assert.equal(loneStar.rating, 4.5);
assert.equal(loneStar.priceTier, '$$');
assert.equal(loneStar.status, 'Open');

console.log('3. Testing detail page enrichment extraction...');
const detail = parseDetailPageHtml(detailHtml);
assert.equal(detail.phone, '(512) 555-0199');
assert.equal(detail.website, 'https://southparkpipes.example.com/');
assert.equal(detail.address, '9500 S IH 35 Frontage Rd, Austin, TX 78748');
assert.equal(detail.status, 'Open');

console.log('4. Testing WAF / CAPTCHA challenge detection...');
const blocked403 = detectChallenge(blockedHtml, 403);
assert.equal(blocked403.blocked, true);
assert.ok(blocked403.reason);

const blocked200Html = detectChallenge(blockedHtml, 200);
assert.equal(blocked200Html.blocked, true);
assert.ok(blocked200Html.reason?.includes('DataDome') || blocked200Html.reason?.includes('Cloudflare'));

console.log('5. Testing RFC-4180 CSV export and formula neutralization...');
const csv = leadsToCsv([
  ...searchResult.leads,
  {
    source: 'yelp',
    name: '=cmd|"/C calc"!A0',
    rating: 4.0,
    reviewCount: 1,
    priceTier: '$',
    categories: ['Test, Category'],
    phone: '+1 (512) 555-0100',
    website: null,
    address: '123 Main St, "Suite 2"',
    status: 'Listed',
    yelpUrl: 'https://www.yelp.com/biz/test-safety',
    scrapedAt: '2026-01-01T00:00:00.000Z',
  },
]);
assert.ok(csv.startsWith('source,name,rating,reviewCount,priceTier,categories,phone,website,address,status,yelpUrl,scrapedAt\r\n'));
assert.ok(csv.includes('"\'=cmd|""/C calc""!A0"'), 'Expected formula injection to be neutralized');
assert.ok(csv.includes('+1 (512) 555-0100'), 'Expected phone numbers starting with + to remain intact');
assert.ok(csv.includes('"123 Main St, ""Suite 2"""'), 'Expected quotes to be RFC-4180 escaped');

console.log('All offline Yelp parser & CSV tests passed.');
