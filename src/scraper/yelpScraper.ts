import * as cheerio from 'cheerio';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import type {
  DetailEnrichmentResult,
  ParseResult,
  ScrapeEngineMode,
  YelpLead,
} from './types';

export interface ScraperConfig {
  usePlaywright: boolean;
  proxyUrl: string | null;
  minDelayMs: number;
  maxDelayMs: number;
  detailMinDelayMs: number;
  detailMaxDelayMs: number;
  maxRetries: number;
  requestTimeoutMs: number;
}

export interface ScrapeProgressEvent {
  stage: string;
  progress: number;
  pagesScraped: number;
  leads: YelpLead[];
  engine: ScrapeEngineMode;
  detailsEnriched: number;
  warning?: string;
}

export interface ScrapeRunResult {
  status: 'completed' | 'blocked' | 'cancelled' | 'failed';
  engine: ScrapeEngineMode;
  pagesScraped: number;
  detailsEnriched: number;
  leads: YelpLead[];
  blockedReason: string | null;
  error: string | null;
  warnings: string[];
}

interface PlaywrightPageLike {
  setExtraHTTPHeaders(headers: Record<string, string>): Promise<void>;
  goto(
    url: string,
    options?: { waitUntil?: 'domcontentloaded' | 'networkidle'; timeout?: number }
  ): Promise<{ status(): number } | null>;
  waitForTimeout(ms: number): Promise<void>;
  content(): Promise<string>;
}

interface PlaywrightContextLike {
  newPage(): Promise<PlaywrightPageLike>;
  close(): Promise<void>;
}

interface PlaywrightBrowserLike {
  newContext(options?: {
    userAgent?: string;
    locale?: string;
    viewport?: { width: number; height: number };
    proxy?: { server: string; username?: string; password?: string };
  }): Promise<PlaywrightContextLike>;
  close(): Promise<void>;
}

interface PlaywrightModuleLike {
  chromium: {
    launch(options?: {
      headless?: boolean;
      executablePath?: string;
      args?: string[];
    }): Promise<PlaywrightBrowserLike>;
  };
}

class BlockedError extends Error {
  public readonly statusCode: number | null;
  public readonly reason: string;

  constructor(reason: string, statusCode: number | null = null) {
    super(reason);
    this.name = 'BlockedError';
    this.reason = reason;
    this.statusCode = statusCode;
  }
}

class CookieJar {
  private readonly cookies = new Map<string, string>();

  public storeFromHeaders(headers: Headers): void {
    const rawSetCookies =
      typeof (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
        ? (headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
        : (() => {
            const single = headers.get('set-cookie');
            return single ? [single] : [];
          })();

    for (const cookieLine of rawSetCookies) {
      const firstSegment = cookieLine.split(';')[0]?.trim();
      if (!firstSegment) continue;
      const eqIdx = firstSegment.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = firstSegment.slice(0, eqIdx).trim();
      const value = firstSegment.slice(eqIdx + 1).trim();
      if (name) {
        this.cookies.set(name, value);
      }
    }
  }

  public toHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }
}

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
];

const ALLOWED_YELP_HOSTS = new Set(['www.yelp.com', 'yelp.com']);

export function loadScraperConfig(): ScraperConfig {
  const rawProxy = process.env.YELP_PROXY_URL?.trim() || '';
  let proxyUrl: string | null = null;
  if (rawProxy) {
    try {
      const parsed = new URL(rawProxy);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        proxyUrl = rawProxy;
      }
    } catch {
      proxyUrl = null;
    }
  }

  const envPlaywright = process.env.YELP_USE_PLAYWRIGHT?.trim().toLowerCase();
  const usePlaywright =
    envPlaywright === 'true'
      ? true
      : envPlaywright === 'false'
      ? false
      : Boolean(process.env.VERCEL);

  return {
    usePlaywright,
    proxyUrl,
    minDelayMs: Math.max(500, Number(process.env.YELP_MIN_DELAY_MS) || 2500),
    maxDelayMs: Math.max(1000, Number(process.env.YELP_MAX_DELAY_MS) || 6000),
    detailMinDelayMs: Math.max(800, Number(process.env.YELP_DETAIL_MIN_DELAY_MS) || 3500),
    detailMaxDelayMs: Math.max(1500, Number(process.env.YELP_DETAIL_MAX_DELAY_MS) || 7500),
    maxRetries: 2,
    requestTimeoutMs: 20_000,
  };
}

function buildBrowserHeaders(userAgent: string, cookieHeader: string, referer?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': userAgent,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate, br',
    'Cache-Control': 'no-cache',
    Pragma: 'no-cache',
    'Sec-Ch-Ua': '"Chromium";v="131", "Not_A Brand";v="24"',
    'Sec-Ch-Ua-Mobile': '?0',
    'Sec-Ch-Ua-Platform': '"Windows"',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': referer ? 'same-origin' : 'none',
    'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1',
  };
  if (cookieHeader) headers.Cookie = cookieHeader;
  if (referer) headers.Referer = referer;
  return headers;
}

