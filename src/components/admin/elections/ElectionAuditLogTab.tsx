import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  History,
  Loader2,
  RefreshCw,
  Search,
  Shield,
  X,
} from 'lucide-react';
import AdminBadge from '../AdminBadge';
import AdminEmptyState from '../AdminEmptyState';
import {
  formatAuditActionMeta,
  formatDateTimeLocal,
  formatDateTimeUtc,
} from './electionUiHelpers';
import { getElectionAuditLogs } from '../../../lib/electionCommitteeApi';
import type { ElectionAuditLogEntry } from '../../../types/elections';

interface ElectionAuditLogTabProps {
  electionId: string;
}

const PAGE_SIZE = 30;

const ACTION_FILTER_OPTIONS = [
  { value: '', label: 'All Audit Events' },
  { value: 'registration_opened_by_admin', label: 'Registration Opened Directly' },
  { value: 'roll_frozen_by_admin', label: 'Voter Roll Frozen Directly' },
  { value: 'voting_opened_by_admin', label: 'Voting Opened Directly' },
  { value: 'voting_reopened_by_admin', label: 'Voting Reopened Directly' },
  { value: 'voting_window_extended_by_admin', label: 'Voting Deadline Extended Directly' },
  { value: 'voting_closed_by_admin', label: 'Voting Closed Directly' },
  { value: 'results_published_by_admin', label: 'Results Published Directly' },
  { value: 'committee_action_proposed', label: 'Committee Action Proposed' },
  { value: 'committee_action_confirmed', label: 'Committee Action Confirmed (2/3)' },
  { value: 'committee_action_cancelled', label: 'Committee Action Cancelled' },
  { value: 'kyc_viewed', label: 'KYC Documents Viewed' },
  { value: 'kyc_approved', label: 'KYC Approved' },
  { value: 'kyc_rejected', label: 'KYC Rejected' },
  { value: 'access_codes_batch_generated', label: 'Access Codes Batch Generated' },
  { value: 'delegate_access_code_regenerated', label: 'Delegate Access Code Regenerated' },
  { value: 'delegate_pin_reset_code_issued', label: 'Delegate PIN Reset Code Issued' },
  { value: 'delegate_created', label: 'Delegate Created' },
  { value: 'late_delegate_added_and_accredited', label: 'Late Voter Added & Accredited' },
  { value: 'delegate_updated', label: 'Delegate Updated' },
  { value: 'delegates_bulk_imported', label: 'Delegates Bulk Imported' },
  { value: 'delegate_deleted', label: 'Delegate Deleted' },
  { value: 'race_created', label: 'Position Created' },
  { value: 'race_updated', label: 'Position Updated' },
  { value: 'race_deleted', label: 'Position Deleted' },
  { value: 'races_reordered', label: 'Positions Reordered' },
  { value: 'candidate_created', label: 'Candidate Created' },
  { value: 'candidate_updated', label: 'Candidate Updated' },
  { value: 'candidate_deleted', label: 'Candidate Deleted' },
  { value: 'election_created', label: 'Election Created' },
  { value: 'election_updated', label: 'Election Updated' },
  { value: 'delegate_access_code_verified', label: 'Delegate Access Code Verified' },
  { value: 'delegate_kyc_submitted', label: 'Delegate KYC Submitted' },
  { value: 'delegate_pin_created', label: 'Delegate Voting PIN Created' },
  { value: 'delegate_activation_completed', label: 'Delegate Activation (Legacy)' },
  { value: 'delegate_pin_login', label: 'Delegate PIN Login' },
  { value: 'delegate_pin_reset_completed', label: 'Delegate PIN Reset Completed' },
  { value: 'delegate_kyc_resubmitted', label: 'Delegate KYC Resubmitted' },
  {
    value: 'emergency_electoral_officer_password_reset',
    label: 'Emergency Officer Password Reset',
  },
];

function formatRoleBadge(role: string): {
  label: string;
  variant: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
} {
  switch (role) {
    case 'super_admin':
      return { label: 'Super Admin', variant: 'info' };
    case 'electoral_officer':
      return { label: 'Electoral Officer', variant: 'success' };
    case 'delegate':
      return { label: 'Delegate', variant: 'warning' };
    default:
      return { label: role || 'System', variant: 'neutral' };
  }
}

function summarizeDetails(details: Record<string, unknown> | null | undefined): string {
  if (!details || typeof details !== 'object') return '—';
  const entries = Object.entries(details).filter(
    ([, val]) => val !== null && val !== undefined && val !== ''
  );
  if (entries.length === 0) return '—';

  return entries
    .slice(0, 4)
    .map(([key, val]) => {
      const label = key.replace(/_/g, ' ');
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        return `${label}: ${String(val)}`;
      }
      if (Array.isArray(val)) {
        return `${label}: ${val.length} item(s)`;
      }
      return `${label}: {…}`;
    })
    .join(' · ');
}

