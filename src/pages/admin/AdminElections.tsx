import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Award,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Eye,
  Gavel,
  History,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  Users,
  Vote,
  X,
} from 'lucide-react';
import AdminLayout from '../../components/admin/AdminLayout';
import AdminPageHeader from '../../components/admin/AdminPageHeader';
import AdminBadge from '../../components/admin/AdminBadge';
import AdminEmptyState from '../../components/admin/AdminEmptyState';
import ElectionDialog from '../../components/admin/elections/ElectionDialog';
import CommitteeControlsTab from '../../components/admin/elections/CommitteeControlsTab';
import ElectionSetupTab from '../../components/admin/elections/ElectionSetupTab';
import DelegatesRosterTab from '../../components/admin/elections/DelegatesRosterTab';
import CodeIssuerDeskTab from '../../components/admin/elections/CodeIssuerDeskTab';
import KycReviewQueueTab from '../../components/admin/elections/KycReviewQueueTab';
import CertifiedResultsTab from '../../components/admin/elections/CertifiedResultsTab';
import ElectionAuditLogTab from '../../components/admin/elections/ElectionAuditLogTab';
import {
  getElectionStatusBadgeVariant,
  normalizeAdminWorkspace,
  normalizeCommitteeWorkspace,
  slugifyElectionTitle,
  type ElectionConsoleWorkspace,
} from '../../components/admin/elections/electionUiHelpers';
import { useAdminAuth } from '../../contexts/AdminAuthContext';
import { createElection, getElectionAdminWorkspace } from '../../lib/electionAdminApi';
import { getCommitteeWorkspace } from '../../lib/electionCommitteeApi';
import {
  ELECTION_STATUS_LABELS,
  type OtherAppointmentItem,
} from '../../types/elections';

type ConsoleTabId = 'controls' | 'setup' | 'roster' | 'codes' | 'kyc' | 'results' | 'audit';

