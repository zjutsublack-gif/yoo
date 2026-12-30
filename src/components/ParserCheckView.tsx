import { Play, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { readJsonResponse } from '../lib/format';
import type { DetailEnrichmentResult, ParseResult } from '../scraper/types';
import { ResultsTable } from './ResultsTable';

interface FixtureTestResponse {
  search: ParseResult;
  detail: DetailEnrichmentResult;
  blockedCheck: { blocked: boolean; reason: string | null };
}

interface ParserCheckViewProps {
  onLoadFixtureToPipeline: () => void;
}

export function ParserCheckView({ onLoadFixtureToPipeline }: ParserCheckViewProps) {
  const [fixtureResult, setFixtureResult] = useState<FixtureTestResponse | null>(null);
  const [customHtml, setCustomHtml] = useState('');
  const [customResult, setCustomResult] = useState<ParseResult | null>(null);
  const [loadingFixture, setLoadingFixture] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runFixtureSuite = async () => {
    setError(null);
    setLoadingFixture(true);
    try {
      const res = await fetch('/api/parser/test');
      const data = await readJsonResponse<FixtureTestResponse & { error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Fixture check failed.');
      setFixtureResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run fixture check.');
    } finally {
      setLoadingFixture(false);
    }
  };

  const runCustomPreview = async () => {
    if (!customHtml.trim()) {
      setError('Paste a Yelp search HTML snippet before parsing.');
      return;
    }
    setError(null);
    setLoadingPreview(true);
    try {
      const res = await fetch('/api/parser/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html: customHtml }),
      });
      const data = await readJsonResponse<ParseResult & { error?: string }>(res);
      if (!res.ok) throw new Error(data.error || 'Preview parse failed.');
      setCustomResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to parse pasted HTML.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const activeResult = customResult ?? fixtureResult?.search ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Offline HTML Parser Verification
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400 max-w-2xl">
            Verify JSON-LD, embedded state, DOM card extraction, deduplication, and WAF challenge
            detection directly against bundled HTML fixtures or pasted markup without hitting live
            Yelp.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={runFixtureSuite}
            disabled={loadingFixture}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{loadingFixture ? 'Running...' : 'Run Fixture Suite'}</span>
          </button>
          <button
            type="button"
            onClick={onLoadFixtureToPipeline}
            className="px-3.5 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            Send to Pipeline
          </button>
        </div>
      </div>

      {error && (
        <div className="border border-rose-200 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 rounded-lg px-4 py-3 text-sm text-rose-800 dark:text-rose-200">
          {error}
        </div>
      )}

      {fixtureResult && (
        <div className="grid grid-cols-2 lg:grid-cols-5 border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">JSON-LD signals</div>
            <div className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900 dark:text-slate-100">
              {fixtureResult.search.diagnostics.jsonLdCount}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Embedded state</div>
            <div className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900 dark:text-slate-100">
              {fixtureResult.search.diagnostics.embeddedStateCount}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">DOM cards</div>
            <div className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900 dark:text-slate-100">
              {fixtureResult.search.diagnostics.domCardCount}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Unique after dedupe</div>
            <div className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900 dark:text-slate-100">
              {fixtureResult.search.diagnostics.deduplicatedCount}
            </div>
          </div>
          <div className="p-4 col-span-2 lg:col-span-1">
            <div className="text-xs text-slate-500 dark:text-slate-400">Block detector</div>
            <div className="mt-1 text-sm font-medium text-emerald-700 dark:text-emerald-400">
              {fixtureResult.blockedCheck.blocked ? 'Triggered as expected' : 'Missed'}
            </div>
          </div>
        </div>
      )}

      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor="custom-html-input"
            className="text-sm font-medium text-slate-900 dark:text-slate-100"
          >
            Test Custom HTML Markup
          </label>
          {customResult && (
            <button
              type="button"
              onClick={() => setCustomResult(null)}
              className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
            >
              Clear preview
            </button>
          )}
        </div>
        <textarea
          id="custom-html-input"
          value={customHtml}
          onChange={(e) => setCustomHtml(e.target.value)}
          rows={5}
          placeholder="Paste raw Yelp search HTML (from Save Page As or curl) to preview extraction on the server..."
          className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:border-rose-600 focus:outline-none"
        />
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Runs the same cheerio parser used by live HTTP and Playwright jobs.
          </span>
          <button
            type="button"
            onClick={runCustomPreview}
            disabled={loadingPreview}
            className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            {loadingPreview ? 'Parsing...' : 'Parse HTML'}
          </button>
        </div>
      </div>

      {activeResult?.diagnostics.challengeDetected && (
        <div className="flex items-start gap-3 border border-amber-300 dark:border-amber-800/80 bg-amber-50/70 dark:bg-amber-950/30 rounded-lg p-4 text-sm text-amber-900 dark:text-amber-200">
          <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            <div className="font-medium">Challenge page detected</div>
            <p className="mt-0.5 text-amber-800/90 dark:text-amber-200/80">
              {activeResult.diagnostics.challengeReason}
            </p>
          </div>
        </div>
      )}

      {activeResult && activeResult.leads.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {customResult ? 'Custom HTML extraction' : 'Bundled search fixture extraction'} ·{' '}
            {activeResult.leads.length} unique leads from{' '}
            {activeResult.diagnostics.totalLeadsExtracted} raw signals
          </div>
          <ResultsTable leads={activeResult.leads} isLoading={false} />
        </div>
      )}
    </div>
  );
}
