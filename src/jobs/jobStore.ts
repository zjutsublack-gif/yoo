import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  JobStatus,
  ScrapeEngineMode,
  ScrapeJob,
  ScrapeJobSummary,
  ScrapeRequest,
  YelpLead,
} from '../scraper/types';
import {
  YelpScraperEngine,
  deduplicateLeads,
  loadScraperConfig,
  parseDetailPageHtml,
  parseSearchPageHtml,
} from '../scraper/yelpScraper.js';

const MAX_STORED_JOBS = 40;

function resolveStorePath(): string {
  const baseDir = process.env.VERCEL
    ? path.resolve('/tmp', 'leadharbor')
    : path.resolve(process.cwd(), 'data');
  const envPath = process.env.JOB_STORE_PATH?.trim();
  if (!envPath) {
    return path.join(baseDir, 'jobs.json');
  }
  const candidate = path.resolve(process.cwd(), envPath);
  if (
    candidate.startsWith(baseDir + path.sep) ||
    candidate === path.join(baseDir, path.basename(candidate))
  ) {
    return candidate;
  }
  // Keep persistence confined to the configured data directory
  return path.join(baseDir, path.basename(candidate));
}

function summarizeJob(job: ScrapeJob): ScrapeJobSummary {
  const now = job.finishedAt ? Date.parse(job.finishedAt) : Date.now();
  const started = Date.parse(job.startedAt);
  const elapsedMs = Number.isFinite(now - started) ? Math.max(0, now - started) : job.elapsedMs;

  return {
    id: job.id,
    term: job.term,
    location: job.location,
    maxPages: job.maxPages,
    enrichDetails: job.enrichDetails,
    status: job.status,
    engine: job.engine,
    progress: job.progress,
    pagesScraped: job.pagesScraped,
    leadsFound: job.leads.length,
    phonesFound: job.leads.filter((l) => Boolean(l.phone)).length,
    websitesFound: job.leads.filter((l) => Boolean(l.website)).length,
    blockedReason: job.blockedReason,
    error: job.error,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    elapsedMs,
  };
}

