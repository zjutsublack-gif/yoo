import {
  AlertTriangle,
  Check,
  ClipboardCopy,
  Download,
  Loader2,
  Moon,
  RotateCcw,
  Search,
  Square,
  Sun,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HistoryView } from './components/HistoryView';
import { ParserCheckView } from './components/ParserCheckView';
import { ResultsTable } from './components/ResultsTable';
import {
  formatElapsed,
  leadsToTsv,
  readJsonResponse,
  statusLabel,
  statusTextTone,
} from './lib/format';
import { buildSafeCsvFilename, leadsToCsv } from './scraper/csv';
import type { ScrapeJob, ScrapeJobSummary } from './scraper/types';

type ActiveTab = 'pipeline' | 'history' | 'parser';
type QuickFilter = 'all' | 'hasPhone' | 'hasWebsite';
type SortOption = 'default' | 'rating' | 'reviews' | 'name';

interface ServerConfig {
  runtime?: 'vercel' | 'node';
  playwrightEnabled: boolean;
  proxyConfigured: boolean;
  minDelayMs: number;
  maxDelayMs: number;
  maxPagesLimit: number;
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('leadharbor_theme');
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  });

  const [activeTab, setActiveTab] = useState<ActiveTab>('pipeline');
  const [term, setTerm] = useState('');
  const [location, setLocation] = useState('');
  const [maxPages, setMaxPages] = useState(2);
  const [enrichDetails, setEnrichDetails] = useState(false);

  const [currentJob, setCurrentJob] = useState<ScrapeJob | null>(null);
  const [history, setHistory] = useState<ScrapeJobSummary[]>([]);
  const [serverConfig, setServerConfig] = useState<ServerConfig | null>(null);

  const [searchFilter, setSearchFilter] = useState('');
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('default');

  const [formError, setFormError] = useState<string | null>(null);
  const [copiedSheets, setCopiedSheets] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const pollTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('leadharbor_theme', darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage errors
    }
  }, [darkMode]);

  const fetchHistory = useCallback(async () => {
    try {
      const res = await fetch('/api/jobs');
      if (!res.ok) return;
      const data = (await res.json()) as { jobs: ScrapeJobSummary[] };
      setHistory(Array.isArray(data.jobs) ? data.jobs : []);
    } catch {
      // Ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void fetchHistory();
    void (async () => {
      try {
        const res = await fetch('/api/config');
        if (!res.ok) return;
        setServerConfig((await res.json()) as ServerConfig);
      } catch {
        // Ignore
      }
    })();
  }, [fetchHistory]);

  const isRunning = currentJob?.status === 'queued' || currentJob?.status === 'running';

  // Live elapsed clock only while a job is actively running
  useEffect(() => {
    if (!isRunning) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [isRunning]);

  // Poll job endpoint until terminal status
  useEffect(() => {
    if (!currentJob || (currentJob.status !== 'queued' && currentJob.status !== 'running')) {
      if (pollTimerRef.current) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(`/api/jobs/${encodeURIComponent(currentJob.id)}`);
        if (!res.ok || cancelled) return;
        const updated = (await res.json()) as ScrapeJob;
        if (cancelled) return;
        setCurrentJob(updated);
        if (updated.status !== 'queued' && updated.status !== 'running') {
          void fetchHistory();
          return;
        }
      } catch {
        // Retry next tick
      }
      if (!cancelled) {
        pollTimerRef.current = window.setTimeout(poll, 900);
      }
    };

    pollTimerRef.current = window.setTimeout(poll, 700);
    return () => {
      cancelled = true;
      if (pollTimerRef.current) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [currentJob?.id, currentJob?.status, fetchHistory]);

  const handleStartScrape = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const trimmedTerm = term.trim();
    const trimmedLocation = location.trim();

    if (!trimmedTerm || !trimmedLocation) {
      setFormError('Enter both a keyword/category and a location before starting.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/scrape', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          term: trimmedTerm,
          location: trimmedLocation,
          maxPages,
          enrichDetails,
        }),
      });
      const data = await readJsonResponse<{
        jobId?: string;
        job?: ScrapeJob;
        error?: string;
      }>(res);
      if (!res.ok) {
        setFormError(data.error || 'Could not start scrape job.');
        return;
      }

      if (data.job) {
        // Serverless runtimes (e.g., Vercel) return the completed job directly
        setCurrentJob(data.job);
        setActiveTab('pipeline');
        void fetchHistory();
        return;
      }

      const jobRes = await fetch(`/api/jobs/${encodeURIComponent(data.jobId ?? '')}`);
      if (jobRes.ok) {
        const job = await readJsonResponse<ScrapeJob>(jobRes);
        setCurrentJob(job);
        setActiveTab('pipeline');
        void fetchHistory();
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Network error starting scrape job.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!currentJob) return;
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(currentJob.id)}/cancel`, {
        method: 'POST',
      });
      if (res.ok) {
        const updated = (await res.json()) as ScrapeJob;
        setCurrentJob(updated);
        void fetchHistory();
      }
    } catch {
      setFormError('Failed to cancel the running job.');
    }
  };

  const handleLoadFixture = async () => {
    setFormError(null);
    try {
      const res = await fetch('/api/scrape/fixture', { method: 'POST' });
      const data = await readJsonResponse<{ job?: ScrapeJob; error?: string }>(res);
      if (!res.ok || !data.job) {
        setFormError(data.error || 'Unable to parse sample fixture.');
        return;
      }
      setCurrentJob(data.job);
      setTerm('Fixture Sample');
      setLocation('Austin, TX');
      setSearchFilter('');
      setQuickFilter('all');
      setActiveTab('pipeline');
      void fetchHistory();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to load sample fixture.');
    }
  };

  const handleOpenSavedJob = async (jobId: string) => {
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
      if (!res.ok) return;
      const job = (await res.json()) as ScrapeJob;
      setCurrentJob(job);
      setTerm(job.term);
      setLocation(job.location);
      setMaxPages(job.maxPages);
      setEnrichDetails(job.enrichDetails);
      setSearchFilter('');
      setQuickFilter('all');
      setActiveTab('pipeline');
    } catch {
      // Ignore
    }
  };

  const handleDeleteSavedJob = async (jobId: string) => {
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
      if (!res.ok) return;
      if (currentJob?.id === jobId) {
        setCurrentJob(null);
      }
      void fetchHistory();
    } catch {
      // Ignore
    }
  };

  const handleClear = () => {
    setCurrentJob(null);
    setTerm('');
    setLocation('');
    setSearchFilter('');
    setQuickFilter('all');
    setSortBy('default');
    setFormError(null);
  };

  const filteredLeads = useMemo(() => {
    const raw = currentJob?.leads ?? [];
    const query = searchFilter.trim().toLowerCase();

    const filtered = raw.filter((lead) => {
      if (quickFilter === 'hasPhone' && !lead.phone) return false;
      if (quickFilter === 'hasWebsite' && !lead.website) return false;
      if (!query) return true;
      return (
        lead.name.toLowerCase().includes(query) ||
        lead.categories.some((c) => c.toLowerCase().includes(query)) ||
        (lead.address ?? '').toLowerCase().includes(query) ||
        (lead.phone ?? '').toLowerCase().includes(query) ||
        (lead.website ?? '').toLowerCase().includes(query)
      );
    });

    if (sortBy === 'default') return filtered;
    const copy = [...filtered];
    if (sortBy === 'rating') {
      copy.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
    } else if (sortBy === 'reviews') {
      copy.sort((a, b) => (b.reviewCount ?? -1) - (a.reviewCount ?? -1));
    } else if (sortBy === 'name') {
      copy.sort((a, b) => a.name.localeCompare(b.name));
    }
    return copy;
  }, [currentJob?.leads, searchFilter, quickFilter, sortBy]);

  const handleCopyForSheets = async () => {
    if (filteredLeads.length === 0) return;
    try {
      await navigator.clipboard.writeText(leadsToTsv(filteredLeads));
      setCopiedSheets(true);
      window.setTimeout(() => setCopiedSheets(false), 1800);
    } catch {
      setFormError('Clipboard access denied by browser. Use Export CSV instead.');
    }
  };

  const handleExportCsv = () => {
    if (!currentJob || currentJob.leads.length === 0) return;
    const csv = leadsToCsv(currentJob.leads);
    const filename = buildSafeCsvFilename(currentJob.term, currentJob.location, currentJob.id);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  };

  const maxPagesAllowed = serverConfig?.maxPagesLimit ?? 10;

  const liveElapsedMs = currentJob
    ? isRunning
      ? Math.max(0, nowTick - Date.parse(currentJob.startedAt))
      : currentJob.elapsedMs
    : 0;

  const hasResults = (currentJob?.leads.length ?? 0) > 0;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-[#0B0F17] dark:text-slate-100">
      {/* Top Bar: strict 3-zone contract */}
      <header className="sticky top-0 z-20 bg-white/90 dark:bg-[#0B0F17]/90 backdrop-blur border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-[1360px] mx-auto px-5 h-14 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('pipeline')}
            className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            LeadHarbor
          </button>

          <nav className="flex items-center gap-6 text-sm font-medium">
            {(
              [
                { id: 'pipeline', label: 'Pipeline' },
                { id: 'history', label: 'Recent Runs' },
                { id: 'parser', label: 'Parser Check' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative py-4 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === item.id
                    ? 'text-slate-900 dark:text-slate-100 after:content-[""] after:absolute after:bottom-0 after:inset-x-0 after:h-[2px] after:bg-rose-700 dark:after:bg-rose-500'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={() => setDarkMode((prev) => !prev)}
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{darkMode ? 'Light' : 'Dark'}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1360px] mx-auto px-5 py-6 space-y-6">
        {activeTab === 'history' && (
          <HistoryView
            jobs={history}
            activeJobId={currentJob?.id ?? null}
            onSelectJob={handleOpenSavedJob}
            onDeleteJob={handleDeleteSavedJob}
          />
        )}

        {activeTab === 'parser' && (
          <ParserCheckView onLoadFixtureToPipeline={handleLoadFixture} />
        )}

        {activeTab === 'pipeline' && (
          <>
            {/* Control Strip */}
            <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
              <form
                onSubmit={handleStartScrape}
                className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
              >
                <div className="md:col-span-4 space-y-1.5">
                  <label
                    htmlFor="yelp-term"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                  >
                    Keyword / Category
                  </label>
                  <input
                    id="yelp-term"
                    type="text"
                    value={term}
                    onChange={(e) => setTerm(e.target.value)}
                    placeholder="Plumbers, Coffee Shops, Dentists..."
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-rose-600 focus:outline-none"
                  />
                </div>

                <div className="md:col-span-4 space-y-1.5">
                  <label
                    htmlFor="yelp-location"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                  >
                    Location
                  </label>
                  <input
                    id="yelp-location"
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="Austin, TX"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-rose-600 focus:outline-none"
                  />
                </div>

                <div className="md:col-span-1 space-y-1.5">
                  <label
                    htmlFor="yelp-pages"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap"
                  >
                    Max Pages
                  </label>
                  <select
                    id="yelp-pages"
                    value={Math.min(maxPages, maxPagesAllowed)}
                    onChange={(e) => setMaxPages(Number(e.target.value))}
                    className="w-full h-10 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:border-rose-600 focus:outline-none"
                  >
                    {Array.from({ length: maxPagesAllowed }, (_, idx) => idx + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-3 flex items-center gap-2">
                  {isRunning ? (
                    <button
                      type="button"
                      onClick={handleCancel}
                      className="flex-1 h-10 inline-flex items-center justify-center gap-2 px-4 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span>Cancel</span>
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="flex-1 h-10 inline-flex items-center justify-center gap-2 px-4 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>Start Scrape</span>
                    </button>
                  )}
                </div>
              </form>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2.5 cursor-pointer select-none text-sm text-slate-700 dark:text-slate-300">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enrichDetails}
                    onClick={() => setEnrichDetails((prev) => !prev)}
                    className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors shrink-0 ${
                      enrichDetails ? 'bg-rose-700 dark:bg-rose-600' : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                        enrichDetails ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                  <span>Enrich missing phone &amp; website from detail pages</span>
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopyForSheets}
                    disabled={filteredLeads.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                  >
                    {copiedSheets ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <ClipboardCopy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedSheets ? 'Copied' : 'Copy for Sheets'}</span>
                  </button>

                  {currentJob && hasResults ? (
                    <button
                      type="button"
                      onClick={handleExportCsv}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Export CSV</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-400 dark:text-slate-600 border border-slate-200 dark:border-slate-800 rounded-lg cursor-not-allowed whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Export CSV</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleClear}
                    disabled={!currentJob && !term && !location}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Clear</span>
                  </button>
                </div>
              </div>

              {formError && (
                <p className="text-sm text-rose-700 dark:text-rose-400">{formError}</p>
              )}
            </section>

            {/* Blocked / Error Banner */}
            {currentJob?.status === 'blocked' && (
              <section
                role="alert"
                className="border border-amber-300 dark:border-amber-800/80 bg-amber-50/80 dark:bg-amber-950/30 rounded-lg p-4 flex items-start gap-3"
              >
                <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1.5 text-sm">
                  <div className="font-semibold text-amber-950 dark:text-amber-100">
                    Scrape blocked by Yelp bot protection
                  </div>
                  <p className="text-amber-900/90 dark:text-amber-200/90">
                    {currentJob.blockedReason ||
                      'Yelp returned a WAF or CAPTCHA challenge for this server IP address.'}
                  </p>
                  <p className="text-xs text-amber-800/90 dark:text-amber-300/80 leading-relaxed">
                    Cloud, Vercel, and Railway datacenter IP ranges are frequently rate-limited by
                    Yelp WAF. To scrape live pages reliably, set{' '}
                    <code className="font-mono bg-amber-100 dark:bg-amber-900/60 px-1 py-0.5 rounded">
                      YELP_PROXY_URL
                    </code>{' '}
                    to a residential or ISP proxy in your deployment environment variables. On
                    Railway/Docker you can also enable{' '}
                    <code className="font-mono bg-amber-100 dark:bg-amber-900/60 px-1 py-0.5 rounded">
                      YELP_USE_PLAYWRIGHT=true
                    </code>{' '}
                    (built with <code className="font-mono">--build-arg INSTALL_PLAYWRIGHT=true</code>
                    ). You can also test HTML extraction offline via{' '}
                    <button
                      type="button"
                      onClick={() => setActiveTab('parser')}
                      className="underline font-medium hover:text-amber-950 dark:hover:text-amber-100"
                    >
                      Parser Check
                    </button>
                    .
                  </p>
                </div>
              </section>
            )}

            {currentJob?.status === 'failed' && currentJob.error && (
              <section
                role="alert"
                className="border border-rose-300 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 rounded-lg p-4 text-sm text-rose-900 dark:text-rose-200"
              >
                <span className="font-semibold">Job failed:</span> {currentJob.error}
              </section>
            )}

            {/* KPI Strip */}
            <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 overflow-hidden">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Pages Scraped</div>
                  <div className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-slate-100">
                    {currentJob ? `${currentJob.pagesScraped}/${currentJob.maxPages}` : '0'}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Unique Leads</div>
                  <div className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-slate-100">
                    {currentJob?.leadsFound ?? 0}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Phones Found</div>
                  <div className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-slate-100">
                    {currentJob?.phonesFound ?? 0}
                  </div>
                </div>
                <div className="px-5 py-4">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Websites Found</div>
                  <div className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-slate-100">
                    {currentJob?.websitesFound ?? 0}
                  </div>
                </div>
                <div className="px-5 py-4 col-span-2 sm:col-span-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Elapsed Time</div>
                  <div className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-slate-100">
                    {currentJob ? formatElapsed(liveElapsedMs) : '0s'}
                  </div>
                </div>
              </div>

              {currentJob && (
                <div className="border-t border-slate-100 dark:border-slate-800 px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <div className="flex items-center gap-2 min-w-0">
                    {isRunning && <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-600 shrink-0" />}
                    <span className={`font-medium shrink-0 ${statusTextTone(currentJob.status)}`}>
                      {statusLabel(currentJob.status)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{currentJob.stage}</span>
                  </div>
                  <div className="font-mono tabular-nums shrink-0">
                    Engine: {currentJob.engine} · {currentJob.progress}%
                  </div>
                </div>
              )}

              {isRunning && (
                <div className="h-1 bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-rose-700 dark:bg-rose-500 transition-[width] duration-300"
                    style={{ width: `${Math.max(4, currentJob?.progress ?? 0)}%` }}
                  />
                </div>
              )}
            </section>

            {/* Warnings notice (non-blocking notes such as fixture notice or early enrichment stop) */}
            {currentJob && currentJob.warnings.length > 0 && currentJob.status !== 'blocked' && (
              <div className="text-xs text-slate-600 dark:text-slate-400 px-1 space-y-1">
                {currentJob.warnings.map((w, idx) => (
                  <p key={idx}>Note: {w}</p>
                ))}
              </div>
            )}

            {/* Results Section */}
            {currentJob && (hasResults || isRunning) ? (
              <section className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={searchFilter}
                        onChange={(e) => setSearchFilter(e.target.value)}
                        placeholder="Filter by name, category, address..."
                        className="h-9 pl-8 pr-3 w-64 max-w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-rose-600 focus:outline-none"
                      />
                    </div>

                    <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'hasPhone', label: 'Has Phone' },
                          { id: 'hasWebsite', label: 'Has Website' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setQuickFilter(tab.id)}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            quickFilter === tab.id
                              ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums">
                      Showing {filteredLeads.length} of {currentJob.leads.length}
                    </span>
                    <select
                      aria-label="Sort results"
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SortOption)}
                      className="h-8 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-700 dark:text-slate-300 focus:border-rose-600 focus:outline-none"
                    >
                      <option value="default">Sort: Default</option>
                      <option value="rating">Sort: Highest Rating</option>
                      <option value="reviews">Sort: Most Reviews</option>
                      <option value="name">Sort: Name (A–Z)</option>
                    </select>
                  </div>
                </div>

                {filteredLeads.length > 0 || isRunning ? (
                  <ResultsTable leads={filteredLeads} isLoading={isRunning} />
                ) : (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                    No leads match the current filter.{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setSearchFilter('');
                        setQuickFilter('all');
                      }}
                      className="text-rose-700 dark:text-rose-400 font-medium underline"
                    >
                      Reset filters
                    </button>
                  </div>
                )}
              </section>
            ) : (
              <section className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 px-6 py-12 text-center space-y-5">
                <div className="space-y-2 max-w-xl mx-auto">
                  <h1 className="font-display text-xl font-semibold text-slate-900 dark:text-slate-100 [text-wrap:balance]">
                    Server-side Yelp extraction without an API key
                  </h1>
                  <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                    Runs HTTP-first scraping with cheerio parsing (JSON-LD, embedded state, and DOM
                    cards), jittered delays, deduplication, and optional Playwright fallback.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setTerm('Plumbers');
                      setLocation('Austin, TX');
                      setMaxPages(2);
                    }}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    Fill: Plumbers · Austin, TX
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTerm('Coffee Shops');
                      setLocation('Seattle, WA');
                      setMaxPages(2);
                    }}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    Fill: Coffee Shops · Seattle, WA
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadFixture}
                    className="px-3.5 py-2 text-xs font-medium text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-900/70 bg-rose-50/50 dark:bg-rose-950/20 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors whitespace-nowrap shrink-0"
                  >
                    Load Sample Fixture
                  </button>
                </div>
              </section>
            )}
          </>
        )}
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0F17]">
        <div className="max-w-[1360px] mx-auto px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span>LeadHarbor · Self-hosted Yelp Scraper Pipeline</span>
          {serverConfig && (
            <span>
              Runtime: {serverConfig.runtime === 'vercel' ? 'Vercel Serverless' : 'Node Server'} ·
              Playwright fallback: {serverConfig.playwrightEnabled ? 'Enabled' : 'Disabled'} ·
              Proxy: {serverConfig.proxyConfigured ? 'Configured' : 'Direct server IP'}
            </span>
          )}
        </div>
      </footer>
    </div>
  );
}
