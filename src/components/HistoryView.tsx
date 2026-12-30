import { Download, Trash2 } from 'lucide-react';
import { formatElapsed, formatTimestamp, statusLabel, statusTextTone } from '../lib/format';
import type { ScrapeJobSummary } from '../scraper/types';

interface HistoryViewProps {
  jobs: ScrapeJobSummary[];
  activeJobId: string | null;
  onSelectJob: (jobId: string) => void;
  onDeleteJob: (jobId: string) => void;
}

export function HistoryView({ jobs, activeJobId, onSelectJob, onDeleteJob }: HistoryViewProps) {
  if (jobs.length === 0) {
    return (
      <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-10 text-center">
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
          No saved runs yet
        </h2>
        <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
          Completed, blocked, and fixture-parsed runs are automatically stored on the server and
          appear here for quick reopening or CSV download.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
            Recent Scrape Runs
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {jobs.length} stored {jobs.length === 1 ? 'job' : 'jobs'} on this server instance
          </p>
        </div>
      </div>

      <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
        <table className="w-full text-left border-collapse min-w-[780px]">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 text-xs font-medium text-slate-500 dark:text-slate-400">
              <th className="py-3 px-4">Query</th>
              <th className="py-3 px-4">Engine</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Pages</th>
              <th className="py-3 px-4 text-right">Leads</th>
              <th className="py-3 px-4 text-right">Phones</th>
              <th className="py-3 px-4 text-right">Duration</th>
              <th className="py-3 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
            {jobs.map((job) => {
              const isCurrent = job.id === activeJobId;
              return (
                <tr
                  key={job.id}
                  className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors ${
                    isCurrent ? 'bg-rose-50/40 dark:bg-rose-950/20' : ''
                  }`}
                >
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => onSelectJob(job.id)}
                      className="text-left font-medium text-slate-900 dark:text-slate-100 hover:text-rose-700 dark:hover:text-rose-400 transition-colors"
                    >
                      {job.term}
                    </button>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {job.location} · {formatTimestamp(job.startedAt)}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs font-mono text-slate-600 dark:text-slate-400 capitalize">
                    {job.engine}
                  </td>
                  <td className="py-3 px-4 text-xs font-medium whitespace-nowrap">
                    <span className={statusTextTone(job.status)}>{statusLabel(job.status)}</span>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {job.pagesScraped}/{job.maxPages}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {job.leadsFound}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {job.phonesFound}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {formatElapsed(job.elapsedMs)}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectJob(job.id)}
                        className="px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                      >
                        Open
                      </button>
                      <a
                        href={`/api/jobs/${encodeURIComponent(job.id)}/export.csv`}
                        className="p-1.5 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                        title="Export CSV"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => onDeleteJob(job.id)}
                        className="p-1.5 text-slate-500 hover:text-rose-700 dark:text-slate-400 dark:hover:text-rose-400 border border-slate-200 dark:border-slate-700 rounded hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
                        title="Delete job"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