export class JobStore {
  private readonly jobs = new Map<string, ScrapeJob>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly storePath: string;
  private persistTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.storePath = resolveStorePath();
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw) as ScrapeJob[];
      if (!Array.isArray(parsed)) return;

      for (const job of parsed.slice(0, MAX_STORED_JOBS)) {
        if (!job || typeof job.id !== 'string') continue;
        // Mark orphaned in-flight jobs from a previous server restart as failed
        const normalizedStatus: JobStatus =
          job.status === 'running' || job.status === 'queued' ? 'failed' : job.status;
        this.jobs.set(job.id, {
          ...job,
          status: normalizedStatus,
          error:
            normalizedStatus === 'failed' && !job.error && job.status === 'running'
              ? 'Server restarted while job was in progress.'
              : job.error,
          leads: Array.isArray(job.leads) ? job.leads : [],
          warnings: Array.isArray(job.warnings) ? job.warnings : [],
        });
      }
    } catch {
      // Ignore unreadable persistence files on startup and continue in memory
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushToDisk();
    }, 350);
  }

  private flushToDisk(): void {
    try {
      const dir = path.dirname(this.storePath);
      fs.mkdirSync(dir, { recursive: true });
      const ordered = Array.from(this.jobs.values())
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
        .slice(0, MAX_STORED_JOBS);

      const tmpPath = `${this.storePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(ordered, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.storePath);
    } catch {
      // Gracefully operate in memory if filesystem is read-only
    }
  }

  private pruneOldJobs(): void {
    if (this.jobs.size <= MAX_STORED_JOBS) return;
    const sorted = Array.from(this.jobs.values()).sort(
      (a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)
    );
    for (const old of sorted.slice(MAX_STORED_JOBS)) {
      if (old.status !== 'running' && old.status !== 'queued') {
        this.jobs.delete(old.id);
      }
    }
  }

  public getJob(jobId: string): ScrapeJob | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    const now = job.finishedAt ? Date.parse(job.finishedAt) : Date.now();
    const started = Date.parse(job.startedAt);
    return {
      ...job,
      leadsFound: job.leads.length,
      phonesFound: job.leads.filter((l) => Boolean(l.phone)).length,
      websitesFound: job.leads.filter((l) => Boolean(l.website)).length,
      elapsedMs: Number.isFinite(now - started) ? Math.max(0, now - started) : job.elapsedMs,
    };
  }

  public listSummaries(): ScrapeJobSummary[] {
    return Array.from(this.jobs.values())
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
      .map(summarizeJob);
  }

  public deleteJob(jobId: string): boolean {
    const active = this.controllers.get(jobId);
    if (active) {
      active.abort();
      this.controllers.delete(jobId);
    }
    const deleted = this.jobs.delete(jobId);
    if (deleted) this.schedulePersist();
    return deleted;
  }

  public createAndStartJob(request: ScrapeRequest): ScrapeJob {
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    const job: ScrapeJob = {
      id,
      term: request.term.trim(),
      location: request.location.trim(),
      maxPages: request.maxPages,
      enrichDetails: Boolean(request.enrichDetails),
      status: 'queued',
      engine: 'http',
      progress: 0,
      pagesScraped: 0,
      leadsFound: 0,
      phonesFound: 0,
      websitesFound: 0,
      blockedReason: null,
      error: null,
      startedAt,
      finishedAt: null,
      elapsedMs: 0,
      leads: [],
      stage: 'Queued for server-side scraping',
      detailsEnriched: 0,
      warnings: [],
    };

    this.jobs.set(id, job);
    this.pruneOldJobs();
    this.schedulePersist();

    const controller = new AbortController();
    this.controllers.set(id, controller);

    // Run asynchronously with concurrency 1 per job
    setImmediate(() => {
      void this.executeJob(id, request, controller);
    });

    return job;
  }

  /**
   * Executes a scrape job synchronously within the current HTTP request lifecycle.
   * Used on serverless runtimes (e.g., Vercel) where background timers freeze after response.
   */
  public async createAndRunJobSync(request: ScrapeRequest): Promise<ScrapeJob> {
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    const job: ScrapeJob = {
      id,
      term: request.term.trim(),
      location: request.location.trim(),
      maxPages: request.maxPages,
      enrichDetails: Boolean(request.enrichDetails),
      status: 'queued',
      engine: 'http',
      progress: 0,
      pagesScraped: 0,
      leadsFound: 0,
      phonesFound: 0,
      websitesFound: 0,
      blockedReason: null,
      error: null,
      startedAt,
      finishedAt: null,
      elapsedMs: 0,
      leads: [],
      stage: 'Queued for server-side scraping',
      detailsEnriched: 0,
      warnings: [],
    };

    this.jobs.set(id, job);
    this.pruneOldJobs();

    const controller = new AbortController();
    this.controllers.set(id, controller);
    await this.executeJob(id, request, controller);
    this.flushToDisk();
    return this.getJob(id) ?? job;
  }

  private async executeJob(
    jobId: string,
    request: ScrapeRequest,
    controller: AbortController
  ): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;

    job.status = 'running';
    job.stage = 'Initializing HTTP-first session';
    this.schedulePersist();

    const engine = new YelpScraperEngine(loadScraperConfig());
    const result = await engine.run(
      {
        term: request.term,
        location: request.location,
        maxPages: request.maxPages,
        enrichDetails: Boolean(request.enrichDetails),
      },
      controller.signal,
      (event) => {
        const current = this.jobs.get(jobId);
        if (!current) return;
        current.stage = event.stage;
        current.progress = Math.max(0, Math.min(99, event.progress));
        current.pagesScraped = event.pagesScraped;
        current.leads = event.leads;
        current.leadsFound = event.leads.length;
        current.phonesFound = event.leads.filter((l) => Boolean(l.phone)).length;
        current.websitesFound = event.leads.filter((l) => Boolean(l.website)).length;
        current.engine = event.engine;
        current.detailsEnriched = event.detailsEnriched;
        if (event.warning) {
          current.warnings.push(event.warning);
        }
        this.schedulePersist();
      }
    );

    this.controllers.delete(jobId);
    const current = this.jobs.get(jobId);
    if (!current) return;

    current.status = result.status;
    current.engine = result.engine;
    current.pagesScraped = result.pagesScraped;
    current.detailsEnriched = result.detailsEnriched;
    current.leads = result.leads;
    current.leadsFound = result.leads.length;
    current.phonesFound = result.leads.filter((l) => Boolean(l.phone)).length;
    current.websitesFound = result.leads.filter((l) => Boolean(l.website)).length;
    current.blockedReason = result.blockedReason;
    current.error = result.error;
    current.warnings = Array.from(new Set([...current.warnings, ...result.warnings]));
    current.finishedAt = new Date().toISOString();
    current.elapsedMs = Math.max(0, Date.parse(current.finishedAt) - Date.parse(current.startedAt));
    current.progress = result.status === 'completed' ? 100 : current.progress;
    current.stage =
      result.status === 'completed'
        ? `Completed — ${current.leadsFound} unique leads`
        : result.status === 'blocked'
        ? 'Blocked by bot protection'
        : result.status === 'cancelled'
        ? 'Cancelled by user'
        : 'Failed';

    this.schedulePersist();
  }

  /**
   * Executes a local offline fixture parse job so users can inspect end-to-end
   * extraction, deduplication, enrichment, filtering, and CSV export without hitting live Yelp.
   */
  public runFixtureJob(searchHtml: string, detailHtml: string): ScrapeJob {
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    const parsed = parseSearchPageHtml(searchHtml, 200);
    const detail = parseDetailPageHtml(detailHtml);

    let enrichedCount = 0;
    const enrichedLeads: YelpLead[] = parsed.leads.map((lead) => {
      if (!lead.phone || !lead.website) {
        enrichedCount += 1;
        return {
          ...lead,
          phone: lead.phone ?? detail.phone,
          website: lead.website ?? detail.website,
          address: lead.address ?? detail.address,
          status: lead.status === 'Listed' && detail.status ? detail.status : 'Enriched',
          categories:
            lead.categories.length > 0
              ? Array.from(new Set([...lead.categories, ...detail.categories]))
              : detail.categories,
        };
      }
      return lead;
    });

    const leads = deduplicateLeads(enrichedLeads);
    const finishedAt = new Date().toISOString();
    const engineMode: ScrapeEngineMode = 'fixture';

    const job: ScrapeJob = {
      id,
      term: 'Fixture Sample',
      location: 'Austin, TX',
      maxPages: 1,
      enrichDetails: true,
      status: 'completed',
      engine: engineMode,
      progress: 100,
      pagesScraped: 1,
      leadsFound: leads.length,
      phonesFound: leads.filter((l) => Boolean(l.phone)).length,
      websitesFound: leads.filter((l) => Boolean(l.website)).length,
      blockedReason: null,
      error: null,
      startedAt,
      finishedAt,
      elapsedMs: Math.max(12, Date.parse(finishedAt) - Date.parse(startedAt)),
      leads,
      stage: `Fixture parsed — ${leads.length} unique leads (${parsed.diagnostics.totalLeadsExtracted} raw signals deduplicated)`,
      detailsEnriched: enrichedCount,
      warnings: [
        'Parsed from local HTML fixture (tests/fixtures/yelp-search-sample.html) — zero external requests sent.',
      ],
    };

    this.jobs.set(id, job);
    this.pruneOldJobs();
    this.schedulePersist();
    return job;
  }

  public cancelJob(jobId: string): ScrapeJob | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;

    const controller = this.controllers.get(jobId);
    if (controller) {
      controller.abort();
      this.controllers.delete(jobId);
    }

    if (job.status === 'queued' || job.status === 'running') {
      job.status = 'cancelled';
      job.stage = 'Cancelled by user';
      job.finishedAt = new Date().toISOString();
      job.elapsedMs = Math.max(0, Date.parse(job.finishedAt) - Date.parse(job.startedAt));
      this.schedulePersist();
    }

    return this.getJob(jobId);
  }
}