export function buildSearchUrl(term: string, location: string, offset = 0): string {
  const url = new URL('https://www.yelp.com/search');
  url.searchParams.set('find_desc', term.trim());
  url.searchParams.set('find_loc', location.trim());
  if (offset > 0) {
    url.searchParams.set('start', String(offset));
  }
  return url.toString();
}

export function normalizeYelpUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null;
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    const candidate = trimmed.startsWith('http')
      ? new URL(trimmed)
      : new URL(trimmed, 'https://www.yelp.com');

    if (candidate.protocol !== 'https:' && candidate.protocol !== 'http:') return null;
    if (!ALLOWED_YELP_HOSTS.has(candidate.hostname.toLowerCase())) return null;
    if (candidate.pathname.startsWith('/adredir')) {
      const redirected = candidate.searchParams.get('redirect_url');
      if (redirected) return normalizeYelpUrl(redirected);
      return null;
    }
    if (!candidate.pathname.startsWith('/biz/')) return null;

    const clean = new URL(`https://www.yelp.com${candidate.pathname}`);
    return clean.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function sanitizeExternalWebsite(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null;
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    // Unwrap Yelp's /biz_redir redirect links to reveal the real business URL
    if (trimmed.startsWith('/biz_redir') || trimmed.includes('yelp.com/biz_redir')) {
      const redirUrl = trimmed.startsWith('http')
        ? new URL(trimmed)
        : new URL(trimmed, 'https://www.yelp.com');
      const target = redirUrl.searchParams.get('url');
      if (target) return sanitizeExternalWebsite(decodeURIComponent(target));
    }

    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (ALLOWED_YELP_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    if (!parsed.hostname.includes('.')) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function cleanText(input: string | undefined | null): string | null {
  if (!input) return null;
  const normalized = input.replace(/\s+/g, ' ').trim();
  return normalized.length > 0 ? normalized : null;
}

function parseNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw !== 'string') return null;
  const match = raw.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

function parsePhone(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = text.match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/);
  return match ? match[0].trim() : null;
}

function formatAddress(addr: unknown): string | null {
  if (typeof addr === 'string') return cleanText(addr);
  if (!addr || typeof addr !== 'object') return null;
  const obj = addr as Record<string, unknown>;
  const street = typeof (obj.streetAddress ?? obj.address1) === 'string'
    ? String(obj.streetAddress ?? obj.address1).trim()
    : '';
  const city = typeof (obj.addressLocality ?? obj.city) === 'string'
    ? String(obj.addressLocality ?? obj.city).trim()
    : '';
  const state = typeof (obj.addressRegion ?? obj.state) === 'string'
    ? String(obj.addressRegion ?? obj.state).trim()
    : '';
  const postal = typeof (obj.postalCode ?? obj.zip) === 'string'
    ? String(obj.postalCode ?? obj.zip).trim()
    : '';
  const statePostal = [state, postal].filter(Boolean).join(' ');
  const parts = [street, city, statePostal].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : null;
}

function normalizeCategories(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item === 'string') {
        const c = cleanText(item);
        if (c) out.push(c);
      } else if (item && typeof item === 'object') {
        const title = cleanText(
          String((item as Record<string, unknown>).title ?? (item as Record<string, unknown>).name ?? '')
        );
        if (title) out.push(title);
      }
    }
    return Array.from(new Set(out));
  }
  if (typeof raw === 'string') {
    return Array.from(
      new Set(
        raw
          .split(/[,·•|]/)
          .map((s) => cleanText(s))
          .filter((s): s is string => Boolean(s))
      )
    );
  }
  return [];
}

function stripLeadingIndex(name: string): string {
  return name.replace(/^\s*\d+\.\s+/, '').trim();
}

