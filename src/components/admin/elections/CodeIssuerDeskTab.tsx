import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  MessageCircle,
  PhoneOff,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import AdminBadge from '../AdminBadge';
import ElectionDialog from './ElectionDialog';
import {
  buildWhatsAppDirectUrl,
  buildWhatsAppInviteMessage,
  exportIssuedCodesCsv,
  formatDateTimeUtc,
  getKycStatusBadgeVariant,
  printIssuedCodeSlips,
  type ElectionConsoleWorkspace,
} from './electionUiHelpers';
import { formatPhoneDisplay, normalizePhoneE164 } from '../../../lib/phone';
import {
  addAccreditedElectionDelegate,
  generateElectionAccessCodes,
  regenerateElectionAccessCode,
} from '../../../lib/electionAdminApi';
import {
  KYC_STATUS_LABELS,
  ORGANIZATION_CATEGORY_LABELS,
  type CommitteeDelegateRow,
  type IssuedAccessCodeItem,
  type OrganizationCategory,
} from '../../../types/elections';

interface CodeIssuerDeskTabProps {
  workspace: ElectionConsoleWorkspace;
  canManageElectionCodes: boolean;
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

interface DistributionSheetState {
  items: IssuedAccessCodeItem[];
  skipped: Array<{
    delegateId: string;
    fullName: string;
    organizationName: string;
    reason: string;
  }>;
  revokedSessions?: number;
  title: string;
}

const RESET_REASON_PRESETS = [
  'Delegate lost initial onboarding access code',
  'Delegate forgot 6-digit Voting PIN',
  'Account locked after repeated failed PIN attempts',
];

const CodeIssuerDeskTab: React.FC<CodeIssuerDeskTabProps> = ({
  workspace,
  canManageElectionCodes,
  onRefresh,
  onSuccess,
  onError,
}) => {
  const election = workspace.activeElection;
  const isAuthorizedIssuer = Boolean(canManageElectionCodes && workspace.canManageElectionCodes);
  const isCodesPhaseClosed = Boolean(
    election && (election.status === 'voting_closed' || election.status === 'certified')
  );
  const isRollFrozenOrVoting = Boolean(
    election && (election.status === 'roll_frozen' || election.status === 'voting_open')
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'unissued' | 'issued' | 'pin_active' | 'missing_phone' | 'voted'
  >('all');

  const [isBatchConfirmOpen, setIsBatchConfirmOpen] = useState(false);
  const [isGeneratingBatch, setIsGeneratingBatch] = useState(false);
  const [issuingSingleId, setIssuingSingleId] = useState<string | null>(null);

  // Regenerate / Reset PIN Modal
  const [regenTarget, setRegenTarget] = useState<CommitteeDelegateRow | null>(null);
  const [regenReason, setRegenReason] = useState('');
  const [regenError, setRegenError] = useState<string | null>(null);
  const [isRegenerating, setIsRegenerating] = useState(false);

  // Add & Accredit Late Voter Modal (roll_frozen / voting_open)
  const [isLateVoterOpen, setIsLateVoterOpen] = useState(false);
  const [lateOrgName, setLateOrgName] = useState('');
  const [lateOrgCategory, setLateOrgCategory] = useState<OrganizationCategory>('standing_committee');
  const [lateFullName, setLateFullName] = useState('');
  const [latePhone, setLatePhone] = useState('');
  const [lateError, setLateError] = useState<string | null>(null);
  const [isAddingLateVoter, setIsAddingLateVoter] = useState(false);

  // One-Time Plaintext Distribution Sheet
  const [sheet, setSheet] = useState<DistributionSheetState | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmSavedBeforeClose, setConfirmSavedBeforeClose] = useState(false);

  const metrics = useMemo(() => {
    const unissuedReady = workspace.delegates.filter(
      (d) =>
        !isCodesPhaseClosed &&
        (!isRollFrozenOrVoting || d.kyc_status === 'approved') &&
        Boolean(d.phone_e164) &&
        !d.has_active_access_code &&
        !d.has_pin &&
        !d.has_voted_current_round
    );
    const activeCode = workspace.delegates.filter((d) => d.has_active_access_code).length;
    const pinActive = workspace.delegates.filter((d) => d.has_pin).length;
    const missingPhone = workspace.delegates.filter((d) => !d.phone_e164).length;
    const voted = workspace.delegates.filter((d) => d.has_voted_current_round).length;
    return { unissuedReady, activeCode, pinActive, missingPhone, voted };
  }, [workspace.delegates, isCodesPhaseClosed, isRollFrozenOrVoting]);

  const filteredDelegates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return workspace.delegates.filter((d) => {
      if (statusFilter === 'unissued') {
        if (!d.phone_e164 || d.has_active_access_code || d.has_pin || d.has_voted_current_round) {
          return false;
        }
      } else if (statusFilter === 'issued' && !d.has_active_access_code) {
        return false;
      } else if (statusFilter === 'pin_active' && !d.has_pin) {
        return false;
      } else if (statusFilter === 'missing_phone' && d.phone_e164) {
        return false;
      } else if (statusFilter === 'voted' && !d.has_voted_current_round) {
        return false;
      }

      if (!q) return true;
      return (
        d.organization_name.toLowerCase().includes(q) ||
        d.full_name.toLowerCase().includes(q) ||
        (d.phone_e164 ?? '').toLowerCase().includes(q) ||
        formatPhoneDisplay(d.phone_e164).toLowerCase().includes(q)
      );
    });
  }, [workspace.delegates, searchQuery, statusFilter]);

  if (!election) return null;

  // Strict Sole Code Issuer Lock Notice
  if (!isAuthorizedIssuer) {
    return (
      <div className="admin-card p-10 text-center max-w-md mx-auto">
        <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto mb-3">
          <Lock size={22} />
        </div>
        <h2 className="text-base font-bold text-slate-900 font-heading">
          Sole Code Issuer Only
        </h2>
        <p className="text-xs text-slate-500 mt-1">
          Only the designated Sole Code Issuer can generate or reset access codes.
        </p>
      </div>
    );
  }

  const voteUrl = `${window.location.origin}/vote/${election.slug}`;

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      onError('Unable to copy to clipboard in this browser.');
    }
  };

  const handleBatchGenerate = async () => {
    setIsGeneratingBatch(true);
    try {
      const res = await generateElectionAccessCodes({ electionId: election.id });
      setIsBatchConfirmOpen(false);
      if (res.issued.length === 0) {
        onError(
          res.skipped.length > 0
            ? `No codes were generated (${res.skipped.length} delegate(s) skipped — missing phone or already issued).`
            : 'No eligible unissued delegates were found.'
        );
      } else {
        setConfirmSavedBeforeClose(false);
        setSheet({
          items: res.issued,
          skipped: res.skipped,
          title: `Batch Access Codes Issued (${res.issued.length})`,
        });
        onSuccess(`Generated ${res.issued.length} one-time delegate access code(s).`);
      }
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to generate access codes.');
    } finally {
      setIsGeneratingBatch(false);
    }
  };

  const handleIssueSingleDelegate = async (delegate: CommitteeDelegateRow) => {
    setIssuingSingleId(delegate.id);
    try {
      const res = await generateElectionAccessCodes({
        electionId: election.id,
        delegateIds: [delegate.id],
      });
      if (res.issued.length > 0) {
        setConfirmSavedBeforeClose(false);
        setSheet({
          items: res.issued,
          skipped: res.skipped,
          title: `Access Code Issued — ${delegate.organization_name}`,
        });
        onSuccess(`Issued one-time access code for ${delegate.full_name}.`);
      } else {
        onError(
          res.skipped[0]?.reason || 'Could not issue code for this delegate.'
        );
      }
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to issue delegate access code.');
    } finally {
      setIssuingSingleId(null);
    }
  };

  const handleConfirmRegenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regenTarget) return;
    setRegenError(null);

    const trimmedReason = regenReason.trim();
    if (trimmedReason.length < 5) {
      setRegenError('Please provide a clear audit reason (at least 5 characters).');
      return;
    }

    setIsRegenerating(true);
    try {
      const res = await regenerateElectionAccessCode({
        electionId: election.id,
        delegateId: regenTarget.id,
        reason: trimmedReason,
      });
      const targetOrg = regenTarget.organization_name;
      setRegenTarget(null);
      setRegenReason('');
      setConfirmSavedBeforeClose(false);
      setSheet({
        items: [res.issued],
        skipped: [],
        revokedSessions: res.revokedSessions,
        title:
          res.purpose === 'pin_reset'
            ? `PIN Recovery Code Issued — ${targetOrg}`
            : `Regenerated Onboarding Code — ${targetOrg}`,
      });
      onSuccess(
        res.purpose === 'pin_reset'
          ? `Issued PIN recovery code for ${targetOrg} (existing KYC preserved; ${res.revokedSessions} session(s) revoked).`
          : `Regenerated onboarding code for ${targetOrg}.`
      );
      await onRefresh();
    } catch (err) {
      setRegenError(
        err instanceof Error ? err.message : 'Unable to regenerate code or reset PIN.'
      );
    } finally {
      setIsRegenerating(false);
    }
  };

  const normalizedLatePhone = latePhone.trim() ? normalizePhoneE164(latePhone) : null;

  const handleAddLateVoter = async (e: React.FormEvent) => {
    e.preventDefault();
    setLateError(null);
    const trimmedOrg = lateOrgName.trim();
    const trimmedName = lateFullName.trim();
    if (trimmedOrg.length < 2) {
      setLateError('Organization name must be at least 2 characters.');
      return;
    }
    if (trimmedName.length < 2) {
      setLateError('Representative full name must be at least 2 characters.');
      return;
    }
    if (!normalizedLatePhone) {
      setLateError('Enter a valid phone number (e.g. +61 423 244 728 or +232 76 100 246).');
      return;
    }

    setIsAddingLateVoter(true);
    try {
      const res = await addAccreditedElectionDelegate({
        electionId: election.id,
        organizationName: trimmedOrg,
        organizationCategory: lateOrgCategory,
        fullName: trimmedName,
        phone: normalizedLatePhone,
      });
      setIsLateVoterOpen(false);
      setLateOrgName('');
      setLateFullName('');
      setLatePhone('');
      setConfirmSavedBeforeClose(false);
      setSheet({
        items: [res.issued],
        skipped: [],
        title: `Voter Added & Accredited — ${trimmedOrg}`,
      });
      onSuccess(`Added and accredited ${trimmedName} (${trimmedOrg}) with one-time voting access code.`);
      await onRefresh();
    } catch (err) {
      setLateError(err instanceof Error ? err.message : 'Unable to add accredited voter.');
    } finally {
      setIsAddingLateVoter(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Sole Code Issuer Header */}
      <div className="admin-card p-4 sm:p-5 border-amber-200/90 bg-gradient-to-r from-amber-50/60 via-white to-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-100 border border-amber-200 text-amber-800 flex items-center justify-center flex-shrink-0">
            <KeyRound size={18} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-slate-900 font-heading">
              Access Codes
            </h2>
            <AdminBadge variant="warning" size="sm">
              Sole Code Issuer
            </AdminBadge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isRollFrozenOrVoting && (
            <button
              type="button"
              onClick={() => {
                setLateError(null);
                setIsLateVoterOpen(true);
              }}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-accent-600 text-white rounded-xl hover:bg-accent-700 transition-colors shadow-xs flex-shrink-0"
            >
              <Plus size={15} />
              <span>Add &amp; Accredit Voter</span>
            </button>
          )}

          <button
            type="button"
            disabled={isCodesPhaseClosed || metrics.unissuedReady.length === 0 || isGeneratingBatch}
            onClick={() => setIsBatchConfirmOpen(true)}
            title={
              isCodesPhaseClosed
                ? 'Access code generation is permanently disabled once voting has closed or results are certified.'
                : undefined
            }
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-primary-600 text-white rounded-xl hover:bg-primary-700 transition-colors shadow-xs disabled:opacity-45 disabled:cursor-not-allowed flex-shrink-0"
          >
            <KeyRound size={15} />
            <span>
              {isCodesPhaseClosed
                ? 'Code Issuance Closed'
                : `Generate Codes for Unissued Delegates (${metrics.unissuedReady.length})`}
            </span>
          </button>
        </div>
      </div>

      {isCodesPhaseClosed && (
        <div className="p-3.5 rounded-xl bg-slate-100 border border-slate-200 flex items-center gap-2.5 text-xs text-slate-700">
          <Lock size={15} className="text-slate-500 flex-shrink-0" />
          <span>Code issuance is closed for this election.</span>
        </div>
      )}

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Ready to Issue
          </p>
          <p className="text-xl font-bold text-primary-700 font-heading mt-0.5">
            {metrics.unissuedReady.length}
          </p>
        </div>
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Active Code
          </p>
          <p className="text-xl font-bold text-slate-900 font-heading mt-0.5">
            {metrics.activeCode}
          </p>
        </div>
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            PIN Activated
          </p>
          <p className="text-xl font-bold text-accent-700 font-heading mt-0.5">
            {metrics.pinActive}
          </p>
        </div>
        <div className="admin-card p-3.5">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Missing Phone
          </p>
          <p className="text-xl font-bold text-amber-700 font-heading mt-0.5">
            {metrics.missingPhone}
          </p>
        </div>
        <div className="admin-card p-3.5 col-span-2 sm:col-span-1">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Already Voted
          </p>
          <p className="text-xl font-bold text-slate-700 font-heading mt-0.5">
            {metrics.voted}
          </p>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="admin-card p-4 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search
            size={15}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search delegates by organization, name, or phone..."
            className="admin-input pl-9 pr-8 text-xs py-2"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) =>
            setStatusFilter(
              e.target.value as
                | 'all'
                | 'unissued'
                | 'issued'
                | 'pin_active'
                | 'missing_phone'
                | 'voted'
            )
          }
          aria-label="Filter code issuance status"
          className="admin-select text-xs py-2 w-auto min-w-[180px]"
        >
          <option value="all">All Delegates ({workspace.delegates.length})</option>
          <option value="unissued">Ready to Issue ({metrics.unissuedReady.length})</option>
          <option value="issued">Active Code Pending ({metrics.activeCode})</option>
          <option value="pin_active">PIN Activated ({metrics.pinActive})</option>
          <option value="missing_phone">Missing Phone ({metrics.missingPhone})</option>
          <option value="voted">Already Voted ({metrics.voted})</option>
        </select>
      </div>

      {/* Delegate Credentials Table */}
      <div className="admin-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200/80 text-left">
            <thead className="bg-slate-50/80">
              <tr>
                <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Delegate &amp; Organization
                </th>
                <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Registered Phone
                </th>
                <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Credential State
                </th>
                <th className="px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  KYC Status
                </th>
                <th className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Issuer Action
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {filteredDelegates.map((d) => {
                const isVoted = d.has_voted_current_round;
                const isMissingPhone = !d.phone_e164;
                const isUnissued = !d.has_active_access_code && !d.has_pin;
                const isBusySingle = issuingSingleId === d.id;

                return (
                  <tr key={d.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="px-4 py-3.5">
                      <p className="text-xs font-semibold text-slate-900">{d.organization_name}</p>
                      <p className="text-[11px] text-slate-500">{d.full_name}</p>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      {d.phone_e164 ? (
                        <span className="text-xs font-mono text-slate-700">
                          {formatPhoneDisplay(d.phone_e164)}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                          <PhoneOff size={11} />
                          Missing Phone
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <div className="flex flex-col items-start gap-1">
                        {d.is_permanently_locked ? (
                          <AdminBadge variant="danger" size="sm">
                            Locked ({d.failed_login_attempts} fails)
                          </AdminBadge>
                        ) : d.has_active_access_code && d.access_code_purpose === 'pin_reset' ? (
                          <AdminBadge variant="warning" size="sm">
                            PIN Reset Code Active
                          </AdminBadge>
                        ) : d.has_pin ? (
                          <AdminBadge variant="success" size="sm">
                            6-Digit PIN Active
                          </AdminBadge>
                        ) : d.has_active_access_code ? (
                          <AdminBadge variant="info" size="sm">
                            Onboarding Code Issued
                          </AdminBadge>
                        ) : (
                          <AdminBadge variant="neutral" size="sm">
                            Not Issued Yet
                          </AdminBadge>
                        )}
                        {d.access_code_issued_at && (
                          <span className="text-[10px] text-slate-400">
                            Issued {formatDateTimeUtc(d.access_code_issued_at)}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <AdminBadge variant={getKycStatusBadgeVariant(d.kyc_status)} size="sm">
                        {KYC_STATUS_LABELS[d.kyc_status]}
                      </AdminBadge>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap text-right">
                      {isVoted ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <CheckCircle2 size={12} />
                          Already Voted
                        </span>
                      ) : isCodesPhaseClosed ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 border border-slate-200">
                          <Lock size={11} />
                          {election.status === 'certified' ? 'Certified — Locked' : 'Voting Closed'}
                        </span>
                      ) : isMissingPhone ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                          <PhoneOff size={12} />
                          Missing Phone
                        </span>
                      ) : isRollFrozenOrVoting && d.kyc_status !== 'approved' ? (
                        <span
                          title="After the voter roll is frozen, only 2/2 accredited delegates may receive PIN recovery codes."
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 border border-slate-200"
                        >
                          <Lock size={11} />
                          Not Accredited
                        </span>
                      ) : isUnissued ? (
                        <button
                          type="button"
                          disabled={isBusySingle}
                          onClick={() => void handleIssueSingleDelegate(d)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition-colors disabled:opacity-50"
                        >
                          {isBusySingle ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <KeyRound size={13} />
                          )}
                          <span>Issue Code</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setRegenTarget(d);
                            setRegenReason('');
                            setRegenError(null);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 transition-colors"
                        >
                          <RefreshCw size={13} />
                          <span>
                            {d.kyc_status === 'approved' ? 'Reset PIN' : 'Regenerate Code'}
                          </span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Batch Generate Confirmation Dialog */}
      <ElectionDialog
        isOpen={isBatchConfirmOpen}
        onClose={() => setIsBatchConfirmOpen(false)}
        labelledBy="batch-generate-title"
        maxWidthClass="max-w-lg"
      >
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <h2 id="batch-generate-title" className="text-base font-bold text-slate-900 font-heading">
            Generate Batch Access Codes?
          </h2>
          <button
            type="button"
            onClick={() => setIsBatchConfirmOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <p className="text-xs text-slate-600">
            Generate access codes for{' '}
            <strong className="text-slate-900">{metrics.unissuedReady.length} delegate(s)</strong>?
          </p>

          {metrics.missingPhone > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
              <AlertTriangle size={15} className="text-amber-600 flex-shrink-0" />
              <span>
                {metrics.missingPhone} delegate(s) without a phone number will be skipped.
              </span>
            </div>
          )}

          <p className="text-xs text-slate-500">
            Save or send the codes before closing — they are shown once only.
          </p>

          <div className="pt-2 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsBatchConfirmOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isGeneratingBatch}
              onClick={() => void handleBatchGenerate()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50"
            >
              {isGeneratingBatch ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Generating Codes...</span>
                </>
              ) : (
                <>
                  <KeyRound size={14} />
                  <span>Generate {metrics.unissuedReady.length} Code(s)</span>
                </>
              )}
            </button>
          </div>
        </div>
      </ElectionDialog>

      {/* Regenerate Code / Reset Forgotten PIN Modal */}
      <ElectionDialog
        isOpen={Boolean(regenTarget)}
        onClose={() => setRegenTarget(null)}
        labelledBy="regen-code-title"
        maxWidthClass="max-w-lg"
      >
        {regenTarget && (
          <>
            <div className="px-6 py-4 border-b border-slate-200 bg-amber-50/60 flex items-center justify-between">
              <div>
                <h2 id="regen-code-title" className="text-base font-bold text-slate-900 font-heading">
                  {regenTarget.kyc_status === 'approved'
                    ? 'Reset Voting PIN'
                    : 'Regenerate Access Code'}
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  {regenTarget.organization_name} · {regenTarget.full_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRegenTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleConfirmRegenerate} className="p-6 space-y-4">
              {regenError && (
                <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
                  <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-rose-800">{regenError}</p>
                </div>
              )}

              <p className="text-xs text-slate-600">
                {regenTarget.kyc_status === 'approved'
                  ? 'Issues a new PIN reset code while keeping KYC approval intact.'
                  : 'Issues a new access code and invalidates the previous code.'}
              </p>

              <div>
                <label
                  htmlFor="regen-reason"
                  className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                >
                  Mandatory Audit Reason *
                </label>
                <textarea
                  id="regen-reason"
                  rows={3}
                  required
                  minLength={5}
                  maxLength={300}
                  value={regenReason}
                  onChange={(e) => setRegenReason(e.target.value)}
                  placeholder="State why a replacement code or PIN recovery is being issued..."
                  className="admin-input text-xs"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {RESET_REASON_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setRegenReason(preset)}
                      className="px-2 py-1 rounded-md text-[11px] font-medium bg-slate-100 text-slate-600 hover:bg-slate-200 transition-colors"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setRegenTarget(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRegenerating}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-amber-600 text-white rounded-lg hover:bg-amber-700 disabled:opacity-50"
                >
                  {isRegenerating ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Issuing Code...</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw size={14} />
                      <span>Issue Replacement Code</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </>
        )}
      </ElectionDialog>

      {/* One-Time Plaintext Distribution Sheet Dialog */}
      <ElectionDialog
        isOpen={Boolean(sheet)}
        onClose={() => setSheet(null)}
        labelledBy="distribution-sheet-title"
        maxWidthClass="max-w-4xl"
        preventLightDismiss
      >
        {sheet && (
          <>
            <div className="px-6 py-4 border-b border-rose-200 bg-rose-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 id="distribution-sheet-title" className="text-base font-bold text-slate-900 font-heading">
                  {sheet.title}
                </h2>
                <p className="text-xs font-medium text-rose-800 mt-0.5 flex items-center gap-1.5">
                  <ShieldAlert size={14} className="text-rose-600 flex-shrink-0" />
                  Save or send these codes now — they cannot be viewed again after closing.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => exportIssuedCodesCsv(sheet.items, election.slug, voteUrl)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50 shadow-2xs"
                >
                  <Download size={13} />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => printIssuedCodeSlips(sheet.items, election.title, voteUrl)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 shadow-2xs"
                >
                  <Printer size={13} />
                  <span>Print Slips</span>
                </button>
              </div>
            </div>

            <div className="p-6 space-y-4 overflow-y-auto">
              {typeof sheet.revokedSessions === 'number' && sheet.revokedSessions > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  Revoked <strong>{sheet.revokedSessions}</strong> active delegate session(s).
                </div>
              )}

              <div className="space-y-3">
                {sheet.items.map((item) => {
                  const waMessage = buildWhatsAppInviteMessage(item, election.title, voteUrl);
                  const waUrl = buildWhatsAppDirectUrl(item.phoneE164, waMessage);
                  const codeCopyId = `code-${item.delegateId}`;
                  const waCopyId = `wa-${item.delegateId}`;

                  return (
                    <div
                      key={item.delegateId}
                      className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">
                            {item.organizationName}
                          </span>
                          <AdminBadge
                            variant={item.purpose === 'pin_reset' ? 'warning' : 'info'}
                            size="sm"
                          >
                            {item.purpose === 'pin_reset' ? 'PIN Reset' : 'Onboarding'}
                          </AdminBadge>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">
                          {item.fullName} ·{' '}
                          <span className="font-mono font-medium text-slate-800">
                            {formatPhoneDisplay(item.phoneE164)}
                          </span>
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <code className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 font-mono text-base font-extrabold tracking-widest text-slate-900 shadow-2xs select-all">
                          {item.accessCode}
                        </code>

                        <button
                          type="button"
                          onClick={() => void handleCopy(item.accessCode, codeCopyId)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
                        >
                          {copiedKey === codeCopyId ? (
                            <>
                              <Check size={13} className="text-emerald-600" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy size={13} />
                              <span>Copy Code</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleCopy(waMessage, waCopyId)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
                        >
                          {copiedKey === waCopyId ? (
                            <>
                              <Check size={13} className="text-emerald-600" />
                              <span>Message Copied</span>
                            </>
                          ) : (
                            <>
                              <MessageCircle size={13} className="text-emerald-600" />
                              <span>Copy WhatsApp Message</span>
                            </>
                          )}
                        </button>

                        <a
                          href={waUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors"
                        >
                          <span>WhatsApp</span>
                          <ExternalLink size={12} />
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>

              {sheet.skipped.length > 0 && (
                <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 space-y-1.5">
                  <p className="text-xs font-bold text-amber-900">
                    Skipped Delegates ({sheet.skipped.length})
                  </p>
                  <ul className="space-y-1 text-xs text-amber-800">
                    {sheet.skipped.map((s) => (
                      <li key={s.delegateId}>
                        <strong>{s.organizationName}</strong> ({s.fullName}): {s.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <label className="flex items-center gap-2 cursor-pointer text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={confirmSavedBeforeClose}
                    onChange={(e) => setConfirmSavedBeforeClose(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                  />
                  <span>I have copied, exported, or sent these one-time access codes.</span>
                </label>

                <button
                  type="button"
                  disabled={!confirmSavedBeforeClose}
                  onClick={() => {
                    setSheet(null);
                    setConfirmSavedBeforeClose(false);
                  }}
                  className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Close &amp; Clear Plaintext Sheet
                </button>
              </div>
            </div>
          </>
        )}
      </ElectionDialog>
      {/* Add & Accredit Late Voter Dialog */}
      <ElectionDialog
        isOpen={isLateVoterOpen}
        onClose={() => setIsLateVoterOpen(false)}
        labelledBy="add-late-voter-title"
        maxWidthClass="max-w-lg"
      >
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <h2 id="add-late-voter-title" className="text-base font-bold text-slate-900 font-heading">
            Add &amp; Accredit Voter
          </h2>
          <button
            type="button"
            onClick={() => setIsLateVoterOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleAddLateVoter} className="p-6 space-y-4">
          {lateError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
              <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
              <p className="text-xs font-medium text-rose-800">{lateError}</p>
            </div>
          )}

          <div>
            <label
              htmlFor="late-org-name"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Organization / Committee *
            </label>
            <input
              id="late-org-name"
              type="text"
              required
              minLength={2}
              value={lateOrgName}
              onChange={(e) => setLateOrgName(e.target.value)}
              placeholder="e.g. Sierra Leone Aquatics Athletes Committee - President"
              className="admin-input text-xs py-2.5"
            />
          </div>

          <div>
            <label
              htmlFor="late-org-cat"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Category *
            </label>
            <select
              id="late-org-cat"
              value={lateOrgCategory}
              onChange={(e) => setLateOrgCategory(e.target.value as OrganizationCategory)}
              className="admin-select text-xs py-2.5"
            >
              {(
                ['club', 'school_corporate', 'regional_association', 'standing_committee'] as const
              ).map((cat) => (
                <option key={cat} value={cat}>
                  {ORGANIZATION_CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="late-full-name"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Representative Full Name *
            </label>
            <input
              id="late-full-name"
              type="text"
              required
              minLength={2}
              value={lateFullName}
              onChange={(e) => setLateFullName(e.target.value)}
              placeholder="e.g. Binturabie Jalloh"
              className="admin-input text-xs py-2.5"
            />
          </div>

          <div>
            <label
              htmlFor="late-phone"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Phone / WhatsApp Number (Include Country Code) *
            </label>
            <input
              id="late-phone"
              type="tel"
              required
              value={latePhone}
              onChange={(e) => setLatePhone(e.target.value)}
              placeholder="e.g. +61 423 244 728 or +232 76 100 246"
              className="admin-input text-xs py-2.5 font-mono"
            />
            {latePhone.trim() && (
              normalizedLatePhone ? (
                <p className="mt-1.5 text-[11px] font-medium text-emerald-700 flex items-center gap-1">
                  <CheckCircle2 size={12} />
                  {formatPhoneDisplay(normalizedLatePhone)} ({normalizedLatePhone})
                </p>
              ) : (
                <p className="mt-1.5 text-[11px] font-medium text-rose-600 flex items-center gap-1">
                  <AlertCircle size={12} />
                  Include country code (e.g. +61 423 244 728).
                </p>
              )
            )}
          </div>

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsLateVoterOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isAddingLateVoter || !normalizedLatePhone}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
            >
              {isAddingLateVoter ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Adding...</span>
                </>
              ) : (
                <>
                  <KeyRound size={14} />
                  <span>Add &amp; Generate Code</span>
                </>
              )}
            </button>
          </div>
        </form>
      </ElectionDialog>
    </div>
  );
};

export default CodeIssuerDeskTab;
