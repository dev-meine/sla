import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  Loader2,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import AdminBadge from '../AdminBadge';
import AdminEmptyState from '../AdminEmptyState';
import ElectionDialog from './ElectionDialog';
import {
  formatDateTimeUtc,
  getKycStatusBadgeVariant,
  type ElectionConsoleWorkspace,
} from './electionUiHelpers';
import { formatPhoneDisplay } from '../../../lib/phone';
import { getKycSignedUrls, reviewDelegateKyc } from '../../../lib/electionCommitteeApi';
import {
  KYC_STATUS_LABELS,
  ORGANIZATION_CATEGORY_LABELS,
  type CommitteeDelegateRow,
  type KycSignedUrlsResponse,
} from '../../../types/elections';

interface KycReviewQueueTabProps {
  workspace: ElectionConsoleWorkspace;
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

type KycQueueFilter =
  | 'needs_your_approval'
  | 'submitted'
  | 'partially_approved'
  | 'approved'
  | 'rejected'
  | 'all';

const REJECTION_REASON_PRESETS = [
  'Government ID card photo is blurry or unreadable',
  'Live selfie does not clearly match the ID card photo',
  'Name on Government ID does not match accredited delegate',
  'Glare or cropped edges obscure required ID details',
];

const KycReviewQueueTab: React.FC<KycReviewQueueTabProps> = ({
  workspace,
  onRefresh,
  onSuccess,
  onError,
}) => {
  const election = workspace.activeElection;
  const isOfficer = workspace.isElectoralOfficer;
  const canDirectApprove = workspace.canManageElectionCodes;

  const [filter, setFilter] = useState<KycQueueFilter>(
    isOfficer ? 'needs_your_approval' : 'all'
  );

  // Inspection Modal State (Electoral Officer Only)
  const [inspectDelegate, setInspectDelegate] = useState<CommitteeDelegateRow | null>(null);
  const [signedUrls, setSignedUrls] = useState<KycSignedUrlsResponse | null>(null);
  const [secondsRemaining, setSecondsRemaining] = useState<number>(0);
  const [isLoadingUrls, setIsLoadingUrls] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [showRejectForm, setShowRejectForm] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);
  const [quickApprovingId, setQuickApprovingId] = useState<string | null>(null);

  const counts = useMemo(() => {
    const needs = workspace.delegates.filter((d) => d.needs_current_officer_review).length;
    const submitted = workspace.delegates.filter((d) => d.kyc_status === 'submitted').length;
    const partial = workspace.delegates.filter(
      (d) => d.kyc_status === 'partially_approved'
    ).length;
    const approved = workspace.delegates.filter((d) => d.kyc_status === 'approved').length;
    const rejected = workspace.delegates.filter((d) => d.kyc_status === 'rejected').length;
    const notStarted = workspace.delegates.filter((d) => d.kyc_status === 'not_started').length;
    return {
      needs,
      submitted,
      partial,
      approved,
      rejected,
      notStarted,
      all: workspace.delegates.length,
    };
  }, [workspace.delegates]);

  const effectiveFilter: KycQueueFilter =
    !isOfficer && filter === 'needs_your_approval' ? 'all' : filter;

  const filteredDelegates = useMemo(() => {
    return workspace.delegates.filter((d) => {
      switch (effectiveFilter) {
        case 'needs_your_approval':
          return d.needs_current_officer_review;
        case 'submitted':
          return d.kyc_status === 'submitted';
        case 'partially_approved':
          return d.kyc_status === 'partially_approved';
        case 'approved':
          return d.kyc_status === 'approved';
        case 'rejected':
          return d.kyc_status === 'rejected';
        case 'all':
        default:
          return true;
      }
    });
  }, [workspace.delegates, effectiveFilter]);

  const fetchSignedDocuments = useCallback(
    async (electionId: string, delegateId: string) => {
      setIsLoadingUrls(true);
      setInspectError(null);
      try {
        const res = await getKycSignedUrls({ electionId, delegateId });
        setSignedUrls(res);
        setSecondsRemaining(Math.max(1, res.expiresInSeconds || 60));
      } catch (err) {
        setSignedUrls(null);
        setSecondsRemaining(0);
        setInspectError(
          err instanceof Error
            ? err.message
            : 'Unable to fetch signed KYC verification documents.'
        );
      } finally {
        setIsLoadingUrls(false);
      }
    },
    []
  );