function makeLeadKey(lead: Pick<YelpLead, 'yelpUrl' | 'name' | 'address'>): string {
  const normalizedUrl = normalizeYelpUrl(lead.yelpUrl);
  if (normalizedUrl) {
    return `url:${normalizedUrl.toLowerCase()}`;
  }
  const nameKey = lead.name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const addrKey = (lead.address ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return `name:${nameKey}|addr:${addrKey}`;
}

function mergeLead(existing: YelpLead, incoming: YelpLead): YelpLead {
  return {
    source: 'yelp',
    name: existing.name.length >= incoming.name.length ? existing.name : incoming.name,
    rating: existing.rating ?? incoming.rating,
    reviewCount: existing.reviewCount ?? incoming.reviewCount,
    priceTier: existing.priceTier ?? incoming.priceTier,
    categories:
      existing.categories.length > 0
        ? Array.from(new Set([...existing.categories, ...incoming.categories]))
        : incoming.categories,
    phone: existing.phone ?? incoming.phone,
    website: existing.website ?? incoming.website,
    address: existing.address ?? incoming.address,
    status: existing.status !== 'Listed' ? existing.status : incoming.status,
    yelpUrl: normalizeYelpUrl(existing.yelpUrl) ?? normalizeYelpUrl(incoming.yelpUrl) ?? existing.yelpUrl,
    scrapedAt: existing.scrapedAt || incoming.scrapedAt,
  };
}

export function deduplicateLeads(leads: YelpLead[]): YelpLead[] {
  const map = new Map<string, YelpLead>();
  const nameAddrIndex = new Map<string, string>();

  for (const lead of leads) {
    const cleanName = cleanText(lead.name);
    if (!cleanName) continue;
    const normalized: YelpLead = {
      ...lead,
      source: 'yelp',
      name: stripLeadingIndex(cleanName),
      yelpUrl: normalizeYelpUrl(lead.yelpUrl) ?? lead.yelpUrl,
      website: sanitizeExternalWebsite(lead.website),
      phone: parsePhone(lead.phone) ?? cleanText(lead.phone),
      address: cleanText(lead.address),
      priceTier: cleanText(lead.priceTier),
      status: cleanText(lead.status) ?? 'Listed',
      categories: Array.from(new Set(lead.categories.map((c) => c.trim()).filter(Boolean))),
      scrapedAt: lead.scrapedAt || new Date().toISOString(),
    };

    const primaryKey = makeLeadKey(normalized);
    const secondaryKey = `na:${normalized.name.toLowerCase().replace(/[^a-z0-9]/g, '')}|${(
      normalized.address ?? ''
    )
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')}`;

    const existingKey = map.has(primaryKey)
      ? primaryKey
      : nameAddrIndex.get(secondaryKey) && normalized.address
      ? nameAddrIndex.get(secondaryKey)!
      : null;

    if (existingKey && map.has(existingKey)) {
      map.set(existingKey, mergeLead(map.get(existingKey)!, normalized));
    } else {
      map.set(primaryKey, normalized);
      if (normalized.address) {
        nameAddrIndex.set(secondaryKey, primaryKey);
      }
    }
  }

  return Array.from(map.values());
}

/**
 * Detects WAF / DataDome / Cloudflare / CAPTCHA challenges from HTTP status and HTML content.
 */
export function detectChallenge(
  html: string,
  statusCode: number | null = 200
): { blocked: boolean; reason: string | null } {
  if (statusCode === 403) {
    return {
      blocked: true,
      reason: 'Yelp returned HTTP 403 Forbidden (server IP likely flagged by WAF or DataDome).',
    };
  }
  if (statusCode === 429) {
    return {
      blocked: true,
      reason: 'Yelp returned HTTP 429 Too Many Requests (rate limit reached).',
    };
  }
  if (statusCode === 503) {
    return {
      blocked: true,
      reason: 'Yelp returned HTTP 503 Service Unavailable (possible bot challenge page).',
    };
  }

  const lower = html.toLowerCase();
  const titleMatch = lower.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].trim() : '';

  const patterns: Array<{ test: boolean; reason: string }> = [
    {
      test: lower.includes('captcha-delivery.com') || lower.includes('dd.captcha'),
      reason: 'Detected DataDome CAPTCHA challenge (captcha-delivery.com).',
    },
    {
      test: lower.includes('cf-challenge') || lower.includes('just a moment...') || title.includes('just a moment'),
      reason: 'Detected Cloudflare JavaScript challenge page.',
    },
    {
      test: lower.includes('you have been blocked') || title.includes('you have been blocked'),
      reason: 'Page reports this IP address has been blocked by Yelp WAF.',
    },
    {
      test:
        (lower.includes('unusual activity') && lower.includes('yelp')) ||
        lower.includes('verify you are a human'),
      reason: 'Detected bot-verification challenge requesting human CAPTCHA completion.',
    },
    {
      test: lower.includes('px-captcha') || lower.includes('perimeterx'),
      reason: 'Detected PerimeterX bot challenge screen.',
    },
  ];

  for (const p of patterns) {
    if (p.test) {
      return { blocked: true, reason: p.reason };
    }
  }

  return { blocked: false, reason: null };
}

function extractFromJsonLd($: cheerio.CheerioAPI, scrapedAt: string): YelpLead[] {
  const leads: YelpLead[] = [];

  $('script[type="application/ld+json"]').each((_idx, el) => {
    const raw = $(el).html();
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    const queue: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];
    while (queue.length > 0) {
      const node = queue.shift();
      if (!node || typeof node !== 'object') continue;
      const obj = node as Record<string, unknown>;

      if (Array.isArray(obj['@graph'])) {
        queue.push(...(obj['@graph'] as unknown[]));
      }
      if (Array.isArray(obj.itemListElement)) {
        for (const listItem of obj.itemListElement) {
          if (listItem && typeof listItem === 'object') {
            const inner = (listItem as Record<string, unknown>).item ?? listItem;
            queue.push(inner);
          }
        }
      }

      const rawType = obj['@type'];
      const typeStr = Array.isArray(rawType) ? rawType.join(' ') : String(rawType ?? '');
      const isBusiness =
        /LocalBusiness|Restaurant|Store|Service|Dentist|Plumber|FoodEstablishment|HomeAndConstructionBusiness|ProfessionalService|Organization/i.test(
          typeStr
        );

      const url = normalizeYelpUrl(typeof obj.url === 'string' ? obj.url : null);
      const name = cleanText(typeof obj.name === 'string' ? obj.name : null);

      if ((isBusiness || url) && name) {
        const agg = (obj.aggregateRating as Record<string, unknown> | undefined) ?? {};
        leads.push({
          source: 'yelp',
          name,
          rating: parseNumber(agg.ratingValue),
          reviewCount: parseNumber(agg.reviewCount ?? agg.ratingCount),
          priceTier: cleanText(typeof obj.priceRange === 'string' ? obj.priceRange : null),
          categories: normalizeCategories(obj.servesCuisine ?? obj.category ?? (typeStr && typeStr !== 'LocalBusiness' ? typeStr : null)),
          phone: parsePhone(typeof obj.telephone === 'string' ? obj.telephone : null),
          website: sanitizeExternalWebsite(typeof obj.sameAs === 'string' ? obj.sameAs : null),
          address: formatAddress(obj.address),
          status: 'Listed',
          yelpUrl: url ?? '',
          scrapedAt,
        });
      }
    }
  });

  return leads;
}

