import type { YelpLead } from './types';

export const CSV_HEADERS = [
  'source',
  'name',
  'rating',
  'reviewCount',
  'priceTier',
  'categories',
  'phone',
  'website',
  'address',
  'status',
  'yelpUrl',
  'scrapedAt',
] as const;

const PHONE_LIKE_PATTERN = /^[+-]?\(?\d[\d\s().-]*$/;

/**
 * Neutralizes spreadsheet formula injection while keeping valid phone numbers intact.
 */
function sanitizeFormulaCell(value: string): string {
  if (!value) return value;
  const first = value[0];
  if (first === '=' || first === '@' || first === '\t' || first === '\r') {
    return `'${value}`;
  }
  if ((first === '+' || first === '-') && !PHONE_LIKE_PATTERN.test(value.trim())) {
    return `'${value}`;
  }
  return value;
}

/**
 * Escapes a single value according to RFC-4180.
 */
export function escapeCsvField(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  const text = sanitizeFormulaCell(String(raw));
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Converts leads array to an RFC-4180 compliant CSV string with CRLF line endings.
 */
export function leadsToCsv(leads: YelpLead[]): string {
  const headerRow = CSV_HEADERS.join(',');
  const dataRows = leads.map((lead) =>
    [
      lead.source,
      lead.name,
      lead.rating ?? '',
      lead.reviewCount ?? '',
      lead.priceTier ?? '',
      lead.categories.join('; '),
      lead.phone ?? '',
      lead.website ?? '',
      lead.address ?? '',
      lead.status,
      lead.yelpUrl,
      lead.scrapedAt,
    ]
      .map(escapeCsvField)
      .join(',')
  );

  return [headerRow, ...dataRows].join('\r\n') + '\r\n';
}

export function buildSafeCsvFilename(term: string, location: string, jobId: string): string {
  const slug = (input: string) =>
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'query';

  const shortId = jobId.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 8);
  return `yelp-${slug(term)}-${slug(location)}-${shortId}.csv`;
}
