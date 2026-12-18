import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Award,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Gavel,
  History,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  UserCheck,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import AdminBadge from '../AdminBadge';
import ElectionDialog from './ElectionDialog';
import {
  formatDateTimeUtc,
  fromUtcDateTimeInputValue,
  getCommitteeActionStatusMeta,
  toUtcDateTimeInputValue,
  type ElectionConsoleWorkspace,
} from './electionUiHelpers';
import {
  cancelCommitteeAction,
  confirmCommitteeAction,
  proposeCommitteeAction,
} from '../../../lib/electionCommitteeApi';
import {
  COMMITTEE_ACTION_LABELS,
  ORGANIZATION_CATEGORY_LABELS,
  type CommitteeActionPayload,
  type CommitteeActionType,
  type CommitteeActionWithActors,
} from '../../../types/elections';

interface CommitteeControlsTabProps {
  workspace: ElectionConsoleWorkspace;
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

const LIFECYCLE_STEPS = [
  { key: 'draft', label: 'Draft' },
  { key: 'registration_open', label: 'Registration Open' },
  { key: 'roll_frozen', label: 'Roll Frozen' },
  { key: 'voting_open', label: 'Voting Open' },
  { key: 'voting_closed', label: 'Voting Closed' },
  { key: 'certified', label: 'Certified' },
  { key: 'published', label: 'Published' },
] as const;

function getActiveStepIndex(
  status: string,
  isCurrentRoundPublished: boolean
): number {
  switch (status) {
    case 'draft':
      return 0;
    case 'registration_open':
      return 1;
    case 'roll_frozen':
      return 2;
    case 'voting_open':
      return 3;
    case 'voting_closed':
      return 4;
    case 'certified':
      return isCurrentRoundPublished ? 6 : 5;
    default:
      return 0;
  }
}

const CommitteeControlsTab: React.FC<CommitteeControlsTabProps> = ({
  workspace,
  onRefresh,
  onSuccess,
  onError,
}) => {
  const election = workspace.activeElection;
  const isOfficer = workspace.isElectoralOfficer;
  const currentOfficerId = workspace.currentOfficerId;

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<CommitteeActionWithActors | null>(null);
  const [cancelTarget, setCancelTarget] = useState<CommitteeActionWithActors | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Proposal Modal State
  const [proposeModalType, setProposeModalType] = useState<CommitteeActionType | null>(null);
  const [proposalDeadlineUtc, setProposalDeadlineUtc] = useState('');
  const [proposalPublishRound, setProposalPublishRound] = useState<number>(1);
  const [proposalNotes, setProposalNotes] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  // Turnout list controls
  const [turnoutSearch, setTurnoutSearch] = useState('');
  const [turnoutFilter, setTurnoutFilter] = useState<'all' | 'voted' | 'awaiting'>('all');
  const [showHistory, setShowHistory] = useState(false);

  const currentRoundSummary = useMemo(() => {
    if (!election) return null;
    return (
      workspace.roundSummaries.find((s) => s.round_number === election.current_round) ?? null
    );
  }, [workspace.roundSummaries, election]);

  const isCurrentRoundPublished = Boolean(currentRoundSummary?.published_at);

  const unpublishedCertifiedRounds = useMemo(
    () =>
      workspace.roundSummaries
        .filter((s) => !s.published_at)
        .sort((a, b) => a.round_number - b.round_number),
    [workspace.roundSummaries]
  );

  const tiedRacesCurrentRound = useMemo(() => {
    if (!election) return [];
    return workspace.results.filter(
      (r) => r.round_number === election.current_round && r.outcome === 'tied'
    );
  }, [workspace.results, election]);

  const pendingActions = useMemo(
    () => workspace.actions.filter((a) => a.status === 'pending'),
    [workspace.actions]
  );

  const pastActions = useMemo(
    () => workspace.actions.filter((a) => a.status !== 'pending'),
    [workspace.actions]
  );

  const pendingActionTypes = useMemo(
    () => new Set(pendingActions.map((a) => a.action_type)),
    [pendingActions]
  );

  const activeOfficers = useMemo(
    () => workspace.officers.filter((o) => o.is_active && !o.must_change_password),
    [workspace.officers]
  );

  const raceTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    workspace.races.forEach((r) => map.set(r.id, r.position_title));
    return map;
  }, [workspace.races]);

  const votedSet = useMemo(
    () => new Set(workspace.turnout.votedDelegateIds),
    [workspace.turnout.votedDelegateIds]
  );

  const accreditedDelegates = useMemo(
    () => workspace.delegates.filter((d) => d.kyc_status === 'approved'),
    [workspace.delegates]
  );

  const filteredAccredited = useMemo(() => {
    const q = turnoutSearch.trim().toLowerCase();
    return accreditedDelegates.filter((d) => {
      const voted = d.has_voted_current_round || votedSet.has(d.id);
      if (turnoutFilter === 'voted' && !voted) return false;
      if (turnoutFilter === 'awaiting' && voted) return false;
      if (!q) return true;
      return (
        d.organization_name.toLowerCase().includes(q) ||
        d.full_name.toLowerCase().includes(q)
      );
    });
  }, [accreditedDelegates, turnoutSearch, turnoutFilter, votedSet]);

  if (!election) return null;

  const activeStepIdx = getActiveStepIndex(election.status, isCurrentRoundPublished);
  const unverifiedCount = Math.max(
    0,
    workspace.turnout.totalEligible - workspace.turnout.accreditedCount
  );

  const openProposeModal = (actionType: CommitteeActionType) => {
    setModalError(null);
    setProposalNotes('');
    if (actionType === 'extend_voting_window') {
      const base = election.voting_ends_at
        ? new Date(Math.max(Date.now(), new Date(election.voting_ends_at).getTime()) + 60 * 60 * 1000)
        : new Date(Date.now() + 2 * 60 * 60 * 1000);
      setProposalDeadlineUtc(toUtcDateTimeInputValue(base.toISOString()));
    } else if (actionType === 'open_voting' || actionType === 'open_runoff') {
      setProposalDeadlineUtc('');
    } else if (actionType === 'publish_results') {
      setProposalDeadlineUtc('');
      const defaultRound =
        unpublishedCertifiedRounds.find((s) => s.round_number === election.current_round)
          ?.round_number ??
        unpublishedCertifiedRounds[0]?.round_number ??
        election.current_round;
      setProposalPublishRound(defaultRound);
    } else {
      setProposalDeadlineUtc('');
    }
    setProposeModalType(actionType);
  };

  const handleSubmitProposal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!proposeModalType) return;
    setModalError(null);

    const payload: CommitteeActionPayload = {};
    if (
      proposeModalType === 'open_voting' ||
      proposeModalType === 'extend_voting_window' ||
      proposeModalType === 'open_runoff'
    ) {
      if (proposalDeadlineUtc.trim()) {
        const parsedIso = fromUtcDateTimeInputValue(proposalDeadlineUtc);
        if (!parsedIso) {
          setModalError('Please enter a valid UTC/GMT date and time.');
          return;
        }
        if (new Date(parsedIso).getTime() <= Date.now()) {
          setModalError('Voting deadline must be in the future (UTC/GMT).');
          return;
        }
        payload.voting_ends_at = parsedIso;
      } else if (proposeModalType === 'extend_voting_window') {
        setModalError('A new UTC/GMT closing deadline is required to extend the voting window.');
        return;
      }
    }

    if (proposeModalType === 'open_runoff') {
      if (tiedRacesCurrentRound.length === 0) {
        setModalError('There are no tied races eligible for a runoff round.');
        return;
      }
      payload.runoff_race_ids = tiedRacesCurrentRound.map((r) => r.race_id);
    }

    if (proposeModalType === 'publish_results') {
      const targetSummary = unpublishedCertifiedRounds.find(
        (s) => s.round_number === proposalPublishRound
      );
      if (!targetSummary) {
        setModalError('Select a certified round that has not been published yet.');
        return;
      }
      payload.round_number = targetSummary.round_number;
    }

    setBusyAction(proposeModalType);
    try {
      await proposeCommitteeAction({
        electionId: election.id,
        actionType: proposeModalType,
        payload,
        notes: proposalNotes.trim() || undefined,
      });
      setProposeModalType(null);
      onSuccess(
        `Proposed "${COMMITTEE_ACTION_LABELS[proposeModalType]}". Awaiting 2nd Electoral Officer confirmation.`
      );
      await onRefresh();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to submit proposal.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmProposal = async () => {
    if (!confirmTarget) return;
    setModalError(null);
    setBusyAction(confirmTarget.id);
    try {
      const res = await confirmCommitteeAction({
        electionId: election.id,
        actionId: confirmTarget.id,
      });
      const actionLabel = COMMITTEE_ACTION_LABELS[confirmTarget.action_type];
      setConfirmTarget(null);
      if (confirmTarget.action_type === 'purge_kyc' && typeof res.purgedFilesCount === 'number') {
        onSuccess(
          `Confirmed "${actionLabel}" (2-of-3). Permanently purged ${res.purgedFilesCount} KYC document file(s).`
        );
      } else if (res.certification) {
        onSuccess(
          `Confirmed "${actionLabel}" (2-of-3). Round ${res.certification.round_number} certified with ${res.certification.ballots_cast_count} reconciled ballot(s).`
        );
      } else {
        onSuccess(`Confirmed and executed "${actionLabel}" (2-of-3 committee sign-off).`);
      }
      await onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to confirm committee action.';
      setModalError(msg);
      onError(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelProposal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    setModalError(null);
    setBusyAction(cancelTarget.id);
    try {
      await cancelCommitteeAction({
        electionId: election.id,
        actionId: cancelTarget.id,
        reason: cancelReason.trim() || undefined,
      });
      const label = COMMITTEE_ACTION_LABELS[cancelTarget.action_type];
      setCancelTarget(null);
      setCancelReason('');
      onSuccess(`Cancelled pending proposal "${label}".`);
      await onRefresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to cancel proposal.';
      setModalError(msg);
      onError(msg);
    } finally {
      setBusyAction(null);
    }
  };

  // Build available state-matched actions
  const availableProposals: Array<{
    type: CommitteeActionType;
    title: string;
    description: string;
    tone: 'primary' | 'warning' | 'danger' | 'success';
    icon: React.ReactNode;
    disabledReason?: string;
  }> = [];

  if (election.status === 'draft') {
    availableProposals.push({
      type: 'open_registration',
      title: 'Propose Open Registration',
      description:
        'Locks positions & nominees permanently and opens delegate KYC accreditation & PIN setup.',
      tone: 'primary',
      icon: <Play size={16} />,
      disabledReason:
        activeOfficers.length < 2
          ? 'Requires at least 2 active Electoral Officers with rotated passwords.'
          : workspace.races.length < 1
            ? 'At least 1 election position must be configured first.'
            : undefined,
    });
  } else if (election.status === 'registration_open') {
    availableProposals.push({
      type: 'freeze_roll',
      title: 'Propose Freeze Voter Roll',
      description:
        'Snapshots the cryptographic SHA-256 hash of 2/2 accredited delegates and permanently locks the voter roll.',
      tone: 'warning',
      icon: <Lock size={16} />,
      disabledReason:
        workspace.turnout.accreditedCount < 1
          ? 'At least 1 delegate must achieve 2/2 KYC accreditation before freezing the roll.'
          : undefined,
    });
  } else if (election.status === 'roll_frozen') {
    availableProposals.push({
      type: 'open_voting',
      title: 'Propose Open Voting',
      description:
        'Opens the secret ballot box for accredited delegates with an optional UTC/GMT closing deadline.',
      tone: 'success',
      icon: <Play size={16} />,
    });
  } else if (election.status === 'voting_open') {
    availableProposals.push(
      {
        type: 'extend_voting_window',
        title: 'Propose Extend Voting Window',
        description:
          'Extends the UTC/GMT closing deadline if delegates experience connectivity delays.',
        tone: 'primary',
        icon: <Clock size={16} />,
      },
      {
        type: 'close_voting',
        title: 'Propose Close Voting',
        description:
          'Atomically seals voting (allowing in-flight submissions to complete cleanly) so results can be unsealed.',
        tone: 'danger',
        icon: <Square size={16} />,
      }
    );
  } else if (election.status === 'voting_closed') {
    availableProposals.push({
      type: 'unseal_and_certify',
      title: 'Propose Unseal & Certify Results',
      description:
        'Runs strict mathematical reconciliation (Turnout = Receipts = Ballots) and writes immutable certified results.',
      tone: 'success',
      icon: <Gavel size={16} />,
    });
  } else if (election.status === 'certified') {
    if (unpublishedCertifiedRounds.length > 0) {
      const roundListLabel =
        unpublishedCertifiedRounds.length === 1
          ? `Round ${unpublishedCertifiedRounds[0].round_number}`
          : unpublishedCertifiedRounds.map((s) => `Round ${s.round_number}`).join(', ');
      availableProposals.push({
        type: 'publish_results',
        title: 'Propose Publish Official Results',
        description: `Publishes certified tallies and sorted receipt codes for ${roundListLabel} live to /vote/results/${election.slug}.`,
        tone: 'success',
        icon: <Award size={16} />,
      });
    }
    if (tiedRacesCurrentRound.length > 0) {
      availableProposals.push({
        type: 'open_runoff',
        title: 'Propose Open Tie-Breaker Runoff',
        description: `Opens Round ${election.current_round + 1} exclusively for ${tiedRacesCurrentRound.length} tied position(s).`,
        tone: 'warning',
        icon: <RefreshCw size={16} />,
      });
    }
    if (!election.kyc_purged_at) {
      availableProposals.push({
        type: 'purge_kyc',
        title: 'Propose Purge KYC Documents',
        description:
          'Permanently deletes all uploaded government ID cards & selfies from private election-kyc storage.',
        tone: 'danger',
        icon: <Trash2 size={16} />,
      });
    }
  }

  const renderPayloadSummary = (action: CommitteeActionWithActors) => {
    const p = action.proposal_payload ?? {};
    switch (action.action_type) {
      case 'freeze_roll': {
        const snapApproved =
          typeof p.approved_count === 'number'
            ? p.approved_count
            : workspace.turnout.accreditedCount;
        const snapUnverified = Math.max(0, workspace.turnout.totalEligible - snapApproved);
        const hash = typeof p.approved_delegate_ids_hash === 'string' ? p.approved_delegate_ids_hash : null;
        return (
          <div className="mt-2.5 space-y-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                {snapApproved} Accredited (2/2)
              </span>
              {snapUnverified > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                  <AlertTriangle size={12} />
                  {snapUnverified} unverified delegate(s) will be excluded from voting
                </span>
              )}
            </div>
            {hash && (
              <p className="text-[11px] text-slate-500 font-mono">
                Roll SHA-256 snapshot: {hash.slice(0, 16)}…{hash.slice(-8)}
              </p>
            )}
          </div>
        );
      }
      case 'open_voting':
      case 'extend_voting_window': {
        const endsAt = typeof p.voting_ends_at === 'string' ? p.voting_ends_at : null;
        return (
          <p className="mt-2 text-xs text-slate-600">
            <span className="font-semibold text-slate-800">Proposed Closing Deadline: </span>
            {endsAt ? formatDateTimeUtc(endsAt) : 'Open-ended (closes when committee confirms Close Voting)'}
          </p>
        );
      }
      case 'open_runoff': {
        const ids = Array.isArray(p.runoff_race_ids) ? (p.runoff_race_ids as string[]) : [];
        const titles = ids.map((id) => raceTitleMap.get(id) ?? id);
        return (
          <div className="mt-2 text-xs text-slate-600 space-y-1">
            <p>
              <span className="font-semibold text-slate-800">Runoff Round: </span>
              Round {typeof p.round_number === 'number' ? p.round_number : election.current_round + 1}
            </p>
            {titles.length > 0 && (
              <p>
                <span className="font-semibold text-slate-800">Tied Positions: </span>
                {titles.join(', ')}
              </p>
            )}
            {typeof p.voting_ends_at === 'string' && (
              <p>
                <span className="font-semibold text-slate-800">Proposed Deadline: </span>
                {formatDateTimeUtc(p.voting_ends_at)}
              </p>
            )}
          </div>
        );
      }
      case 'unseal_and_certify':
        return (
          <p className="mt-2 text-xs text-slate-600">
            Verifies <span className="font-semibold text-slate-800">Turnout = Receipts = Per-Race Ballots</span> atomically and records immutable Round {election.current_round} certification.
          </p>
        );
      case 'publish_results': {
        const targetRound =
          typeof p.round_number === 'number' ? p.round_number : election.current_round;
        return (
          <p className="mt-2 text-xs text-slate-600">
            Releases certified Round {targetRound} results and sorted ballot receipt codes publicly at{' '}
            <span className="font-mono text-primary-700">/vote/results/{election.slug}</span>.
          </p>
        );
      }
      case 'purge_kyc':
        return (
          <p className="mt-2 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5 inline-flex items-center gap-1.5">
            <AlertTriangle size={13} />
            Irreversible: permanently deletes all delegate ID cards &amp; selfies from private storage.
          </p>
        );
      default:
        return null;
    }
  };

  const quorumPct =
    workspace.turnout.accreditedCount > 0
      ? Math.min(
          100,
          Math.round((workspace.turnout.ballotsCast / workspace.turnout.accreditedCount) * 100)
        )
      : 0;
  const quorumMarkerPct =
    workspace.turnout.accreditedCount > 0
      ? Math.min(
          100,
          Math.round((workspace.turnout.quorumRequired / workspace.turnout.accreditedCount) * 100)
        )
      : 50;

  return (
    <div className="space-y-6">
      {/* Visual Election Lifecycle Stepper */}
      <div className="admin-card p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
          <div>
            <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider font-heading">
              Election Lifecycle &amp; 2-of-3 Governance
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Every state transition requires independent proposal and confirmation by two distinct Electoral Officers.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <AdminBadge variant="info" size="sm">
              Round {election.current_round}
            </AdminBadge>
            {election.voting_ends_at && election.status === 'voting_open' && (
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                  new Date(election.voting_ends_at).getTime() <= Date.now()
                    ? 'bg-rose-50 text-rose-800 border-rose-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                <Clock size={12} />
                {new Date(election.voting_ends_at).getTime() <= Date.now()
                  ? `Window Elapsed (${formatDateTimeUtc(election.voting_ends_at)}) — Close or Extend`
                  : `Closes ${formatDateTimeUtc(election.voting_ends_at)}`}
              </span>
            )}
          </div>
        </div>

        <ol className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
          {LIFECYCLE_STEPS.map((step, idx) => {
            const isComplete = idx < activeStepIdx || (idx === 6 && isCurrentRoundPublished);
            const isCurrent = idx === activeStepIdx && !(idx === 6 && isCurrentRoundPublished);
            return (
              <li
                key={step.key}
                className={`relative rounded-xl border px-3 py-2.5 transition-all ${
                  isComplete
                    ? 'bg-accent-50/60 border-accent-200/80 text-accent-900'
                    : isCurrent
                      ? 'bg-primary-50 border-primary-400 ring-2 ring-primary-100 text-primary-900'
                      : 'bg-slate-50/70 border-slate-200/80 text-slate-400'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5 mb-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider">
                    Step {idx + 1}
                  </span>
                  {isComplete ? (
                    <span className="w-4 h-4 rounded-full bg-accent-600 text-white flex items-center justify-center">
                      <Check size={10} />
                    </span>
                  ) : isCurrent ? (
                    <span className="w-2.5 h-2.5 rounded-full bg-primary-600 animate-pulse" />
                  ) : (
                    <span className="w-2 h-2 rounded-full bg-slate-300" />
                  )}
                </div>
                <p
                  className={`text-xs font-semibold leading-tight ${
                    isComplete
                      ? 'text-accent-800'
                      : isCurrent
                        ? 'text-primary-800'
                        : 'text-slate-500'
                  }`}
                >
                  {step.label}
                </p>
              </li>
            );
          })}
        </ol>

        {/* Active Electoral Committee Members Strip */}
        <div className="mt-5 pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5 mr-1">
              <ShieldCheck size={13} className="text-primary-600" />
              Electoral Committee ({activeOfficers.length}/{workspace.officers.length} Ready):
            </span>
            {workspace.officers.length === 0 ? (
              <span className="text-xs text-amber-700 font-medium">
                No Electoral Officers provisioned yet (create 3 in Users &amp; Roles).
              </span>
            ) : (
              workspace.officers.map((officer) => {
                const ready = officer.is_active && !officer.must_change_password;
                return (
                  <span
                    key={officer.id}
                    title={officer.email}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                      ready
                        ? 'bg-white border-slate-200 text-slate-700'
                        : 'bg-amber-50 border-amber-200 text-amber-800'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        ready ? 'bg-accent-500' : 'bg-amber-500'
                      }`}
                    />
                    <span>{officer.full_name?.trim() || officer.email}</span>
                    {officer.id === currentOfficerId && (
                      <span className="text-[10px] font-bold text-primary-600">(You)</span>
                    )}
                    {!officer.is_active && <span className="text-[10px] text-rose-600">(Suspended)</span>}
                    {officer.is_active && officer.must_change_password && (
                      <span className="text-[10px] text-amber-700">(Temp PW)</span>
                    )}
                  </span>
                );
              })
            )}
          </div>
          {election.kyc_purged_at && (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full flex-shrink-0">
              <CheckCircle2 size={12} />
              KYC Purged {formatDateTimeUtc(election.kyc_purged_at)}
            </span>
          )}
        </div>
      </div>

      {/* Live Pending 2-of-3 Proposals Panel */}
      <div className="admin-card overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200/80 bg-slate-50/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200/80 text-amber-700 flex items-center justify-center">
              <Gavel size={16} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 font-heading">
                Pending 2-of-3 Proposals
              </h3>
              <p className="text-xs text-slate-500">
                Proposals initiated by one Electoral Officer awaiting independent 2nd officer sign-off.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {!isOfficer && (
              <AdminBadge variant="info" size="sm">
                Electoral Committee Only (2-of-3)
              </AdminBadge>
            )}
            <AdminBadge variant={pendingActions.length > 0 ? 'warning' : 'neutral'} size="sm">
              {pendingActions.length} Pending
            </AdminBadge>
          </div>
        </div>

        <div className="p-5">
          {pendingActions.length === 0 ? (
            <div className="py-6 text-center rounded-xl border border-dashed border-slate-200 bg-slate-50/40">
              <p className="text-xs font-semibold text-slate-700">No pending committee proposals</p>
              <p className="text-[11px] text-slate-500 mt-1">
                {isOfficer
                  ? 'Use the lifecycle controls below to propose the next governance transition.'
                  : 'Pending 2-of-3 transitions initiated by Electoral Officers will appear here in real time.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {pendingActions.map((action) => {
                const isOwnProposal = Boolean(
                  isOfficer && currentOfficerId && action.proposed_by === currentOfficerId
                );
                const canConfirm = Boolean(
                  isOfficer && currentOfficerId && action.proposed_by !== currentOfficerId
                );
                const isBusy = busyAction === action.id;

                return (
                  <div
                    key={action.id}
                    className="p-4 rounded-xl border border-amber-200/90 bg-amber-50/35 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 font-heading">
                          {COMMITTEE_ACTION_LABELS[action.action_type]}
                        </span>
                        <AdminBadge variant="warning" size="sm">
                          1 / 2 Signed
                        </AdminBadge>
                      </div>
                      <p className="text-xs text-slate-600 mt-1">
                        Proposed by{' '}
                        <strong className="text-slate-900">
                          {action.proposed_by_name?.trim() || action.proposed_by_email || 'Electoral Officer'}
                        </strong>{' '}
                        on {formatDateTimeUtc(action.proposed_at)}
                      </p>
                      {action.notes && (
                        <p className="text-xs text-slate-600 mt-1 italic">
                          &ldquo;{action.notes}&rdquo;
                        </p>
                      )}
                      {renderPayloadSummary(action)}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                      {canConfirm && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setModalError(null);
                            setConfirmTarget(action);
                          }}
                          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition-colors shadow-xs disabled:opacity-50"
                        >
                          <CheckCircle2 size={14} />
                          <span>Confirm (2nd Officer Sign-Off)</span>
                        </button>
                      )}

                      {isOwnProposal && (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-100/80 text-amber-900 border border-amber-200">
                          <Clock size={13} />
                          Awaiting 2nd Electoral Officer
                        </span>
                      )}

                      {isOfficer && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setModalError(null);
                            setCancelReason('');
                            setCancelTarget(action);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-rose-700 bg-white border border-rose-200 rounded-lg hover:bg-rose-50 transition-colors disabled:opacity-50"
                        >
                          <XCircle size={14} />
                          <span>Cancel Proposal</span>
                        </button>
                      )}

                      {!isOfficer && (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                          <Lock size={12} />
                          Electoral Committee Only (2-of-3)
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Action Proposal Controls */}
      <div className="admin-card p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900 font-heading">
              Electoral Committee Lifecycle Actions
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Actions available for the current phase (<strong>{election.status.replace(/_/g, ' ')}</strong>).
            </p>
          </div>
          {!isOfficer && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
              <Shield size={12} className="text-primary-600" />
              Read-Only Transparency View · Electoral Committee Only (2-of-3)
            </span>
          )}
        </div>

        {availableProposals.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 text-xs text-slate-600 flex items-center gap-2.5">
            <CheckCircle2 size={16} className="text-accent-600 flex-shrink-0" />
            <span>
              All lifecycle transitions for Round {election.current_round} are complete (results certified, published, and KYC purged).
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {availableProposals.map((item) => {
              const alreadyPending = pendingActionTypes.has(item.type);
              const isDisabled = !isOfficer || alreadyPending || Boolean(item.disabledReason);

              const buttonToneClass =
                item.tone === 'danger'
                  ? 'bg-rose-600 hover:bg-rose-700 text-white'
                  : item.tone === 'success'
                    ? 'bg-accent-600 hover:bg-accent-700 text-white'
                    : item.tone === 'warning'
                      ? 'bg-amber-600 hover:bg-amber-700 text-white'
                      : 'bg-primary-600 hover:bg-primary-700 text-white';

              return (
                <div
                  key={item.type}
                  className="p-4 rounded-xl border border-slate-200/90 bg-slate-50/40 flex flex-col justify-between gap-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-1.5">
                      <h4 className="text-sm font-bold text-slate-900 font-heading leading-snug">
                        {item.title}
                      </h4>
                      {alreadyPending && (
                        <AdminBadge variant="warning" size="sm">
                          Pending
                        </AdminBadge>
                      )}
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{item.description}</p>

                    {item.type === 'freeze_roll' && unverifiedCount > 0 && (
                      <p className="mt-2 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-2.5 py-1.5">
                        Note: {unverifiedCount} of {workspace.turnout.totalEligible} eligible delegate(s) are not yet 2/2 accredited.
                      </p>
                    )}

                    {item.disabledReason && isOfficer && !alreadyPending && (
                      <p className="mt-2 text-[11px] font-medium text-rose-700 bg-rose-50 border border-rose-200/80 rounded-lg px-2.5 py-1.5">
                        {item.disabledReason}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={isDisabled}
                    onClick={() => openProposeModal(item.type)}
                    className={`w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-semibold rounded-lg transition-colors shadow-xs disabled:opacity-45 disabled:cursor-not-allowed ${buttonToneClass}`}
                  >
                    {item.icon}
                    <span>
                      {!isOfficer
                        ? 'Electoral Officer Only'
                        : alreadyPending
                          ? 'Proposal Pending Sign-Off'
                          : item.title}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Live Turnout Monitor */}
      <div className="admin-card overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-200/80 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 font-heading">
                Live Turnout Monitor — Round {workspace.turnout.roundNumber}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Tracks accredited delegate participation (WHO voted) with zero access to vote choices.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <AdminBadge variant={workspace.turnout.quorumMet ? 'success' : 'warning'} size="md">
                {workspace.turnout.quorumMet
                  ? `Quorum Met (${workspace.turnout.ballotsCast}/${workspace.turnout.quorumRequired})`
                  : `${Math.max(0, workspace.turnout.quorumRequired - workspace.turnout.ballotsCast)} More Needed for Quorum`}
              </AdminBadge>
              {(election.status === 'voting_open' || election.status === 'voting_closed') && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-900 text-white">
                  <Lock size={12} className="text-secondary-400" />
                  Ballot Box Sealed
                </span>
              )}
            </div>
          </div>

          {(election.status === 'voting_open' || election.status === 'voting_closed') && (
            <div className="p-3.5 rounded-xl bg-slate-900 text-slate-100 flex items-start gap-3">
              <ShieldCheck size={18} className="text-secondary-400 flex-shrink-0 mt-0.5" />
              <div className="text-xs leading-relaxed">
                <strong className="text-white font-semibold">Ballot Box Cryptographically Sealed:</strong>{' '}
                Secret ballot choices live strictly in the unexposed <code className="text-secondary-300">app_private</code> schema with zero delegate identifiers. No interim counts or individual selections can be viewed until 2-of-3 Electoral Officers unseal and certify results after voting closes.
              </div>
            </div>
          )}

          {/* Quorum & Turnout Progress Bar */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-700">
                {workspace.turnout.ballotsCast} of {workspace.turnout.accreditedCount} Accredited Delegates Cast Ballot ({quorumPct}%)
              </span>
              <span className="text-slate-500">
                Quorum Required: <strong className="text-slate-900">{workspace.turnout.quorumRequired}</strong> ({election.quorum_percentage}% of {workspace.turnout.totalEligible} eligible)
              </span>
            </div>
            <div className="relative h-3.5 w-full bg-slate-100 rounded-full overflow-hidden border border-slate-200/80">
              <div
                style={{ width: `${quorumPct}%` }}
                className={`h-full transition-all duration-500 rounded-full ${
                  workspace.turnout.quorumMet ? 'bg-accent-500' : 'bg-primary-600'
                }`}
              />
              {workspace.turnout.accreditedCount > 0 && (
                <div
                  style={{ left: `${quorumMarkerPct}%` }}
                  title={`Quorum threshold: ${workspace.turnout.quorumRequired}`}
                  className="absolute top-0 bottom-0 w-0.5 bg-slate-900/70"
                />
              )}
            </div>
          </div>

          {/* Search & Filter Accredited Check-In List */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="relative flex-1 max-w-sm">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
              />
              <input
                type="text"
                value={turnoutSearch}
                onChange={(e) => setTurnoutSearch(e.target.value)}
                placeholder="Filter accredited delegates..."
                className="admin-input pl-8 py-1.5 text-xs"
              />
            </div>

            <div className="inline-flex items-center rounded-lg bg-slate-100 p-1 border border-slate-200/80 self-start">
              {(
                [
                  { id: 'all', label: `All (${accreditedDelegates.length})` },
                  { id: 'voted', label: `Voted (${workspace.turnout.ballotsCast})` },
                  {
                    id: 'awaiting',
                    label: `Awaiting (${Math.max(0, accreditedDelegates.length - workspace.turnout.ballotsCast)})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setTurnoutFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-all ${
                    turnoutFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Accredited Participation List */}
        {accreditedDelegates.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No delegates have completed 2/2 KYC accreditation yet.
          </div>
        ) : filteredAccredited.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No accredited delegates match your current filter.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
            {filteredAccredited.map((delegate) => {
              const hasVoted = delegate.has_voted_current_round || votedSet.has(delegate.id);
              return (
                <div
                  key={delegate.id}
                  className="px-5 py-3 flex items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${
                        hasVoted
                          ? 'bg-accent-50 text-accent-700 border border-accent-200'
                          : 'bg-slate-100 text-slate-500 border border-slate-200'
                      }`}
                    >
                      {hasVoted ? <UserCheck size={15} /> : <Users size={15} />}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {delegate.organization_name}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {delegate.full_name} · {ORGANIZATION_CATEGORY_LABELS[delegate.organization_category]}
                      </p>
                    </div>
                  </div>
                  <div className="flex-shrink-0">
                    <AdminBadge variant={hasVoted ? 'success' : 'neutral'} size="sm">
                      {hasVoted ? 'Ballot Cast' : 'Awaiting Vote'}
                    </AdminBadge>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Collapsible Committee Action History */}
      <div className="admin-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowHistory((prev) => !prev)}
          className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-slate-50/70 transition-colors"
        >
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700">
              <History size={16} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 font-heading">
                Committee Proposal &amp; Sign-Off History
              </h3>
              <p className="text-xs text-slate-500">
                Record of executed, cancelled, and superseded 2-of-3 governance transitions ({pastActions.length})
              </p>
            </div>
          </div>
          {showHistory ? <ChevronUp size={18} className="text-slate-400" /> : <ChevronDown size={18} className="text-slate-400" />}
        </button>

        {showHistory && (
          <div className="border-t border-slate-200/80 divide-y divide-slate-100">
            {pastActions.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No completed committee actions yet.
              </div>
            ) : (
              pastActions.map((act) => {
                const statusMeta = getCommitteeActionStatusMeta(act.status);
                return (
                  <div
                    key={act.id}
                    className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">
                          {COMMITTEE_ACTION_LABELS[act.action_type]}
                        </span>
                        <AdminBadge variant={statusMeta.variant} size="sm">
                          {statusMeta.label}
                        </AdminBadge>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Proposed by <strong>{act.proposed_by_name || act.proposed_by_email}</strong>
                        {act.confirmed_by && (
                          <>
                            {' '}· Confirmed by{' '}
                            <strong>{act.confirmed_by_name || act.confirmed_by_email}</strong>
                          </>
                        )}
                        {act.cancelled_by && (
                          <>
                            {' '}· Cancelled by{' '}
                            <strong>{act.cancelled_by_name || act.cancelled_by_email}</strong>
                          </>
                        )}
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-400 whitespace-nowrap">
                      {formatDateTimeUtc(act.confirmed_at || act.cancelled_at || act.proposed_at)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Propose Committee Action Dialog */}
      <ElectionDialog
        isOpen={Boolean(proposeModalType)}
        onClose={() => setProposeModalType(null)}
        labelledBy="propose-action-title"
        maxWidthClass="max-w-lg"
      >
        {proposeModalType && (
          <>
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div>
                <h2 id="propose-action-title" className="text-base font-bold text-slate-900 font-heading">
                  {COMMITTEE_ACTION_LABELS[proposeModalType]}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Initiates 1st Electoral Officer sign-off (requires a 2nd officer to confirm).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProposeModalType(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200/60"
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmitProposal} className="p-6 space-y-4 overflow-y-auto">
              {modalError && (
                <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
                  <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-rose-800">{modalError}</p>
                </div>
              )}

              {proposeModalType === 'freeze_roll' && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                  <p className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle size={14} className="text-amber-600" />
                    Accredited Roll Snapshot Preview
                  </p>
                  <p>
                    <strong>{workspace.turnout.accreditedCount}</strong> of{' '}
                    <strong>{workspace.turnout.totalEligible}</strong> eligible delegates currently have 2/2 KYC approval.
                    {unverifiedCount > 0 && (
                      <>
                        {' '}<strong>{unverifiedCount} unverified delegate(s)</strong> will NOT be eligible to vote once frozen.
                      </>
                    )}
                  </p>
                </div>
              )}

              {proposeModalType === 'open_runoff' && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1.5">
                  <p className="font-semibold">
                    Tied Positions Advancing to Round {election.current_round + 1}:
                  </p>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {tiedRacesCurrentRound.map((r) => (
                      <li key={r.race_id}>{r.position_title}</li>
                    ))}
                  </ul>
                </div>
              )}

              {proposeModalType === 'publish_results' && unpublishedCertifiedRounds.length > 0 && (
                <div>
                  <label
                    htmlFor="proposal-publish-round"
                    className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                  >
                    Certified Round to Publish *
                  </label>
                  <select
                    id="proposal-publish-round"
                    value={proposalPublishRound}
                    onChange={(e) => setProposalPublishRound(Number(e.target.value))}
                    className="admin-select text-xs py-2.5"
                  >
                    {unpublishedCertifiedRounds.map((summary) => (
                      <option key={summary.id} value={summary.round_number}>
                        Round {summary.round_number} — Certified{' '}
                        {formatDateTimeUtc(summary.certified_at)} ({summary.ballots_cast_count}{' '}
                        ballots cast)
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Any certified round not yet published publicly can be selected for 2-of-3 release on{' '}
                    <code className="font-mono">/vote/results/{election.slug}</code>.
                  </p>
                </div>
              )}

              {proposeModalType === 'purge_kyc' && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 flex items-start gap-2">
                  <ShieldAlert size={16} className="text-rose-600 flex-shrink-0 mt-0.5" />
                  <p>
                    Once confirmed by a 2nd Electoral Officer, all delegate government ID cards and selfies stored in the private <code className="font-mono">election-kyc</code> bucket will be permanently deleted. Audit logs and certified results remain intact.
                  </p>
                </div>
              )}

              {(proposeModalType === 'open_voting' ||
                proposeModalType === 'extend_voting_window' ||
                proposeModalType === 'open_runoff') && (
                <div>
                  <label
                    htmlFor="proposal-deadline-utc"
                    className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                  >
                    Voting Deadline (UTC / GMT — Sierra Leone Time){' '}
                    {proposeModalType === 'extend_voting_window' ? '*' : '(Optional)'}
                  </label>
                  <input
                    id="proposal-deadline-utc"
                    type="datetime-local"
                    required={proposeModalType === 'extend_voting_window'}
                    value={proposalDeadlineUtc}
                    onChange={(e) => setProposalDeadlineUtc(e.target.value)}
                    className="admin-input text-xs py-2.5"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    {proposeModalType === 'extend_voting_window'
                      ? 'Enter the extended closing date and time in UTC/GMT.'
                      : 'Leave blank for an open-ended window closed manually by 2-of-3 committee confirmation.'}
                  </p>
                </div>
              )}

              <div>
                <label
                  htmlFor="proposal-notes"
                  className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                >
                  Committee Notes / Minute Reference (Optional)
                </label>
                <textarea
                  id="proposal-notes"
                  rows={3}
                  maxLength={500}
                  value={proposalNotes}
                  onChange={(e) => setProposalNotes(e.target.value)}
                  placeholder="Optional rationale logged in the immutable election audit trail..."
                  className="admin-input text-xs"
                />
              </div>

              <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setProposeModalType(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction === proposeModalType}
                  className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white rounded-lg shadow-xs disabled:opacity-50 ${
                    proposeModalType === 'purge_kyc' || proposeModalType === 'close_voting'
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-primary-600 hover:bg-primary-700'
                  }`}
                >
                  {busyAction === proposeModalType ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Submitting...</span>
                    </>
                  ) : (
                    <span>Submit Proposal (1 of 2)</span>
                  )}
                </button>
              </div>
            </form>
          </>
        )}
      </ElectionDialog>

      {/* Confirm 2nd Officer Sign-Off Dialog */}
      <ElectionDialog
        isOpen={Boolean(confirmTarget)}
        onClose={() => setConfirmTarget(null)}
        labelledBy="confirm-action-title"
        maxWidthClass="max-w-lg"
      >
        {confirmTarget && (
          <>
            <div className="px-6 py-4 border-b border-slate-200 bg-primary-50/60 flex items-center justify-between">
              <div>
                <h2 id="confirm-action-title" className="text-base font-bold text-slate-900 font-heading">
                  Confirm 2nd Officer Sign-Off
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Executing this completes 2-of-3 Electoral Committee authorization immediately.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200/60"
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {modalError && (
                <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
                  <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-rose-800">{modalError}</p>
                </div>
              )}

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <p className="text-xs font-bold uppercase tracking-wider text-primary-700">
                  {COMMITTEE_ACTION_LABELS[confirmTarget.action_type]}
                </p>
                <p className="text-xs text-slate-600">
                  Proposed by{' '}
                  <strong className="text-slate-900">
                    {confirmTarget.proposed_by_name || confirmTarget.proposed_by_email}
                  </strong>{' '}
                  on {formatDateTimeUtc(confirmTarget.proposed_at)}
                </p>
                {confirmTarget.notes && (
                  <p className="text-xs text-slate-600 italic">&ldquo;{confirmTarget.notes}&rdquo;</p>
                )}
                {renderPayloadSummary(confirmTarget)}
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setConfirmTarget(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyAction === confirmTarget.id}
                  onClick={() => void handleConfirmProposal()}
                  className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white rounded-lg shadow-xs disabled:opacity-50 ${
                    confirmTarget.action_type === 'purge_kyc' ||
                    confirmTarget.action_type === 'close_voting'
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-primary-600 hover:bg-primary-700'
                  }`}
                >
                  {busyAction === confirmTarget.id ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Executing...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={14} />
                      <span>Confirm &amp; Execute (2/3)</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </>
        )}
      </ElectionDialog>

      {/* Cancel Pending Proposal Dialog (Any Active Electoral Officer) */}
      <ElectionDialog
        isOpen={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        labelledBy="cancel-action-title"
        maxWidthClass="max-w-md"
      >
        {cancelTarget && (
          <>
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <h2 id="cancel-action-title" className="text-base font-bold text-slate-900 font-heading">
                {cancelTarget.proposed_by === currentOfficerId
                  ? 'Withdraw Pending Proposal'
                  : 'Cancel Stale Pending Proposal'}
              </h2>
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleCancelProposal} className="p-6 space-y-4">
              {modalError && (
                <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
                  <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-rose-800">{modalError}</p>
                </div>
              )}
              {cancelTarget.proposed_by === currentOfficerId ? (
                <p className="text-xs text-slate-600 leading-relaxed">
                  Withdraw your pending proposal for{' '}
                  <strong className="text-slate-900">
                    {COMMITTEE_ACTION_LABELS[cancelTarget.action_type]}
                  </strong>
                  ? This action is logged in the immutable audit trail.
                </p>
              ) : (
                <p className="text-xs text-slate-600 leading-relaxed">
                  Cancel the pending proposal for{' '}
                  <strong className="text-slate-900">
                    {COMMITTEE_ACTION_LABELS[cancelTarget.action_type]}
                  </strong>{' '}
                  initiated by{' '}
                  <strong className="text-slate-900">
                    {cancelTarget.proposed_by_name || cancelTarget.proposed_by_email || 'Officer 1'}
                  </strong>
                  ? This clears the pending slot (for example, if the roll hash drifted, the deadline passed, or the proposer is unavailable) and is recorded in the audit trail.
                </p>
              )}
              <div>
                <label
                  htmlFor="cancel-reason"
                  className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                >
                  Reason (Optional)
                </label>
                <input
                  id="cancel-reason"
                  type="text"
                  maxLength={240}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="e.g. Approved roster changed or deadline passed"
                  className="admin-input text-xs py-2"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setCancelTarget(null)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Keep Proposal
                </button>
                <button
                  type="submit"
                  disabled={busyAction === cancelTarget.id}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-rose-600 text-white rounded-lg hover:bg-rose-700 disabled:opacity-50"
                >
                  {busyAction === cancelTarget.id ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <XCircle size={14} />
                  )}
                  <span>
                    {cancelTarget.proposed_by === currentOfficerId
                      ? 'Withdraw Proposal'
                      : 'Cancel Proposal'}
                  </span>
                </button>
              </div>
            </form>
          </>
        )}
      </ElectionDialog>
    </div>
  );
};

export default CommitteeControlsTab;