function unescapeEmbeddedJson(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<!--') && trimmed.endsWith('-->')) {
    return trimmed.slice(4, -3).trim();
  }
  return trimmed
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractFromEmbeddedState($: cheerio.CheerioAPI, scrapedAt: string): YelpLead[] {
  const leads: YelpLead[] = [];

  const candidateScripts = $('script[data-hypernova-key], script[id="__NEXT_DATA__"], script[type="application/json"]');
  candidateScripts.each((_idx, el) => {
    const raw = $(el).html();
    if (!raw || raw.length < 30 || raw.length > 5_000_000) return;

    let data: unknown;
    try {
      data = JSON.parse(unescapeEmbeddedJson(raw));
    } catch {
      return;
    }

    const seen = new WeakSet<object>();
    const stack: unknown[] = [data];
    let visited = 0;

    while (stack.length > 0 && visited < 25_000) {
      visited += 1;
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (seen.has(node as object)) continue;
      seen.add(node as object);

      if (Array.isArray(node)) {
        for (const item of node) stack.push(item);
        continue;
      }

      const obj = node as Record<string, unknown>;
      const biz =
        obj.searchResultBusiness && typeof obj.searchResultBusiness === 'object'
          ? (obj.searchResultBusiness as Record<string, unknown>)
          : obj;

      const bizUrl = normalizeYelpUrl(
        typeof biz.businessUrl === 'string'
          ? biz.businessUrl
          : typeof biz.yelpUrl === 'string'
          ? biz.yelpUrl
          : null
      );
      const bizName = cleanText(typeof biz.name === 'string' ? biz.name : null);

      if (bizUrl && bizName && ('rating' in biz || 'reviewCount' in biz || 'categories' in biz)) {
        const snippetObj = (obj.snippet as Record<string, unknown> | undefined) ?? {};
        const openStatus =
          biz.isClosed === true
            ? 'Closed'
            : biz.isClosed === false
            ? 'Open'
            : cleanText(typeof biz.businessStatus === 'string' ? biz.businessStatus : null) ?? 'Listed';

        const neighborhoods = Array.isArray(biz.neighborhoods)
          ? biz.neighborhoods.filter((n): n is string => typeof n === 'string')
          : [];
        const rawAddress =
          formatAddress(biz.formattedAddress) ??
          (neighborhoods.length > 0 ? neighborhoods.join(', ') : null);

        leads.push({
          source: 'yelp',
          name: bizName,
          rating: parseNumber(biz.rating),
          reviewCount: parseNumber(biz.reviewCount),
          priceTier: cleanText(typeof biz.priceRange === 'string' ? biz.priceRange : null),
          categories: normalizeCategories(biz.categories),
          phone: parsePhone(
            typeof biz.phone === 'string'
              ? biz.phone
              : typeof snippetObj.text === 'string'
              ? snippetObj.text
              : null
          ),
          website: sanitizeExternalWebsite(
            typeof biz.website === 'string'
              ? biz.website
              : typeof biz.externalUrl === 'string'
              ? biz.externalUrl
              : null
          ),
          address: rawAddress,
          status: openStatus,
          yelpUrl: bizUrl,
          scrapedAt,
        });
      }

      for (const value of Object.values(obj)) {
        if (value && typeof value === 'object') {
          stack.push(value);
        }
      }
    }
  });

  return leads;
}

