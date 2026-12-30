import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { JobStore } from './jobs/jobStore.js';
import { buildSafeCsvFilename, leadsToCsv } from './scraper/csv.js';
import {
  detectChallenge,
  loadScraperConfig,
  parseDetailPageHtml,
  parseSearchPageHtml,
} from './scraper/yelpScraper.js';

const scrapeSchema = z.object({
  term: z.string().trim().min(1, 'Keyword or category is required.').max(120),
  location: z.string().trim().min(1, 'Location is required.').max(120),
  maxPages: z.coerce.number().int().min(1).max(10).default(2),
  enrichDetails: z.boolean().optional().default(false),
});

const previewSchema = z.object({
  html: z.string().min(1, 'HTML content is required.').max(1_500_000),
});

const isVercelRuntime = () => Boolean(process.env.VERCEL);

function readFixture(filename: string): string {
  const safeName = path.basename(filename);
  const candidates = [
    path.resolve(process.cwd(), 'tests', 'fixtures', safeName),
    path.resolve(process.cwd(), '..', 'tests', 'fixtures', safeName),
  ];

  for (const candidate of candidates) {
    const dir = path.dirname(candidate);
    if (candidate.startsWith(dir + path.sep) && fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }

  throw new Error(`Fixture file not found: ${safeName}`);
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  const jobStore = new JobStore();

  app.get('/health', (_req, res) => {
    const config = loadScraperConfig();
    res.json({
      status: 'ok',
      runtime: isVercelRuntime() ? 'vercel' : 'node',
      uptimeSeconds: Math.round(process.uptime()),
      playwrightEnabled: config.usePlaywright,
      proxyConfigured: Boolean(config.proxyUrl),
    });
  });

  app.get('/api/config', (_req, res) => {
    const config = loadScraperConfig();
    const onVercel = isVercelRuntime();
    res.json({
      runtime: onVercel ? 'vercel' : 'node',
      playwrightEnabled: config.usePlaywright,
      proxyConfigured: Boolean(config.proxyUrl),
      minDelayMs: config.minDelayMs,
      maxDelayMs: config.maxDelayMs,
      maxPagesLimit: onVercel ? 3 : 10,
    });
  });

  app.get('/api/jobs', (_req, res) => {
    res.json({ jobs: jobStore.listSummaries() });
  });

  app.post('/api/scrape', async (req, res) => {
    const parsed = scrapeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid scrape request parameters.',
        issues: parsed.error.issues,
      });
      return;
    }

    if (isVercelRuntime()) {
      // On Vercel serverless, complete the job inside the invocation before the container freezes
      const clampedRequest = {
        ...parsed.data,
        maxPages: Math.min(parsed.data.maxPages, 3),
      };
      const job = await jobStore.createAndRunJobSync(clampedRequest);
      res.status(200).json({
        jobId: job.id,
        status: job.status,
        job,
      });
      return;
    }

    const job = jobStore.createAndStartJob(parsed.data);
    res.status(202).json({
      jobId: job.id,
      status: job.status,
    });
  });

  app.post('/api/scrape/fixture', (_req, res) => {
    try {
      const searchHtml = readFixture('yelp-search-sample.html');
      const detailHtml = readFixture('yelp-detail-sample.html');
      const job = jobStore.runFixtureJob(searchHtml, detailHtml);
      res.status(201).json({
        jobId: job.id,
        status: job.status,
        job,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to execute fixture parse.',
      });
    }
  });

  app.get('/api/jobs/:jobId', (req, res) => {
    const job = jobStore.getJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    res.json(job);
  });

  app.post('/api/jobs/:jobId/cancel', (req, res) => {
    const job = jobStore.cancelJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    res.json(job);
  });

  app.delete('/api/jobs/:jobId', (req, res) => {
    const deleted = jobStore.deleteJob(req.params.jobId);
    if (!deleted) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  app.get('/api/jobs/:jobId/export.csv', (req, res) => {
    const job = jobStore.getJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }

    const filename = buildSafeCsvFilename(job.term, job.location, job.id);
    const csv = leadsToCsv(job.leads);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(csv);
  });

  app.get('/api/parser/test', (_req, res) => {
    try {
      const searchHtml = readFixture('yelp-search-sample.html');
      const detailHtml = readFixture('yelp-detail-sample.html');
      const blockedHtml = readFixture('yelp-blocked-sample.html');

      const searchResult = parseSearchPageHtml(searchHtml, 200);
      const detailResult = parseDetailPageHtml(detailHtml);
      const blockedResult = detectChallenge(blockedHtml, 403);

      res.json({
        search: searchResult,
        detail: detailResult,
        blockedCheck: blockedResult,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Parser fixture test failed.',
      });
    }
  });

  app.post('/api/parser/preview', (req, res) => {
    const parsed = previewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid HTML input.' });
      return;
    }

    const result = parseSearchPageHtml(parsed.data.html, 200);
    res.json(result);
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const message = err instanceof Error ? err.message : 'Unexpected server error.';
      if (!res.headersSent) {
        res.status(500).json({ error: message });
      }
    }
  );

  return app;
}