const AdminElections: React.FC = () => {
  const { isSuperAdmin, isElectoralOfficer, canManageElectionCodes } = useAdminAuth();

  const [workspace, setWorkspace] = useState<ElectionConsoleWorkspace | null>(null);
  const [requestedElectionId, setRequestedElectionId] = useState<string | undefined>(undefined);
  const [activeTab, setActiveTab] = useState<ConsoleTabId>('controls');

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Super Admin: New Election Modal State
  const [isNewElectionOpen, setIsNewElectionOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [newDescription, setNewDescription] = useState('');
  const [newQuorum, setNewQuorum] = useState(50);
  const [newOtherAppointmentsText, setNewOtherAppointmentsText] = useState('');
  const [newElectionError, setNewElectionError] = useState<string | null>(null);
  const [isCreatingElection, setIsCreatingElection] = useState(false);

  const showSuccess = useCallback((msg: string) => {
    setBannerSuccess(msg);
    window.setTimeout(() => {
      setBannerSuccess((prev) => (prev === msg ? null : prev));
    }, 6000);
  }, []);

  const showError = useCallback((msg: string) => {
    setBannerError(msg);
  }, []);

  const loadWorkspace = useCallback(
    async (targetElectionId?: string, silent = false) => {
      try {
        if (silent) {
          setIsRefreshing(true);
        } else {
          setIsLoading(true);
        }
        setBannerError(null);

        const normalized =
          isSuperAdmin && !isElectoralOfficer
            ? normalizeAdminWorkspace(
                await getElectionAdminWorkspace(targetElectionId),
                canManageElectionCodes
              )
            : normalizeCommitteeWorkspace(await getCommitteeWorkspace(targetElectionId));

        setWorkspace(normalized);
      } catch (err) {
        setBannerError(
          err instanceof Error
            ? err.message
            : 'Unable to load election console workspace.'
        );
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [isSuperAdmin, isElectoralOfficer, canManageElectionCodes]
  );

  useEffect(() => {
    void loadWorkspace(requestedElectionId, false);
  }, [loadWorkspace, requestedElectionId]);

  const handleRefresh = useCallback(async () => {
    await loadWorkspace(workspace?.activeElection?.id ?? requestedElectionId, true);
  }, [loadWorkspace, workspace?.activeElection?.id, requestedElectionId]);

  const handleSelectElection = (nextId: string) => {
    setRequestedElectionId(nextId);
  };

  const openNewElectionModal = () => {
    setNewTitle('');
    setNewSlug('');
    setSlugTouched(false);
    setNewDescription('');
    setNewQuorum(50);
    setNewOtherAppointmentsText('');
    setNewElectionError(null);
    setIsNewElectionOpen(true);
  };

  const handleCreateElection = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewElectionError(null);

    const trimmedTitle = newTitle.trim();
    const cleanedSlug = (newSlug.trim() || slugifyElectionTitle(trimmedTitle)).toLowerCase();

    if (trimmedTitle.length < 3) {
      setNewElectionError('Election title must be at least 3 characters.');
      return;
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cleanedSlug)) {
      setNewElectionError(
        'Slug must contain only lowercase letters, numbers, and hyphens (e.g. 2026-elective-general-assembly).'
      );
      return;
    }
    if (newQuorum < 1 || newQuorum > 100) {
      setNewElectionError('Quorum percentage must be between 1 and 100.');
      return;
    }

    const otherAppointments: OtherAppointmentItem[] = newOtherAppointmentsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, index) => {
        const [titlePart, ...noteParts] = line.split('|');
        return {
          order: index + 1,
          title: titlePart.trim(),
          note: noteParts.length > 0 ? noteParts.join('|').trim() : null,
        };
      })
      .filter((item) => item.title.length > 0);

    setIsCreatingElection(true);
    try {
      const res = await createElection({
        title: trimmedTitle,
        slug: cleanedSlug,
        description: newDescription.trim() || null,
        quorumPercentage: newQuorum,
        otherAppointments,
      });
      setIsNewElectionOpen(false);
      showSuccess(`Created draft election "${res.election.title}".`);
      setRequestedElectionId(res.election.id);
    } catch (err) {
      setNewElectionError(
        err instanceof Error ? err.message : 'Failed to create new election.'
      );
    } finally {
      setIsCreatingElection(false);
    }
  };

  const election = workspace?.activeElection ?? null;

  const derivedMetrics = useMemo(() => {
    if (!workspace || !election) {
      return {
        pendingProposalsCount: 0,
        missingPhonesCount: 0,
        pendingKycCount: 0,
        officerNeedsReviewCount: 0,
        activeOfficersCount: 0,
        isCurrentRoundPublished: false,
      };
    }

    const pendingProposalsCount = workspace.actions.filter(
      (a) => a.status === 'pending'
    ).length;
    const missingPhonesCount = workspace.delegates.filter((d) => !d.phone_e164).length;
    const pendingKycCount = workspace.delegates.filter(
      (d) => d.kyc_status === 'submitted' || d.kyc_status === 'partially_approved'
    ).length;
    const officerNeedsReviewCount = workspace.delegates.filter(
      (d) => d.needs_current_officer_review
    ).length;
    const activeOfficersCount = workspace.officers.filter(
      (o) => o.is_active && !o.must_change_password
    ).length;
    const currentRoundSummary = workspace.roundSummaries.find(
      (s) => s.round_number === election.current_round
    );
    const isCurrentRoundPublished = Boolean(currentRoundSummary?.published_at);

    return {
      pendingProposalsCount,
      missingPhonesCount,
      pendingKycCount,
      officerNeedsReviewCount,
      activeOfficersCount,
      isCurrentRoundPublished,
    };
  }, [workspace, election]);

  const effectiveCanManageCodes = Boolean(
    canManageElectionCodes && workspace?.canManageElectionCodes
  );

  const tabs: Array<{
    id: ConsoleTabId;
    label: string;
    icon: React.ReactNode;
    badge?: string | number;
    badgeTone?: 'primary' | 'warning' | 'success' | 'neutral';
    locked?: boolean;
  }> = [
    {
      id: 'controls',
      label: 'Committee Controls & Turnout',
      icon: <Gavel size={15} />,
      badge:
        derivedMetrics.pendingProposalsCount > 0
          ? derivedMetrics.pendingProposalsCount
          : undefined,
      badgeTone: 'warning',
    },
    {
      id: 'setup',
      label: 'Positions & Candidates',
      icon: <Award size={15} />,
      badge: workspace?.races.length ?? 0,
      badgeTone: 'neutral',
    },
    {
      id: 'roster',
      label: 'Delegate Roster',
      icon: <Users size={15} />,
      badge:
        derivedMetrics.missingPhonesCount > 0
          ? `${workspace?.delegates.length ?? 0} (${derivedMetrics.missingPhonesCount} ⚠)`
          : workspace?.delegates.length ?? 0,
      badgeTone: derivedMetrics.missingPhonesCount > 0 ? 'warning' : 'neutral',
    },
    {
      id: 'codes',
      label: 'Sole Code Issuer Desk',
      icon: effectiveCanManageCodes ? <KeyRound size={15} /> : <Lock size={14} />,
      locked: !effectiveCanManageCodes,
    },
    {
      id: 'kyc',
      label: '2-of-3 KYC Queue',
      icon: <UserCheck size={15} />,
      badge: workspace?.isElectoralOfficer
        ? derivedMetrics.officerNeedsReviewCount > 0
          ? derivedMetrics.officerNeedsReviewCount
          : undefined
        : derivedMetrics.pendingKycCount > 0
          ? derivedMetrics.pendingKycCount
          : undefined,
      badgeTone: 'primary',
    },
    {
      id: 'results',
      label: 'Certified Results',
      icon: <ClipboardCheck size={15} />,
      badge: workspace?.roundSummaries.length
        ? derivedMetrics.isCurrentRoundPublished
          ? 'Published'
          : 'Preview'
        : undefined,
      badgeTone: derivedMetrics.isCurrentRoundPublished ? 'success' : 'primary',
    },
    {
      id: 'audit',
      label: 'Audit Log',
      icon: <History size={15} />,
    },
  ];

  const phaseLabel = election
    ? election.status === 'certified' && derivedMetrics.isCurrentRoundPublished
      ? 'Official Results Published'
      : ELECTION_STATUS_LABELS[election.status]
    : '';

  return (
    <AdminLayout>
      <div className="space-y-6">
        <AdminPageHeader
          title="Elections & Electoral Committee Console"
          description={
            isElectoralOfficer
              ? 'Independent 2-of-3 Electoral Committee governance console for delegate KYC accreditation, lifecycle controls, and ballot certification.'
              : 'Manage Sierra Leone Aquatics elective assemblies, delegate roster accreditation, sole-issuer access codes, and certified results.'
          }
          breadcrumbs={[
            { label: 'Admin', href: '/admin' },
            { label: 'Operations' },
            { label: 'Elections' },
          ]}
          badge={
            <div className="flex flex-wrap items-center gap-1.5">
              {isElectoralOfficer ? (
                <AdminBadge variant="info" size="sm">
                  Electoral Officer · 2-of-3
                </AdminBadge>
              ) : effectiveCanManageCodes ? (
                <AdminBadge variant="warning" size="sm">
                  Super Admin · Sole Code Issuer
                </AdminBadge>
              ) : (
                <AdminBadge variant="info" size="sm">
                  Super Admin
                </AdminBadge>
              )}
            </div>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isLoading || isRefreshing}
                onClick={() => void handleRefresh()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} />
                <span>Refresh</span>
              </button>

              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={openNewElectionModal}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition-colors shadow-xs"
                >
                  <Plus size={14} />
                  <span>New Election</span>
                </button>
              )}
            </div>
          }
        />

        {/* Feedback Banners */}
        {bannerError && (
          <div
            role="alert"
            className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle size={16} className="text-rose-600 flex-shrink-0 mt-0.5" />
              <p className="text-xs font-medium text-rose-800 leading-relaxed">{bannerError}</p>
            </div>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="text-rose-400 hover:text-rose-700"
              aria-label="Dismiss error"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {bannerSuccess && (
          <div
            role="status"
            className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <CheckCircle2 size={16} className="text-emerald-600 flex-shrink-0 mt-0.5" />
              <p className="text-xs font-medium text-emerald-800 leading-relaxed">
                {bannerSuccess}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBannerSuccess(null)}
              className="text-emerald-400 hover:text-emerald-700"
              aria-label="Dismiss notification"
            >
              <X size={15} />
            </button>
          </div>
        )}

        {/* Loading State */}
        {isLoading && !workspace ? (
          <div className="space-y-6 animate-pulse">
            <div className="h-24 bg-slate-200/70 rounded-xl" />
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-28 bg-slate-200/60 rounded-xl" />
              ))}
            </div>
            <div className="h-80 bg-slate-200/60 rounded-xl" />
          </div>
        ) : !workspace || !election ? (
          <AdminEmptyState
            icon={Vote}
            title="No elections found"
            description={
              isSuperAdmin
                ? 'Create your first federation election assembly to configure positions, nominees, and voting delegates.'
                : 'No federation elections have been provisioned yet.'
            }
            action={
              isSuperAdmin ? (
                <button
                  type="button"
                  onClick={openNewElectionModal}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700"
                >
                  <Plus size={14} /> Create First Election
                </button>
              ) : undefined
            }
          />
        ) : (
          <>
            {/* Election Selector & Quick Public Links Bar */}
            <div className="admin-card p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0 flex-1">
                <div className="w-11 h-11 rounded-xl bg-primary-50 border border-primary-100 text-primary-600 flex items-center justify-center flex-shrink-0">
                  <Vote size={22} />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {workspace.elections.length > 1 ? (
                      <select
                        value={election.id}
                        onChange={(e) => handleSelectElection(e.target.value)}
                        aria-label="Select active election"
                        className="admin-select text-sm font-bold text-slate-900 py-1.5 pr-8 w-auto max-w-full"
                      >
                        {workspace.elections.map((el) => (
                          <option key={el.id} value={el.id}>
                            {el.title} ({ELECTION_STATUS_LABELS[el.status]})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <h2 className="text-base sm:text-lg font-bold text-slate-900 font-heading truncate">
                        {election.title}
                      </h2>
                    )}

                    <AdminBadge
                      variant={getElectionStatusBadgeVariant(
                        election.status,
                        derivedMetrics.isCurrentRoundPublished
                      )}
                      size="sm"
                    >
                      {phaseLabel}
                    </AdminBadge>
                    <AdminBadge variant="neutral" size="sm" withDot={false}>
                      Round {election.current_round}
                    </AdminBadge>
                  </div>

                  {election.description && (
                    <p className="text-xs text-slate-500 line-clamp-1">{election.description}</p>
                  )}
                </div>
              </div>

              {/* Public Portal Quick Links */}
              <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                <a
                  href={`/vote/${election.slug}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-50 border border-slate-200 text-slate-700 hover:bg-primary-50 hover:border-primary-200 hover:text-primary-700 transition-colors"
                >
                  <Vote size={13} />
                  <span>/vote</span>
                  <ExternalLink size={11} className="text-slate-400" />
                </a>
                <a
                  href={`/vote/observer/${election.slug}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-50 border border-slate-200 text-slate-700 hover:bg-primary-50 hover:border-primary-200 hover:text-primary-700 transition-colors"
                >
                  <Eye size={13} />
                  <span>/vote/observer</span>
                  <ExternalLink size={11} className="text-slate-400" />
                </a>
                <a
                  href={`/vote/results/${election.slug}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-50 border border-slate-200 text-slate-700 hover:bg-primary-50 hover:border-primary-200 hover:text-primary-700 transition-colors"
                >
                  <Award size={13} />
                  <span>/vote/results</span>
                  <ExternalLink size={11} className="text-slate-400" />
                </a>
              </div>
            </div>

            {/* 4 Live KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="admin-card p-5 flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Eligible Delegates
                  </p>
                  <p className="text-2xl font-bold text-slate-900 font-heading mt-1">
                    {workspace.turnout.totalEligible}
                  </p>
                  <p
                    className={`text-[11px] font-medium mt-1 ${
                      derivedMetrics.missingPhonesCount > 0
                        ? 'text-amber-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {derivedMetrics.missingPhonesCount > 0
                      ? `${derivedMetrics.missingPhonesCount} missing phone number(s)`
                      : 'All delegate phone contacts verified'}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-700 border border-slate-200 flex items-center justify-center flex-shrink-0">
                  <Users size={18} />
                </div>
              </div>

              <div className="admin-card p-5 flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    2/2 Accredited
                  </p>
                  <p className="text-2xl font-bold text-slate-900 font-heading mt-1">
                    {workspace.turnout.accreditedCount}
                    <span className="text-sm font-medium text-slate-400">
                      {' '}
                      / {workspace.turnout.totalEligible}
                    </span>
                  </p>
                  <p className="text-[11px] text-primary-600 font-medium mt-1">
                    {derivedMetrics.pendingKycCount > 0
                      ? `${derivedMetrics.pendingKycCount} awaiting KYC review`
                      : 'No pending KYC submissions'}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-accent-50 text-accent-700 border border-accent-100 flex items-center justify-center flex-shrink-0">
                  <UserCheck size={18} />
                </div>
              </div>

              <div className="admin-card p-5 flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Ballots Cast / Quorum
                  </p>
                  <p className="text-2xl font-bold text-slate-900 font-heading mt-1">
                    {workspace.turnout.ballotsCast}
                    <span className="text-sm font-medium text-slate-400">
                      {' '}
                      / {workspace.turnout.quorumRequired}
                    </span>
                  </p>
                  <p
                    className={`text-[11px] font-medium mt-1 ${
                      workspace.turnout.quorumMet ? 'text-accent-700' : 'text-slate-500'
                    }`}
                  >
                    {workspace.turnout.quorumMet
                      ? `Quorum met (${election.quorum_percentage}%)`
                      : `Quorum requires ${election.quorum_percentage}% (${workspace.turnout.quorumRequired})`}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-primary-50 text-primary-600 border border-primary-100 flex items-center justify-center flex-shrink-0">
                  <Vote size={18} />
                </div>
              </div>

              <div className="admin-card p-5 flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Pending 2-of-3 Actions
                  </p>
                  <p className="text-2xl font-bold text-slate-900 font-heading mt-1">
                    {derivedMetrics.pendingProposalsCount}
                  </p>
                  <p
                    className={`text-[11px] font-medium mt-1 ${
                      derivedMetrics.pendingProposalsCount > 0
                        ? 'text-amber-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {derivedMetrics.pendingProposalsCount > 0
                      ? 'Awaiting 2nd officer sign-off'
                      : `${derivedMetrics.activeOfficersCount} active officer(s) ready`}
                  </p>
                </div>
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 border ${
                    derivedMetrics.pendingProposalsCount > 0
                      ? 'bg-amber-50 text-amber-700 border-amber-200'
                      : 'bg-slate-100 text-slate-700 border-slate-200'
                  }`}
                >
                  <ShieldCheck size={18} />
                </div>
              </div>
            </div>

            {/* Role-Aware Tab Navigation */}
            <div className="border-b border-slate-200 overflow-x-auto">
              <nav
                aria-label="Election Console Tabs"
                className="flex items-center gap-1 min-w-max pb-px"
              >
                {tabs.map((tab) => {
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`inline-flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                        isActive
                          ? 'border-primary-600 text-primary-700 bg-primary-50/40 rounded-t-lg'
                          : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                      } ${tab.locked && !isActive ? 'text-slate-400' : ''}`}
                    >
                      <span className={isActive ? 'text-primary-600' : 'text-slate-400'}>
                        {tab.icon}
                      </span>
                      <span>{tab.label}</span>
                      {tab.badge !== undefined && (
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                            tab.badgeTone === 'warning'
                              ? 'bg-amber-100 text-amber-800'
                              : tab.badgeTone === 'success'
                                ? 'bg-accent-100 text-accent-800'
                                : tab.badgeTone === 'primary'
                                  ? 'bg-primary-100 text-primary-800'
                                  : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {tab.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Active Tab Panel */}
            <div>
              {activeTab === 'controls' && (
                <CommitteeControlsTab
                  workspace={workspace}
                  onRefresh={handleRefresh}
                  onSuccess={showSuccess}
                  onError={showError}
                />
              )}

              {activeTab === 'setup' && (
                <ElectionSetupTab
                  workspace={workspace}
                  isSuperAdmin={isSuperAdmin}
                  onRefresh={handleRefresh}
                  onSuccess={showSuccess}
                  onError={showError}
                />
              )}

              {activeTab === 'roster' && (
                <DelegatesRosterTab
                  workspace={workspace}
                  isSuperAdmin={isSuperAdmin}
                  onRefresh={handleRefresh}
                  onSuccess={showSuccess}
                  onError={showError}
                />
              )}

              {activeTab === 'codes' && (
                <CodeIssuerDeskTab
                  workspace={workspace}
                  canManageElectionCodes={canManageElectionCodes}
                  onRefresh={handleRefresh}
                  onSuccess={showSuccess}
                  onError={showError}
                />
              )}

              {activeTab === 'kyc' && (
                <KycReviewQueueTab
                  workspace={workspace}
                  onRefresh={handleRefresh}
                  onSuccess={showSuccess}
                  onError={showError}
                />
              )}

              {activeTab === 'results' && <CertifiedResultsTab workspace={workspace} />}

              {activeTab === 'audit' && (
                <ElectionAuditLogTab key={election.id} electionId={election.id} />
              )}
            </div>
          </>
        )}
      </div>

      {/* Super Admin: Create New Election Modal */}
      <ElectionDialog
        isOpen={isNewElectionOpen}
        onClose={() => setIsNewElectionOpen(false)}
        labelledBy="new-election-dialog-title"
        maxWidthClass="max-w-lg"
      >
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <div>
            <h2
              id="new-election-dialog-title"
              className="text-base font-bold text-slate-900 font-heading"
            >
              Create New Federation Election
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Starts in Draft status so positions, nominees, and delegates can be configured before registration opens.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsNewElectionOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleCreateElection} className="p-6 space-y-4 overflow-y-auto">
          {newElectionError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2"
            >
              <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
              <p className="text-xs font-medium text-rose-800">{newElectionError}</p>
            </div>
          )}

          <div>
            <label
              htmlFor="new-election-title"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Election Title *
            </label>
            <input
              id="new-election-title"
              type="text"
              required
              minLength={3}
              value={newTitle}
              onChange={(e) => {
                const nextTitle = e.target.value;
                setNewTitle(nextTitle);
                if (!slugTouched) {
                  setNewSlug(slugifyElectionTitle(nextTitle));
                }
              }}
              placeholder="e.g. 2027 Sierra Leone Aquatics Special Assembly"
              className="admin-input text-xs py-2.5"
            />
          </div>

          <div>
            <label
              htmlFor="new-election-slug"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              URL Slug *
            </label>
            <input
              id="new-election-slug"
              type="text"
              required
              value={newSlug}
              onChange={(e) => {
                setSlugTouched(true);
                setNewSlug(e.target.value.toLowerCase());
              }}
              placeholder="e.g. 2027-special-assembly"
              className="admin-input text-xs py-2.5 font-mono"
            />
            <p className="text-[11px] text-slate-400 mt-1">
              Lowercase letters, numbers, and hyphens only. Used in <code className="font-mono">/vote/{newSlug || 'slug'}</code>.
            </p>
          </div>

          <div>
            <label
              htmlFor="new-election-desc"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Description (Optional)
            </label>
            <textarea
              id="new-election-desc"
              rows={2}
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              placeholder="Brief overview displayed on the voting portal and results header..."
              className="admin-input text-xs"
            />
          </div>

          <div>
            <label
              htmlFor="new-election-quorum"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Constitutional Quorum Percentage (%) *
            </label>
            <input
              id="new-election-quorum"
              type="number"
              min={1}
              max={100}
              required
              value={newQuorum}
              onChange={(e) => setNewQuorum(Number(e.target.value))}
              className="admin-input text-xs py-2.5"
            />
          </div>

          <div>
            <label
              htmlFor="new-election-appointments"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Other Congress Appointments (Optional, one per line)
            </label>
            <textarea
              id="new-election-appointments"
              rows={3}
              value={newOtherAppointmentsText}
              onChange={(e) => setNewOtherAppointmentsText(e.target.value)}
              placeholder={'Honorary Members\nEuropean Representative\nAmericas Representative'}
              className="admin-input text-xs font-mono"
            />
          </div>

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsNewElectionOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isCreatingElection}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50 shadow-xs"
            >
              {isCreatingElection ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Creating...</span>
                </>
              ) : (
                <>
                  <Plus size={14} />
                  <span>Create Draft Election</span>
                </>
              )}
            </button>
          </div>
        </form>
      </ElectionDialog>
    </AdminLayout>
  );
};

export default AdminElections;
