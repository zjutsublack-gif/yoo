import { ArrowUpRight, Check, Copy, Star } from 'lucide-react';
import { useState } from 'react';
import { formatDomain, safeExternalUrl } from '../lib/format';
import type { YelpLead } from '../scraper/types';

interface ResultsTableProps {
  leads: YelpLead[];
  isLoading: boolean;
}

export function ResultsTable({ leads, isLoading }: ResultsTableProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopyPhone = async (phone: string, key: string) => {
    try {
      await navigator.clipboard.writeText(phone);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      // Clipboard API unavailable
    }
  };

  if (isLoading && leads.length === 0) {
    return (
      <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
              <th className="py-3 px-4">Business</th>
              <th className="py-3 px-4 text-right">Rating</th>
              <th className="py-3 px-4">Price</th>
              <th className="py-3 px-4">Phone</th>
              <th className="py-3 px-4">Website</th>
              <th className="py-3 px-4">Address</th>
              <th className="py-3 px-4">Status</th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 5 }).map((_, i) => (
              <tr
                key={i}
                className="border-b last:border-b-0 border-slate-100 dark:border-slate-800/70"
              >
                <td className="py-3.5 px-4">
                  <div className="h-4 w-44 rounded bg-slate-200/80 dark:bg-slate-800 animate-pulse" />
                  <div className="mt-1.5 h-3 w-28 rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                </td>
                <td className="py-3.5 px-4">
                  <div className="ml-auto h-4 w-16 rounded bg-slate-200/80 dark:bg-slate-800 animate-pulse" />
                </td>
                <td className="py-3.5 px-4">
                  <div className="h-4 w-8 rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                </td>
                <td className="py-3.5 px-4">
                  <div className="h-4 w-28 rounded bg-slate-200/80 dark:bg-slate-800 animate-pulse" />
                </td>
                <td className="py-3.5 px-4">
                  <div className="h-4 w-32 rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                </td>
                <td className="py-3.5 px-4">
                  <div className="h-4 w-40 rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                </td>
                <td className="py-3.5 px-4">
                  <div className="h-4 w-12 rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
      <table className="w-full text-left border-collapse min-w-[920px]">
        <thead>
          <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 text-xs font-medium text-slate-500 dark:text-slate-400">
            <th className="py-3 px-4 w-[25%]">Business</th>
            <th className="py-3 px-4 text-right w-[11%]">Rating</th>
            <th className="py-3 px-4 w-[6%]">Price</th>
            <th className="py-3 px-4 w-[16%]">Phone</th>
            <th className="py-3 px-4 w-[16%]">Website</th>
            <th className="py-3 px-4 w-[18%]">Address</th>
            <th className="py-3 px-4 w-[8%]">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
          {leads.map((lead, idx) => {
            const safeYelp = safeExternalUrl(lead.yelpUrl);
            const safeSite = safeExternalUrl(lead.website);
            const rowKey = `${lead.yelpUrl || lead.name}-${idx}`;
            const phoneCopied = copiedKey === rowKey;

            return (
              <tr
                key={rowKey}
                className="group hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
              >
                <td className="py-3 px-4 align-top">
                  <div className="flex items-start justify-between gap-2">
                    {safeYelp ? (
                      <a
                        href={safeYelp}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-slate-900 dark:text-slate-100 hover:text-rose-700 dark:hover:text-rose-400 transition-colors inline-flex items-center gap-1"
                      >
                        <span>{lead.name}</span>
                        <ArrowUpRight className="w-3.5 h-3.5 opacity-40 group-hover:opacity-100 shrink-0" />
                      </a>
                    ) : (
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {lead.name}
                      </span>
                    )}
                  </div>
                  {lead.categories.length > 0 && (
                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate max-w-[280px]">
                      {lead.categories.join(' · ')}
                    </div>
                  )}
                </td>

                <td className="py-3 px-4 align-top text-right font-mono tabular-nums whitespace-nowrap">
                  {lead.rating !== null ? (
                    <span className="inline-flex items-center gap-1 text-slate-900 dark:text-slate-100">
                      <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
                      <span>{lead.rating.toFixed(1)}</span>
                    </span>
                  ) : (
                    <span className="text-slate-400 dark:text-slate-600">—</span>
                  )}
                  {lead.reviewCount !== null && (
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {lead.reviewCount.toLocaleString()} reviews
                    </div>
                  )}
                </td>

                <td className="py-3 px-4 align-top font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                  {lead.priceTier || <span className="text-slate-400 dark:text-slate-600">—</span>}
                </td>

                <td className="py-3 px-4 align-top font-mono tabular-nums text-[13px] whitespace-nowrap">
                  {lead.phone ? (
                    <div className="inline-flex items-center gap-1.5">
                      <a
                        href={`tel:${lead.phone.replace(/[^\d+]/g, '')}`}
                        className="text-slate-800 dark:text-slate-200 hover:text-rose-700 dark:hover:text-rose-400 transition-colors"
                      >
                        {lead.phone}
                      </a>
                      <button
                        type="button"
                        onClick={() => handleCopyPhone(lead.phone!, rowKey)}
                        title="Copy phone number"
                        className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity rounded"
                      >
                        {phoneCopied ? (
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  ) : (
                    <span className="text-slate-400 dark:text-slate-600">—</span>
                  )}
                </td>

                <td className="py-3 px-4 align-top whitespace-nowrap">
                  {safeSite ? (
                    <a
                      href={safeSite}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-slate-700 dark:text-slate-300 hover:text-rose-700 dark:hover:text-rose-400 inline-flex items-center gap-1 max-w-[180px] truncate transition-colors"
                      title={safeSite}
                    >
                      <span className="truncate">{formatDomain(safeSite)}</span>
                      <ArrowUpRight className="w-3 h-3 shrink-0 opacity-60" />
                    </a>
                  ) : (
                    <span className="text-slate-400 dark:text-slate-600">—</span>
                  )}
                </td>

                <td
                  className="py-3 px-4 align-top text-slate-600 dark:text-slate-400 text-[13px] max-w-[240px] truncate"
                  title={lead.address ?? undefined}
                >
                  {lead.address || <span className="text-slate-400 dark:text-slate-600">—</span>}
                </td>

                <td className="py-3 px-4 align-top text-xs whitespace-nowrap">
                  <span
                    className={
                      lead.status === 'Open'
                        ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                        : lead.status === 'Closed' || lead.status === 'Permanently Closed'
                        ? 'text-rose-700 dark:text-rose-400 font-medium'
                        : 'text-slate-500 dark:text-slate-400'
                    }
                  >
                    {lead.status}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