function extractFromDomCards($: cheerio.CheerioAPI, scrapedAt: string): YelpLead[] {
  const leads: YelpLead[] = [];
  const cardSelector = [
    '[data-testid="serp-ia-card"]',
    'div[class*="container__"][data-testid]',
    'li[data-testid]',
    'article.biz-listing',
    'div.search-result-card',
  ].join(', ');

  let cards = $(cardSelector);
  if (cards.length === 0) {
    // Fallback: locate unique parent containers around /biz/ heading links
    const containerSet = new Set<object>();
    $('h3 a[href*="/biz/"], h4 a[href*="/biz/"]').each((_i, el) => {
      const container = $(el).closest('li, article, div[data-testid], div.border-color--default__09f24__NPAKY');
      if (container.length > 0) {
        containerSet.add(container.get(0)!);
      }
    });
    cards = $(Array.from(containerSet) as never);
  }

  cards.each((_idx, el) => {
    const card = $(el);
    const bizLink = card.find('h3 a[href*="/biz/"], h4 a[href*="/biz/"], a[href^="/biz/"]').first();
    const rawHref = bizLink.attr('href');
    const yelpUrl = normalizeYelpUrl(rawHref);
    if (!yelpUrl) return;

    const rawName = cleanText(bizLink.text()) ?? cleanText(card.find('h3, h4').first().text());
    if (!rawName) return;

    // Rating via aria-label ("4.8 star rating") or explicit data attribute
    let rating: number | null = parseNumber(card.attr('data-rating'));
    if (rating === null) {
      const ariaRating = card.find('[aria-label*="star rating"]').first().attr('aria-label');
      if (ariaRating) rating = parseNumber(ariaRating);
    }

    // Review count
    let reviewCount: number | null = parseNumber(card.find('[data-testid="review-count"]').text());
    if (reviewCount === null) {
      const reviewText = card
        .find('span, a')
        .map((_i, s) => $(s).text().trim())
        .get()
        .find((t) => /^\(?\d[\d,]*\s*(?:reviews?)?\)?$/i.test(t) && /\d/.test(t));
      if (reviewText) reviewCount = parseNumber(reviewText);
    }

    // Price tier ($ to $$$$)
    const priceTier =
      cleanText(card.find('[data-testid="price-range"]').text()) ??
      card
        .find('span')
        .map((_i, s) => $(s).text().trim())
        .get()
        .find((t) => /^\${1,4}$/.test(t)) ??
      null;

    // Categories
    const categoryEls = card
      .find('a[href*="cflt="], [data-testid="category"], span.category-label')
      .map((_i, c) => cleanText($(c).text()))
      .get()
      .filter((c): c is string => Boolean(c));

    // Phone
    const phoneText =
      cleanText(card.find('a[href^="tel:"], [data-testid="phone"]').first().text()) ??
      card.text();
    const phone = parsePhone(phoneText);

    // Website
    const websiteHref =
      card.find('a[href*="/biz_redir"], a[data-testid="website-link"]').first().attr('href') ?? null;
    const website = sanitizeExternalWebsite(websiteHref);

    // Address
    const address =
      cleanText(card.find('address, [data-testid="address"]').first().text()) ?? null;

    // Status
    const cardText = card.text().toLowerCase();
    let status = 'Listed';
    if (cardText.includes('permanently closed')) status = 'Permanently Closed';
    else if (cardText.includes('closed now') || /\bclosed\b/.test(cleanText(card.find('[data-testid="status"]').text())?.toLowerCase() ?? '')) {
      status = 'Closed';
    } else if (cardText.includes('open now') || cardText.includes('open 24 hours')) {
      status = 'Open';
    }

    leads.push({
      source: 'yelp',
      name: stripLeadingIndex(rawName),
      rating,
      reviewCount,
      priceTier,
      categories: Array.from(new Set(categoryEls)),
      phone,
      website,
      address,
      status,
      yelpUrl,
      scrapedAt,
    });
  });

  return leads;
}

/**
 * Pure parser for Yelp search results HTML. Works offline with fixtures.
 */
export function parseSearchPageHtml(html: string, statusCode: number | null = 200): ParseResult {
  const scrapedAt = new Date().toISOString();
  const challenge = detectChallenge(html, statusCode);

  if (challenge.blocked) {
    return {
      leads: [],
      diagnostics: {
        jsonLdCount: 0,
        embeddedStateCount: 0,
        domCardCount: 0,
        deduplicatedCount: 0,
        challengeDetected: true,
        challengeReason: challenge.reason,
        totalLeadsExtracted: 0,
      },
    };
  }

  const $ = cheerio.load(html);
  const jsonLdLeads = extractFromJsonLd($, scrapedAt);
  const embeddedLeads = extractFromEmbeddedState($, scrapedAt);
  const domLeads = extractFromDomCards($, scrapedAt);

  // Merge in priority order so structured JSON-LD/state enrich DOM cards and vice versa
  const combined = [...embeddedLeads, ...jsonLdLeads, ...domLeads].filter((lead) =>
    Boolean(lead.name)
  );
  const deduplicated = deduplicateLeads(combined);

  return {
    leads: deduplicated,
    diagnostics: {
      jsonLdCount: jsonLdLeads.length,
      embeddedStateCount: embeddedLeads.length,
      domCardCount: domLeads.length,
      deduplicatedCount: deduplicated.length,
      challengeDetected: false,
      challengeReason: null,
      totalLeadsExtracted: combined.length,
    },
  };
}

/**
 * Pure parser for Yelp business detail page HTML to enrich missing phone/website/address.
 */
