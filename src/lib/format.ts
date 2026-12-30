import type { YelpLead } from '../scraper/types';

/**
 * Safely parses a fetch Response as JSON, surfacing plain-text server errors
 * (e.g., Vercel 500/504 pages) cleanly instead of throwing a SyntaxError.
 */
export async function readJsonResponse<T = Record<string, unknown>>(res: Response): Promise<T> {
  const raw = await res.text();
  if (!raw) {
    throw new Error(`Server returned an empty response (HTTP ${res.status}).`);
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    const snippet = raw.replace(/\s+/g, ' ').trim().slice(0, 180);
    throw new Error(`Server error (HTTP ${res.status}): ${snippet}`);
  }
}

/**
 * Validates that a URL uses http: or https: before rendering it in an anchor href.
 */
export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function formatDomain(raw: string | null | undefined): string {
  const safe = safeExternalUrl(raw);
  if (!safe) return '';
  try {
    return new URL(safe).hostname.replace(/^www\./i, '');
  } catch {
    return safe;
  }
}

export function formatElapsed(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Serializes leads as tab-separated values for clean paste into Google Sheets / Excel.
 */
export function leadsToTsv(leads: YelpLead[]): string {
  const headers = [
    'Name',
    'Rating',
    'Reviews',
    'Price',
    'Categories',
    'Phone',
    'Website',
    'Address',
    'Status',
    'Yelp URL',
  ];

  const cleanCell = (value: unknown) =>
    String(value ?? '')
      .replace(/\t/g, ' ')
      .replace(/\r?\n/g, ' ')
      .trim();

  const rows = leads.map((lead) =>
    [
      lead.name,
      lead.rating ?? '',
      lead.reviewCount ?? '',
      lead.priceTier ?? '',
      lead.categories.join(', '),
      lead.phone ?? '',
      lead.website ?? '',
      lead.address ?? '',
      lead.status,
      lead.yelpUrl,
    ]
      .map(cleanCell)
      .join('\t')
  );

  return [headers.join('\t'), ...rows].join('\n');
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'completed':
      return 'Completed';
    case 'blocked':
      return 'Blocked';
    case 'cancelled':
      return 'Cancelled';
    case 'failed':
      return 'Failed';
    default:
      return status;
  }
}

export function statusTextTone(status: string): string {
  switch (status) {
    case 'completed':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'blocked':
    case 'failed':
      return 'text-rose-700 dark:text-rose-400';
    case 'running':
    case 'queued':
      return 'text-amber-700 dark:text-amber-400';
    default:
      return 'text-slate-600 dark:text-slate-400';
  }
}