  // Countdown timer for 60s signed URLs
  useEffect(() => {
    if (!inspectDelegate || secondsRemaining <= 0) return;
    const timer = window.setInterval(() => {
      setSecondsRemaining((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [inspectDelegate, secondsRemaining]);

  if (!election) return null;

  const openInspectModal = (delegate: CommitteeDelegateRow) => {
    setInspectDelegate(delegate);
    setSignedUrls(null);
    setSecondsRemaining(0);
    setInspectError(null);
    setShowRejectForm(false);
    setRejectionReason('');
    void fetchSignedDocuments(election.id, delegate.id);
  };

  const closeInspectModal = () => {
    setInspectDelegate(null);
    setSignedUrls(null);
    setSecondsRemaining(0);
    setInspectError(null);
    setShowRejectForm(false);
    setRejectionReason('');
  };

  const handleApproveKyc = async () => {
    if (!inspectDelegate) return;
    setInspectError(null);
    setIsSubmittingReview(true);
    try {
      const res = await reviewDelegateKyc({
        electionId: election.id,
        delegateId: inspectDelegate.id,
        decision: 'approve',
      });
      const orgName = inspectDelegate.organization_name;
      closeInspectModal();
      onSuccess(
        res.kycStatus === 'approved'
          ? `Approved! ${orgName} is now accredited to vote.`
          : `1/2 approval recorded for ${orgName}. Awaiting 2nd approval.`
      );
      await onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to record KYC approval.';
      setInspectError(msg);
      onError(msg);
    } finally {
      setIsSubmittingReview(false);
    }
  };

  const handleRejectKyc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectDelegate) return;
    setInspectError(null);

    const trimmed = rejectionReason.trim();
    if (trimmed.length < 5) {
      setInspectError('Please provide a clear rejection reason (at least 5 characters).');
      return;
    }

    setIsSubmittingReview(true);
    try {
      await reviewDelegateKyc({
        electionId: election.id,
        delegateId: inspectDelegate.id,
        decision: 'reject',
        rejectionReason: trimmed,
      });
      const orgName = inspectDelegate.organization_name;
      closeInspectModal();
      onSuccess(
        `Rejected KYC for ${orgName}. Delegate can sign in to re-upload.`
      );
      await onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to record KYC rejection.';
      setInspectError(msg);
      onError(msg);
    } finally {
      setIsSubmittingReview(false);
    }
  };

  const handleQuickCompleteApproval = async (delegate: CommitteeDelegateRow) => {
    setQuickApprovingId(delegate.id);
    try {
      await reviewDelegateKyc({
        electionId: election.id,
        delegateId: delegate.id,
        decision: 'approve',
      });
      onSuccess(`Approved! ${delegate.organization_name} is now accredited to vote.`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to complete delegate approval.');
    } finally {
      setQuickApprovingId(null);
    }
  };

  const canActOnInspectDelegate = Boolean(
    isOfficer &&
      inspectDelegate &&
      election.status === 'registration_open' &&
      (inspectDelegate.kyc_status === 'submitted' ||
        inspectDelegate.kyc_status === 'partially_approved')
  );

  const filterTabs: Array<{ id: KycQueueFilter; label: string; count: number }> = [
    ...(isOfficer
      ? [{ id: 'needs_your_approval' as const, label: 'Needs Your Approval', count: counts.needs }]
      : []),
    { id: 'submitted', label: 'Submitted (0/2)', count: counts.submitted },
    { id: 'partially_approved', label: 'Partially Approved (1/2)', count: counts.partial },
    { id: 'approved', label: 'Approved (2/2)', count: counts.approved },
    { id: 'rejected', label: 'Rejected', count: counts.rejected },
    { id: 'all', label: 'All', count: counts.all },
  ];

  return (
    <div className="space-y-5">
      {/* Officer Phase Notice */}
      {isOfficer && election.status !== 'registration_open' && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center gap-2.5 text-xs text-amber-900">
          <AlertCircle size={15} className="text-amber-600 flex-shrink-0" />
          <span>
            {election.status === 'draft'
              ? 'Open Registration before reviewing KYC.'
              : election.kyc_purged_at
                ? `KYC documents purged on ${formatDateTimeUtc(election.kyc_purged_at)}.`
                : 'KYC review closed (voter roll frozen).'}
          </span>
        </div>
      )}

      {/* KYC Status Progress Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Not Started
          </p>
          <p className="text-xl font-bold text-slate-600 font-heading mt-0.5">
            {counts.notStarted}
          </p>
        </div>
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-amber-600">
            Submitted (0/2)
          </p>
          <p className="text-xl font-bold text-amber-700 font-heading mt-0.5">
            {counts.submitted}
          </p>
        </div>
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-primary-600">
            Partial (1/2)
          </p>
          <p className="text-xl font-bold text-primary-700 font-heading mt-0.5">
            {counts.partial}
          </p>
        </div>
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-accent-600">
            Accredited (2/2)
          </p>
          <p className="text-xl font-bold text-accent-700 font-heading mt-0.5">
            {counts.approved}
          </p>
        </div>
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-rose-600">
            Rejected
          </p>
          <p className="text-xl font-bold text-rose-700 font-heading mt-0.5">
            {counts.rejected}
          </p>
        </div>
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            {isOfficer ? 'Needs Your Sign-Off' : 'Total Roster'}
          </p>
          <p className="text-xl font-bold text-slate-900 font-heading mt-0.5">
            {isOfficer ? counts.needs : counts.all}
          </p>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="admin-card p-3.5 flex flex-wrap items-center gap-1.5">
        {filterTabs.map((tab) => {
          const active = effectiveFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all border ${
                active
                  ? 'bg-primary-600 text-white border-primary-600 shadow-xs'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                  active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Verification Queue List */}
      {filteredDelegates.length === 0 ? (
        <AdminEmptyState
          icon={UserCheck}
          title={
            filter === 'needs_your_approval'
              ? 'All caught up'
              : 'No delegates here'
          }
          description=""
        />
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200/80 text-left">
              <thead className="bg-slate-50/80">
                <tr>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Delegate &amp; Organization
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    KYC Status
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    2-of-3 Committee Approvals
                  </th>
                  <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Submission
                  </th>
                  {isOfficer && (
                    <th className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Verification
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredDelegates.map((delegate) => {
                  const canInspectDocs = Boolean(
                    isOfficer && delegate.has_kyc_documents && !election.kyc_purged_at
                  );

                  return (
                    <tr key={delegate.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-4 py-3.5">
                        <p className="text-xs font-semibold text-slate-900">
                          {delegate.organization_name}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {delegate.full_name}
                          {delegate.phone_e164 && (
                            <> · {formatPhoneDisplay(delegate.phone_e164)}</>
                          )}
                        </p>
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          <AdminBadge
                            variant={getKycStatusBadgeVariant(delegate.kyc_status)}
                            size="sm"
                          >
                            {KYC_STATUS_LABELS[delegate.kyc_status]}
                          </AdminBadge>
                          {delegate.kyc_status === 'rejected' && delegate.rejection_reason && (
                            <span
                              title={delegate.rejection_reason}
                              className="text-[11px] text-rose-700 max-w-xs truncate"
                            >
                              Reason: {delegate.rejection_reason}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        {delegate.approvals.length === 0 ? (
                          <span className="text-xs text-slate-400">0 of 2 approvals</span>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {delegate.approvals.map((app) => (
                              <span
                                key={app.id}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-800 border border-emerald-200"
                              >
                                <CheckCircle2 size={11} className="text-emerald-600" />
                                <span>{app.officer_name || app.officer_email || 'Officer'}</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap text-xs text-slate-500">
                        {delegate.kyc_submission_version > 0 ? (
                          <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                            v{delegate.kyc_submission_version}
                          </span>
                        ) : (
                          <span>—</span>
                        )}
                      </td>

                      {isOfficer && (
                        <td className="px-4 py-3.5 whitespace-nowrap text-right">
                          {canInspectDocs ? (
                            <div className="inline-flex items-center justify-end gap-2">
                              {canDirectApprove &&
                                election.status === 'registration_open' &&
                                delegate.kyc_status === 'partially_approved' &&
                                delegate.approved_by_current_officer && (
                                  <button
                                    type="button"
                                    disabled={quickApprovingId === delegate.id}
                                    onClick={() => void handleQuickCompleteApproval(delegate)}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-accent-600 text-white hover:bg-accent-700 transition-colors shadow-2xs disabled:opacity-50"
                                  >
                                    {quickApprovingId === delegate.id ? (
                                      <Loader2 size={13} className="animate-spin" />
                                    ) : (
                                      <CheckCircle2 size={13} />
                                    )}
                                    <span>Complete Approval</span>
                                  </button>
                                )}
                              <button
                                type="button"
                                onClick={() => openInspectModal(delegate)}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors shadow-2xs ${
                                  delegate.needs_current_officer_review
                                    ? 'bg-primary-600 text-white hover:bg-primary-700'
                                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                                }`}
                              >
                                <Eye size={13} />
                                <span>
                                  {delegate.needs_current_officer_review
                                    ? 'Inspect ID & Selfie'
                                    : 'View Documents'}
                                </span>
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              {election.kyc_purged_at ? 'Purged' : 'No upload yet'}
                            </span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Electoral Officer ID & Selfie Inspection Dialog */}
      <ElectionDialog
        isOpen={Boolean(inspectDelegate)}
        onClose={closeInspectModal}
        labelledBy="kyc-inspect-title"
        maxWidthClass="max-w-4xl"
      >
        {inspectDelegate && (
          <>
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id="kyc-inspect-title" className="text-base font-bold text-slate-900 font-heading">
                    KYC Verification — {inspectDelegate.full_name}
                  </h2>
                  <AdminBadge
                    variant={getKycStatusBadgeVariant(inspectDelegate.kyc_status)}
                    size="sm"
                  >
                    {KYC_STATUS_LABELS[inspectDelegate.kyc_status]}
                  </AdminBadge>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {inspectDelegate.organization_name} ·{' '}
                  {ORGANIZATION_CATEGORY_LABELS[inspectDelegate.organization_category]} · Submission v
                  {inspectDelegate.kyc_submission_version}
                </p>
              </div>

              <div className="flex items-center gap-2">
                {signedUrls && (
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                      secondsRemaining === 0
                        ? 'bg-rose-50 text-rose-700 border-rose-200'
                        : secondsRemaining <= 15
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-slate-100 text-slate-700 border-slate-200'
                    }`}
                  >
                    <Clock size={12} />
                    {secondsRemaining > 0
                      ? `Signed URLs expire in ${secondsRemaining}s`
                      : 'Signed URLs expired'}
                  </span>
                )}
                <button
                  type="button"
                  disabled={isLoadingUrls}
                  onClick={() => void fetchSignedDocuments(election.id, inspectDelegate.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                  title="Generate fresh 60-second signed URLs"
                >
                  <RefreshCw size={12} className={isLoadingUrls ? 'animate-spin' : ''} />
                  <span>Reload</span>
                </button>
                <button
                  type="button"
                  onClick={closeInspectModal}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
                  aria-label="Close modal"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-5 overflow-y-auto">
              {/* Audit Log Notice & Delegate Summary */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Accredited Representative
                  </span>
                  <span className="font-semibold text-slate-900">{inspectDelegate.full_name}</span>
                  {inspectDelegate.phone_e164 && (
                    <span className="block font-mono text-[11px] text-slate-500">
                      {formatPhoneDisplay(inspectDelegate.phone_e164)}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Member Organization
                  </span>
                  <span className="font-semibold text-slate-900">
                    {inspectDelegate.organization_name}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                    Existing Committee Sign-Offs
                  </span>
                  {inspectDelegate.approvals.length === 0 ? (
                    <span className="text-slate-500">None yet (0 / 2)</span>
                  ) : (
                    <div className="space-y-0.5 mt-0.5">
                      {inspectDelegate.approvals.map((app) => (
                        <span
                          key={app.id}
                          className="flex items-center gap-1 text-emerald-700 font-medium"
                        >
                          <CheckCircle2 size={12} />
                          {app.officer_name || app.officer_email}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {inspectError && (
                <div role="alert" className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
                  <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-rose-800">{inspectError}</p>
                </div>
              )}

              {/* Side-by-Side Government ID & Live Selfie */}
              {isLoadingUrls ? (
                <div className="py-16 flex flex-col items-center justify-center text-center rounded-xl border border-slate-200 bg-slate-50">
                  <Loader2 size={24} className="animate-spin text-primary-600 mb-2" />
                  <p className="text-xs font-medium text-slate-600">Loading documents...</p>
                </div>
              ) : signedUrls && secondsRemaining > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-xl border border-slate-200 overflow-hidden bg-slate-950/5">
                    <div className="px-3.5 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-800">
                        Government-Issued ID Card
                      </span>
                      <a
                        href={signedUrls.idDocumentUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary-600 hover:text-primary-700"
                      >
                        <span>Full Size</span>
                        <ExternalLink size={11} />
                      </a>
                    </div>
                    <div className="aspect-[4/3] bg-slate-900 flex items-center justify-center p-2">
                      <img
                        src={signedUrls.idDocumentUrl}
                        alt={`Government ID for ${inspectDelegate.full_name}`}
                        className="max-h-full max-w-full object-contain rounded"
                      />
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 overflow-hidden bg-slate-950/5">
                    <div className="px-3.5 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-800">Live Selfie Photo</span>
                      <a
                        href={signedUrls.selfieUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary-600 hover:text-primary-700"
                      >
                        <span>Full Size</span>
                        <ExternalLink size={11} />
                      </a>
                    </div>
                    <div className="aspect-[4/3] bg-slate-900 flex items-center justify-center p-2">
                      <img
                        src={signedUrls.selfieUrl}
                        alt={`Live selfie for ${inspectDelegate.full_name}`}
                        className="max-h-full max-w-full object-contain rounded"
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-12 px-4 text-center rounded-xl border border-dashed border-amber-300 bg-amber-50/50 space-y-3">
                  <ShieldAlert size={24} className="text-amber-600 mx-auto" />
                  <p className="text-xs font-semibold text-amber-900">
                    Signed photo links have expired for security.
                  </p>
                  <button
                    type="button"
                    onClick={() => void fetchSignedDocuments(election.id, inspectDelegate.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700"
                  >
                    <RefreshCw size={13} />
                    <span>Reload 60s Signed Photos</span>
                  </button>
                </div>
              )}

              {/* Reject With Reason Panel */}
              {showRejectForm && canActOnInspectDelegate && (
                <form
                  onSubmit={handleRejectKyc}
                  className="p-4 rounded-xl bg-rose-50/60 border border-rose-200 space-y-3"
                >
                  <div>
                    <label
                      htmlFor="kyc-rejection-reason"
                      className="block text-xs font-bold text-rose-900 uppercase tracking-wider mb-1.5"
                    >
                      Rejection Reason Shown to Delegate *
                    </label>
                    <textarea
                      id="kyc-rejection-reason"
                      rows={2}
                      required
                      minLength={5}
                      maxLength={400}
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                      placeholder="Explain clearly what needs to be re-uploaded..."
                      className="admin-input text-xs bg-white"
                    />
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {REJECTION_REASON_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setRejectionReason(preset)}
                          className="px-2 py-1 rounded-md text-[11px] font-medium bg-white border border-rose-200 text-rose-800 hover:bg-rose-100/70"
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowRejectForm(false)}
                      className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isSubmittingReview}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold bg-rose-600 text-white rounded-lg hover:bg-rose-700 disabled:opacity-50"
                    >
                      {isSubmittingReview ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <XCircle size={13} />
                      )}
                      <span>Confirm KYC Rejection</span>
                    </button>
                  </div>
                </form>
              )}

              {/* Decision Action Bar */}
              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <div className="flex flex-wrap items-center justify-end gap-2.5">
                  {canActOnInspectDelegate ? (
                    <>
                      {!showRejectForm && (
                        <button
                          type="button"
                          disabled={isSubmittingReview}
                          onClick={() => setShowRejectForm(true)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 transition-colors disabled:opacity-50"
                        >
                          <XCircle size={14} />
                          <span>Reject with Reason</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={
                          isSubmittingReview ||
                          (!canDirectApprove && inspectDelegate.approved_by_current_officer)
                        }
                        onClick={() => void handleApproveKyc()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-accent-600 text-white rounded-lg hover:bg-accent-700 transition-colors shadow-xs disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        {isSubmittingReview ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <CheckCircle2 size={14} />
                        )}
                        <span>
                          {canDirectApprove
                            ? 'Approve Delegate'
                            : inspectDelegate.approved_by_current_officer
                              ? 'Already Approved by You'
                              : inspectDelegate.approvals_count >= 1
                                ? 'Approve KYC (Final 2/2)'
                                : 'Approve KYC (1/2)'}
                        </span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={closeInspectModal}
                      className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800"
                    >
                      Close Viewer
                    </button>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </ElectionDialog>
    </div>
  );
};

export default KycReviewQueueTab;