export function parseDetailPageHtml(html: string): DetailEnrichmentResult {
  const $ = cheerio.load(html);
  let phone: string | null = null;
  let website: string | null = null;
  let address: string | null = null;
  let status: string | null = null;
  const categories: string[] = [];

  // JSON-LD first
  $('script[type="application/ld+json"]').each((_idx, el) => {
    const raw = $(el).html();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!phone && typeof parsed.telephone === 'string') {
        phone = parsePhone(parsed.telephone);
      }
      if (!address && parsed.address) {
        address = formatAddress(parsed.address);
      }
      if (parsed.servesCuisine) {
        categories.push(...normalizeCategories(parsed.servesCuisine));
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  // Phone fallback from tel: links or sidebar text
  if (!phone) {
    const telHref = $('a[href^="tel:"]').first().attr('href');
    phone =
      parsePhone(telHref?.replace(/^tel:/i, '')) ??
      parsePhone($('[data-testid="phone"], p:contains("Phone number")').parent().text());
  }

  // Website via Yelp redirect anchor
  const redirHref = $('a[href*="/biz_redir"]').first().attr('href');
  if (redirHref) {
    website = sanitizeExternalWebsite(redirHref);
  }
  if (!website) {
    const directSite = $('a[data-testid="website-link"], a[rel*="noopener"][target="_blank"]')
      .map((_i, a) => $(a).attr('href'))
      .get()
      .find((href) => href && !href.includes('yelp.com') && !href.includes('facebook.com'));
    if (directSite) website = sanitizeExternalWebsite(directSite);
  }

  // Address fallback
  if (!address) {
    address = cleanText($('address, [data-testid="address"]').first().text());
  }

  // Status fallback
  const statusText = cleanText($('[data-testid="business-status"], span:contains("Open"), span:contains("Closed")').first().text());
  if (statusText) {
    const lower = statusText.toLowerCase();
    if (lower.includes('permanently closed')) status = 'Permanently Closed';
    else if (lower.includes('closed')) status = 'Closed';
    else if (lower.includes('open')) status = 'Open';
  }

  // Categories fallback
  $('a[href*="cflt="]').each((_i, a) => {
    const label = cleanText($(a).text());
    if (label) categories.push(label);
  });

  return {
    phone,
    website,
    address,
    status,
    categories: Array.from(new Set(categories)),
  };
}

function randomDelay(minMs: number, maxMs: number): number {
  const low = Math.min(minMs, maxMs);
  const high = Math.max(minMs, maxMs);
  return Math.floor(low + Math.random() * (high - low + 1));
}

async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function parsePlaywrightProxy(proxyUrl: string): { server: string; username?: string; password?: string } | undefined {
  try {
    const parsed = new URL(proxyUrl);
    const server = `${parsed.protocol}//${parsed.host}`;
    const result: { server: string; username?: string; password?: string } = { server };
    if (parsed.username) result.username = decodeURIComponent(parsed.username);
    if (parsed.password) result.password = decodeURIComponent(parsed.password);
    return result;
  } catch {
    return undefined;
  }
}

export class YelpScraperEngine {
  private readonly config: ScraperConfig;
  private readonly cookieJar = new CookieJar();
  private readonly userAgent: string;
  private readonly dispatcher?: ProxyAgent;
  private browser: PlaywrightBrowserLike | null = null;
  private context: PlaywrightContextLike | null = null;

  constructor(config: ScraperConfig = loadScraperConfig()) {
    this.config = config;
    this.userAgent = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)]!;
    if (config.proxyUrl) {
      this.dispatcher = new ProxyAgent(config.proxyUrl);
    }
  }

  private async fetchHttpWithRetries(
    url: string,
    signal: AbortSignal,
    referer?: string
  ): Promise<{ html: string; status: number }> {
    let attempt = 0;

    while (attempt <= this.config.maxRetries) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const timeoutController = new AbortController();
      const timeoutTimer = setTimeout(() => timeoutController.abort(), this.config.requestTimeoutMs);
      const onParentAbort = () => timeoutController.abort();
      signal.addEventListener('abort', onParentAbort, { once: true });

      try {
        const res = await undiciFetch(url, {
          method: 'GET',
          headers: buildBrowserHeaders(this.userAgent, this.cookieJar.toHeader(), referer),
          redirect: 'follow',
          signal: timeoutController.signal,
          ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
        });

        this.cookieJar.storeFromHeaders(res.headers as unknown as Headers);
        const status = res.status;
        const html = await res.text();

        if ((status === 429 || status === 503) && attempt < this.config.maxRetries) {
          attempt += 1;
          const backoffMs = Math.round(3000 * Math.pow(2, attempt - 1) + Math.random() * 1500);
          await sleepWithAbort(backoffMs, signal);
          continue;
        }

        const challenge = detectChallenge(html, status);
        if (challenge.blocked) {
          throw new BlockedError(
            challenge.reason ?? `Blocked with HTTP ${status}`,
            status
          );
        }

        if (status >= 400) {
          throw new Error(`Unexpected HTTP status ${status} from Yelp.`);
        }

        return { html, status };
      } finally {
        clearTimeout(timeoutTimer);
        signal.removeEventListener('abort', onParentAbort);
      }
    }

    throw new BlockedError('Exceeded retry budget on HTTP 429/503 responses.', 429);
  }

  private async ensurePlaywrightContext(): Promise<PlaywrightContextLike> {
    if (this.context) return this.context;

    // 1. Serverless / Vercel path: playwright-core + @sparticuz/chromium
    if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
      const [{ chromium: pwChromium }, sparticuzModule] = await Promise.all([
        import('playwright-core'),
        import('@sparticuz/chromium'),
      ]);
      const sparticuz = sparticuzModule.default;
      const executablePath = await sparticuz.executablePath();
      const args = Array.from(new Set([...sparticuz.args, '--disable-dev-shm-usage']));

      this.browser = (await pwChromium.launch({
        headless: true,
        executablePath,
        args,
      })) as PlaywrightBrowserLike;
    } else {
      // 2. Railway / Docker / local path: full playwright first, then playwright-core + @sparticuz/chromium
      let launched = false;
      try {
        const moduleName = 'playwright';
        const pw = (await import(/* @vite-ignore */ moduleName)) as PlaywrightModuleLike;
        this.browser = await pw.chromium.launch({
          headless: true,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        });
        launched = true;
      } catch {
        // Fall through to playwright-core + @sparticuz/chromium
      }

      if (!launched) {
        try {
          const [{ chromium: pwChromium }, sparticuzModule] = await Promise.all([
            import('playwright-core'),
            import('@sparticuz/chromium'),
          ]);
          const sparticuz = sparticuzModule.default;
          const executablePath = await sparticuz.executablePath();
          this.browser = (await pwChromium.launch({
            headless: true,
            executablePath,
            args: Array.from(new Set([...sparticuz.args, '--disable-dev-shm-usage'])),
          })) as PlaywrightBrowserLike;
        } catch (err) {
          throw new BlockedError(
            `YELP_USE_PLAYWRIGHT=true is set, but Chromium could not launch: ${
              err instanceof Error ? err.message : String(err)
            }. On Docker/Railway build with --build-arg INSTALL_PLAYWRIGHT=true, or configure YELP_PROXY_URL.`,
            null
          );
        }
      }
    }

    if (!this.browser) {
      throw new BlockedError(
        'Playwright Chromium browser failed to initialize.',
        null
      );
    }

    this.context = await this.browser.newContext({
      userAgent: this.userAgent,
      locale: 'en-US',
      viewport: { width: 1366, height: 840 },
      proxy: this.config.proxyUrl ? parsePlaywrightProxy(this.config.proxyUrl) : undefined,
    });
    return this.context;
  }

  private async fetchWithPlaywright(
    url: string,
    signal: AbortSignal
  ): Promise<{ html: string; status: number }> {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const context = await this.ensurePlaywrightContext();
    const page = await context.newPage();
    await page.setExtraHTTPHeaders({
      'Accept-Language': 'en-US,en;q=0.9',
    });

    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: this.config.requestTimeoutMs + 15_000,
    });
    // Allow client-side JS / challenge redirect to settle briefly
    await page.waitForTimeout(3000);
    const status = response ? response.status() : 200;
    const html = await page.content();

    const challenge = detectChallenge(html, status);
    if (challenge.blocked) {
      throw new BlockedError(
        `Playwright Chromium fallback also encountered bot protection: ${challenge.reason}`,
        status
      );
    }

    return { html, status };
  }

  private async fetchPage(
    url: string,
    signal: AbortSignal,
    currentEngine: ScrapeEngineMode,
    referer?: string,
    onFallback?: (warning: string) => void
  ): Promise<{ html: string; status: number; engine: ScrapeEngineMode }> {
    if (currentEngine === 'playwright') {
      const res = await this.fetchWithPlaywright(url, signal);
      return { ...res, engine: 'playwright' };
    }

    try {
      const res = await this.fetchHttpWithRetries(url, signal, referer);
      return { ...res, engine: 'http' };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (err instanceof BlockedError && this.config.usePlaywright) {
        onFallback?.(
          `HTTP request blocked (${err.reason}). Switching to Playwright headless fallback.`
        );
        const pwRes = await this.fetchWithPlaywright(url, signal);
        return { ...pwRes, engine: 'playwright' };
      }
      throw err;
    }
  }

  public async close(): Promise<void> {
    if (this.context) {
      await this.context.close().catch(() => undefined);
      this.context = null;
    }
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
    if (this.dispatcher) {
      await this.dispatcher.close().catch(() => undefined);
    }
  }

  public async run(
    params: { term: string; location: string; maxPages: number; enrichDetails: boolean },
    signal: AbortSignal,
    onProgress: (event: ScrapeProgressEvent) => void
  ): Promise<ScrapeRunResult> {
    const warnings: string[] = [];
    let engine: ScrapeEngineMode = 'http';
    let pagesScraped = 0;
    let detailsEnriched = 0;
    let leads: YelpLead[] = [];
    let previousUrl: string | undefined;

    try {
      for (let pageIndex = 0; pageIndex < params.maxPages; pageIndex += 1) {
        if (signal.aborted) {
          return {
            status: 'cancelled',
            engine,
            pagesScraped,
            detailsEnriched,
            leads,
            blockedReason: null,
            error: null,
            warnings,
          };
        }

        const offset = pageIndex * 10;
        const pageUrl = buildSearchUrl(params.term, params.location, offset);

        if (pageIndex > 0) {
          onProgress({
            stage: `Waiting politely before page ${pageIndex + 1} of ${params.maxPages}`,
            progress: Math.round(((pageIndex) / (params.maxPages + (params.enrichDetails ? 1 : 0))) * 100),
            pagesScraped,
            leads,
            engine,
            detailsEnriched,
          });
          await sleepWithAbort(randomDelay(this.config.minDelayMs, this.config.maxDelayMs), signal);
        }

        onProgress({
          stage: `Fetching search page ${pageIndex + 1} of ${params.maxPages} (${engine})`,
          progress: Math.round(((pageIndex + 0.35) / (params.maxPages + (params.enrichDetails ? 1 : 0))) * 100),
          pagesScraped,
          leads,
          engine,
          detailsEnriched,
        });

        const fetched = await this.fetchPage(
          pageUrl,
          signal,
          engine,
          previousUrl,
          (warning) => warnings.push(warning)
        );
        engine = fetched.engine;
        previousUrl = pageUrl;

        const parsed = parseSearchPageHtml(fetched.html, fetched.status);
        if (parsed.diagnostics.challengeDetected) {
          throw new BlockedError(
            parsed.diagnostics.challengeReason ?? 'Yelp returned a bot challenge page.',
            fetched.status
          );
        }

        pagesScraped += 1;
        leads = deduplicateLeads([...leads, ...parsed.leads]);

        if (parsed.leads.length === 0) {
          warnings.push(
            `Page ${pageIndex + 1} returned 0 parseable business cards. Stopping pagination early.`
          );
          break;
        }

        onProgress({
          stage: `Parsed page ${pageIndex + 1} — ${leads.length} unique leads collected`,
          progress: Math.round((pagesScraped / (params.maxPages + (params.enrichDetails ? 1 : 0))) * 100),
          pagesScraped,
          leads,
          engine,
          detailsEnriched,
        });
      }

      // Optional detail enrichment under a stricter rate limit
      if (params.enrichDetails && leads.length > 0 && !signal.aborted) {
        const candidates = leads
          .map((lead, index) => ({ lead, index }))
          .filter(({ lead }) => (!lead.phone || !lead.website) && Boolean(normalizeYelpUrl(lead.yelpUrl)));

        for (let i = 0; i < candidates.length; i += 1) {
          if (signal.aborted) {
            return {
              status: 'cancelled',
              engine,
              pagesScraped,
              detailsEnriched,
              leads,
              blockedReason: null,
              error: null,
              warnings,
            };
          }

          const { lead, index } = candidates[i]!;
          const safeDetailUrl = normalizeYelpUrl(lead.yelpUrl);
          if (!safeDetailUrl) continue;

          onProgress({
            stage: `Enriching details (${i + 1}/${candidates.length}): ${lead.name}`,
            progress: Math.min(98, Math.round(80 + (i / candidates.length) * 18)),
            pagesScraped,
            leads,
            engine,
            detailsEnriched,
          });

          await sleepWithAbort(
            randomDelay(this.config.detailMinDelayMs, this.config.detailMaxDelayMs),
            signal
          );

          try {
            const detailRes = await this.fetchPage(
              safeDetailUrl,
              signal,
              engine,
              previousUrl,
              (warning) => warnings.push(warning)
            );
            engine = detailRes.engine;
            const detail = parseDetailPageHtml(detailRes.html);

            leads[index] = {
              ...lead,
              phone: lead.phone ?? detail.phone,
              website: lead.website ?? detail.website,
              address: lead.address ?? detail.address,
              status: detail.status ?? (lead.status === 'Listed' ? 'Enriched' : lead.status),
              categories:
                lead.categories.length > 0
                  ? Array.from(new Set([...lead.categories, ...detail.categories]))
                  : detail.categories,
            };
            detailsEnriched += 1;
          } catch (detailErr) {
            if (detailErr instanceof DOMException && detailErr.name === 'AbortError') throw detailErr;
            if (detailErr instanceof BlockedError) {
              warnings.push(
                `Stopped detail enrichment early after ${detailsEnriched} pages due to bot protection: ${detailErr.reason}`
              );
              break;
            }
            warnings.push(`Skipped detail page for ${lead.name}: ${(detailErr as Error).message}`);
          }
        }
      }

      return {
        status: 'completed',
        engine,
        pagesScraped,
        detailsEnriched,
        leads,
        blockedReason: null,
        error: null,
        warnings,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          status: 'cancelled',
          engine,
          pagesScraped,
          detailsEnriched,
          leads,
          blockedReason: null,
          error: null,
          warnings,
        };
      }
      if (err instanceof BlockedError) {
        return {
          status: 'blocked',
          engine,
          pagesScraped,
          detailsEnriched,
          leads,
          blockedReason: err.reason,
          error: null,
          warnings,
        };
      }
      return {
        status: 'failed',
        engine,
        pagesScraped,
        detailsEnriched,
        leads,
        blockedReason: null,
        error: err instanceof Error ? err.message : 'Unexpected scraper error.',
        warnings,
      };
    } finally {
      await this.close();
    }
  }
}
