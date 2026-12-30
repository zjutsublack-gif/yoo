export type JobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'blocked'
  | 'cancelled'
  | 'failed';

export type ScrapeEngineMode = 'http' | 'playwright' | 'fixture';

export interface YelpLead {
  source: 'yelp';
  name: string;
  rating: number | null;
  reviewCount: number | null;
  priceTier: string | null;
  categories: string[];
  phone: string | null;
  website: string | null;
  address: string | null;
  status: string;
  yelpUrl: string;
  scrapedAt: string;
}

export interface ScrapeRequest {
  term: string;
  location: string;
  maxPages: number;
  enrichDetails?: boolean;
}

export interface ScrapeJobSummary {
  id: string;
  term: string;
  location: string;
  maxPages: number;
  enrichDetails: boolean;
  status: JobStatus;
  engine: ScrapeEngineMode;
  progress: number;
  pagesScraped: number;
  leadsFound: number;
  phonesFound: number;
  websitesFound: number;
  blockedReason: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  elapsedMs: number;
}

export interface ScrapeJob extends ScrapeJobSummary {
  leads: YelpLead[];
  stage: string;
  detailsEnriched: number;
  warnings: string[];
}

export interface ParseDiagnostics {
  jsonLdCount: number;
  embeddedStateCount: number;
  domCardCount: number;
  deduplicatedCount: number;
  challengeDetected: boolean;
  challengeReason: string | null;
  totalLeadsExtracted: number;
}

export interface ParseResult {
  leads: YelpLead[];
  diagnostics: ParseDiagnostics;
}

export interface DetailEnrichmentResult {
  phone: string | null;
  website: string | null;
  address: string | null;
  status: string | null;
  categories: string[];
}