const ElectionAuditLogTab: React.FC<ElectionAuditLogTabProps> = ({ electionId }) => {
  const [logs, setLogs] = useState<ElectionAuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [queryState, setQueryState] = useState<{
    electionId: string;
    actionFilter: string;
    offset: number;
  }>({
    electionId,
    actionFilter: '',
    offset: 0,
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Derive effective query synchronously so electionId switches never fire a stale offset request
  const activeActionFilter =
    queryState.electionId === electionId ? queryState.actionFilter : '';
  const activeOffset = queryState.electionId === electionId ? queryState.offset : 0;

  const loadLogs = useCallback(
    async (silent = false) => {
      try {
        if (silent) {
          setIsRefreshing(true);
        } else {
          setIsLoading(true);
        }
        setError(null);
        const res = await getElectionAuditLogs({
          electionId,
          limit: PAGE_SIZE,
          offset: activeOffset,
          actionFilter: activeActionFilter || undefined,
        });
        setLogs(res.logs);
        setTotal(res.total);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load election audit logs.');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [electionId, activeOffset, activeActionFilter]
  );

  useEffect(() => {
    void loadLogs(false);
  }, [loadLogs]);

  const dynamicFilterOptions = useMemo(() => {
    const knownValues = new Set(ACTION_FILTER_OPTIONS.map((o) => o.value));
    const extras: Array<{ value: string; label: string }> = [];
    logs.forEach((entry) => {
      if (entry.action && !knownValues.has(entry.action)) {
        knownValues.add(entry.action);
        extras.push({
          value: entry.action,
          label: formatAuditActionMeta(entry.action).label,
        });
      }
    });
    return [...ACTION_FILTER_OPTIONS, ...extras];
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((entry) => {
      const detailsText = JSON.stringify(entry.details ?? {}).toLowerCase();
      return (
        (entry.actor_email ?? '').toLowerCase().includes(q) ||
        entry.actor_role.toLowerCase().includes(q) ||
        entry.action.toLowerCase().includes(q) ||
        detailsText.includes(q)
      );
    });
  }, [logs, searchQuery]);

  const pageStart = total === 0 ? 0 : activeOffset + 1;
  const pageEnd = Math.min(total, activeOffset + logs.length);
  const hasPrev = activeOffset > 0;
  const hasNext = activeOffset + PAGE_SIZE < total;

  return (
    <div className="space-y-5">
      {/* Filter Toolbar */}
      <div className="admin-card p-4 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search actor email, action, or details..."
              className="admin-input pl-8 pr-7 text-xs py-2"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                aria-label="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <select
            value={activeActionFilter}
            onChange={(e) =>
              setQueryState({
                electionId,
                actionFilter: e.target.value,
                offset: 0,
              })
            }
            aria-label="Filter by audit action"
            className="admin-select text-xs py-2 w-auto min-w-[230px]"
          >
            {dynamicFilterOptions.map((opt) => (
              <option key={opt.value || 'all'} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between md:justify-end gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
            <Shield size={13} className="text-primary-600" />
            {total} events
          </span>
          <button
            type="button"
            disabled={isLoading || isRefreshing}
            onClick={() => void loadLogs(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5">
          <AlertCircle size={16} className="text-rose-600 flex-shrink-0 mt-0.5" />
          <p className="text-xs font-medium text-rose-800">{error}</p>
        </div>
      )}

      {isLoading ? (
        <div className="admin-card p-12 flex flex-col items-center justify-center text-center">
          <Loader2 size={24} className="animate-spin text-primary-600 mb-2" />
          <p className="text-xs font-medium text-slate-600">Loading audit log...</p>
        </div>
      ) : filteredLogs.length === 0 ? (
        <AdminEmptyState
          icon={History}
          title="No audit events"
          description=""
        />
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200/80 text-left">
              <thead className="bg-slate-50/80">
                <tr>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Timestamp (UTC)
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Actor &amp; Role
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Action
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Details
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredLogs.map((entry) => {
                  const actionMeta = formatAuditActionMeta(entry.action);
                  const roleMeta = formatRoleBadge(entry.actor_role);
                  const summary = summarizeDetails(entry.details);
                  const hasDetailsObject =
                    entry.details && Object.keys(entry.details).length > 0;

                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/70 transition-colors align-top">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          title={`Local: ${formatDateTimeLocal(entry.created_at)}`}
                          className="text-xs font-mono text-slate-700"
                        >
                          {formatDateTimeUtc(entry.created_at)}
                        </span>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          <span className="text-xs font-semibold text-slate-900">
                            {entry.actor_email || 'System / Delegate'}
                          </span>
                          <AdminBadge variant={roleMeta.variant} size="sm">
                            {roleMeta.label}
                          </AdminBadge>
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <AdminBadge variant={actionMeta.variant} size="sm">
                          {actionMeta.label}
                        </AdminBadge>
                      </td>

                      <td className="px-4 py-3 text-xs text-slate-600 max-w-md">
                        <p className="leading-relaxed break-words">{summary}</p>
                        {hasDetailsObject && (
                          <details className="mt-1">
                            <summary className="text-[11px] font-semibold text-primary-600 cursor-pointer hover:text-primary-700 select-none">
                              Inspect JSON payload
                            </summary>
                            <pre className="mt-1.5 p-2.5 rounded-lg bg-slate-900 text-slate-100 text-[10px] font-mono overflow-x-auto max-w-md">
                              {JSON.stringify(entry.details, null, 2)}
                            </pre>
                          </details>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination Bar */}
          {total > PAGE_SIZE && (
            <div className="px-4 py-3 bg-slate-50/70 border-t border-slate-200/80 flex items-center justify-between text-xs text-slate-600">
              <span>
                Showing <strong>{pageStart}</strong>–<strong>{pageEnd}</strong> of{' '}
                <strong>{total}</strong> events
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!hasPrev || isRefreshing}
                  onClick={() =>
                    setQueryState({
                      electionId,
                      actionFilter: activeActionFilter,
                      offset: Math.max(0, activeOffset - PAGE_SIZE),
                    })
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40"
                >
                  <ChevronLeft size={14} />
                  <span>Previous</span>
                </button>
                <button
                  type="button"
                  disabled={!hasNext || isRefreshing}
                  onClick={() =>
                    setQueryState({
                      electionId,
                      actionFilter: activeActionFilter,
                      offset: activeOffset + PAGE_SIZE,
                    })
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40"
                >
                  <span>Next</span>
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ElectionAuditLogTab;
