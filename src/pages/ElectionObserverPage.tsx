import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Users,
  Vote,
} from 'lucide-react';
import VotingShell from '../components/elections/VotingShell';
import {
  ElectionApiError,
  getObserverSnapshot,
  getPublicElectionResults,
} from '../lib/electionVoterApi';
import {
  ELECTION_STATUS_LABELS,
  type ObserverSnapshotResponse,
  type PublicElectionResultsResponse,
} from '../types/elections';

const AUTO_REFRESH_INTERVAL_MS = 15_000;

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function formatClock(date: Date | null): string {
  if (!date) return '—';
  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

const ElectionObserverPage: React.FC = () => {
  const { slug } = useParams<{ slug?: string }>();

  const [snapshot, setSnapshot] = useState<ObserverSnapshotResponse | null>(null);
  const [publishedPreview, setPublishedPreview] =
    useState<PublicElectionResultsResponse | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchSnapshot = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (options.silent) {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }
      setErrorMsg(null);

      try {
        const data = await getObserverSnapshot(slug);
        setSnapshot(data);
        setLastUpdatedAt(new Date());

        if (data.election && data.publishedRounds.length > 0) {
          const latestRound = Math.max(...data.publishedRounds);
          try {
            const results = await getPublicElectionResults({
              slug: slug || data.election.slug,
              roundNumber: latestRound,
            });
            setPublishedPreview(results);
          } catch {
            // Non-blocking preview; direct link still available
          }
        } else {
          setPublishedPreview(null);
        }
      } catch (err) {
        if (err instanceof ElectionApiError) {
          setErrorMsg(err.message);
        } else {
          setErrorMsg('Unable to fetch observer status snapshot. Please try again.');
        }
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [slug]
  );

  useEffect(() => {
    void fetchSnapshot();
  }, [fetchSnapshot]);

  // Optional 15s auto-refresh toggle (pauses automatically when browser tab is hidden)
  useEffect(() => {
    if (!autoRefresh) return;

    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchSnapshot({ silent: true });
    }, AUTO_REFRESH_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [autoRefresh, fetchSnapshot]);

  const election = snapshot?.election ?? null;
  const resolvedSlug = slug || election?.slug;
  const resultsHref = resolvedSlug ? `/vote/results/${resolvedSlug}` : '/vote/results';
  const portalHref = resolvedSlug ? `/vote/${resolvedSlug}` : '/vote';

  const totalEligible = snapshot?.stats.total_eligible_count ?? 0;
  const accreditedCount = snapshot?.stats.accredited_count ?? 0;
  const pendingKycCount = snapshot?.stats.pending_kyc_count ?? 0;
  const ballotsCast = snapshot?.stats.ballots_cast_count ?? 0;
  const quorumRequired = snapshot?.stats.quorum_required ?? 0;
  const quorumMet = snapshot?.stats.quorum_met ?? false;
  const turnoutPct = snapshot?.stats.turnout_percentage ?? 0;

  const accreditedPct =
    totalEligible > 0 ? Math.min(100, Math.round((accreditedCount / totalEligible) * 100)) : 0;
  const quorumProgressPct =
    totalEligible > 0 ? Math.min(100, Math.round((ballotsCast / totalEligible) * 100)) : 0;
  const quorumThresholdMarkerPct =
    totalEligible > 0 ? Math.min(100, Math.round((quorumRequired / totalEligible) * 100)) : 50;

  const isBallotBoxSealed =
    election !== null &&
    (election.status === 'voting_open' ||
      election.status === 'voting_closed' ||
      (election.status === 'certified' && (snapshot?.publishedRounds.length ?? 0) === 0));

  return (
    <VotingShell
      election={election}
      slug={slug}
      serverTimeIso={snapshot?.serverTime ?? null}
      activeNav="observer"
      maxWidthClass="max-w-4xl"
      onCountdownElapsed={() => {
        void fetchSnapshot({ silent: true });
      }}
    >
      {isLoading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3 shadow-sm">
          <Loader2 className="w-8 h-8 animate-spin text-primary-600 mx-auto" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-600">
            Loading Official Observer Monitor...
          </p>
        </div>
      ) : errorMsg && !snapshot ? (
        <div className="bg-white rounded-2xl border border-rose-200 p-6 sm:p-8 text-center space-y-4 shadow-sm">
          <AlertTriangle className="w-10 h-10 text-rose-600 mx-auto" aria-hidden="true" />
          <div>
            <h2 className="text-lg font-heading font-bold text-slate-900">
              Unable to Load Observer Feed
            </h2>
            <p className="text-sm text-slate-600 mt-1">{errorMsg}</p>
          </div>
          <button
            type="button"
            onClick={() => fetchSnapshot()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      ) : !election || !snapshot ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3 shadow-sm">
          <Eye className="w-10 h-10 text-slate-400 mx-auto" aria-hidden="true" />
          <h2 className="text-xl font-heading font-bold text-slate-900">
            No Active Election to Monitor
          </h2>
          <p className="text-sm text-slate-600">
            There is currently no active General Assembly election available for public observation.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Observer Header & Refresh Controls */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider bg-primary-50 text-primary-700 border border-primary-100">
                  <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Read-Only Public Observer Monitor</span>
                </div>
                <h2 className="text-xl sm:text-2xl font-heading font-bold text-slate-900 pt-1">
                  {election.title}
                </h2>
                <p className="text-xs sm:text-sm text-slate-600">
                  Live transparency feed for NOC/SL, NSA, Ministry of Sports, Member Clubs, and
                  accredited media.
                </p>
              </div>

              {/* Manual Refresh + Optional 15s Auto-Refresh Toggle */}
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoRefresh}
                  onClick={() => setAutoRefresh((prev) => !prev)}
                  className={`min-h-[40px] inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                    autoRefresh
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      autoRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300'
                    }`}
                    aria-hidden="true"
                  />
                  <span>Auto-Refresh (15s): {autoRefresh ? 'On' : 'Off'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => fetchSnapshot({ silent: true })}
                  disabled={isRefreshing}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-semibold transition-colors disabled:opacity-60"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{isRefreshing ? 'Updating...' : 'Refresh'}</span>
                </button>
              </div>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800 font-medium"
              >
                {errorMsg}
              </div>
            )}

            {/* Phase & Ballot Box Secrecy Status Strip */}
            <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-slate-500">
                  Phase:{' '}
                  <strong className="text-slate-900">
                    {ELECTION_STATUS_LABELS[election.status]}
                  </strong>
                </span>
                <span className="text-slate-300">|</span>
                <span className="text-slate-500">
                  Round:{' '}
                  <strong className="text-slate-900">Round {election.current_round}</strong>
                </span>
                <span className="text-slate-300">|</span>
                <span className="text-slate-500">
                  Active Positions:{' '}
                  <strong className="text-slate-900">{snapshot.activeRaceCount}</strong>
                </span>
              </div>

              <span className="text-slate-400 tabular-nums">
                Last synced: {formatClock(lastUpdatedAt)}
              </span>
            </div>

            {/* Explicit Ballot Box Sealed Notice while Open / Pre-Publication */}
            {isBallotBoxSealed && (
              <div className="rounded-xl bg-slate-900 text-white px-4 py-3.5 flex items-start gap-3">
                <Lock className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="text-xs sm:text-sm leading-relaxed">
                  <p className="font-bold text-white">
                    Ballot Box Sealed — Zero Interim Vote Tallies Exposed
                  </p>
                  <p className="text-slate-300 mt-0.5">
                    Only aggregate accreditation and turnout figures are displayed while voting is
                    active or awaiting certification. Individual choices remain cryptographically
                    sealed until two independent Electoral Officers unseal and certify the round.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Live Quorum & Accreditation Progress Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Quorum & Turnout Card */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-100 flex items-center justify-center shrink-0">
                    <Vote className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div>
                    <h3 className="text-base font-heading font-bold text-slate-900">
                      Quorum &amp; Ballot Turnout
                    </h3>
                    <p className="text-xs text-slate-500">
                      Round {election.current_round} · {election.quorum_percentage}% constitutional
                      threshold
                    </p>
                  </div>
                </div>

                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold border shrink-0 ${
                    quorumMet
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  {quorumMet ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Quorum Met</span>
                    </>
                  ) : (
                    <span>In Progress</span>
                  )}
                </span>
              </div>

              <div className="flex items-baseline justify-between gap-2">
                <p className="text-3xl font-heading font-bold text-slate-900 tabular-nums">
                  {ballotsCast}
                  <span className="text-base font-medium text-slate-400">
                    {' '}
                    / {quorumRequired} required
                  </span>
                </p>
                <span className="text-sm font-bold text-primary-700 tabular-nums">
                  {turnoutPct.toFixed(1)}% turnout
                </span>
              </div>

              {/* Quorum Progress Bar with Constitutional Threshold Marker */}
              <div className="space-y-1.5">
                <div className="relative w-full h-3.5 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      quorumMet ? 'bg-emerald-600' : 'bg-primary-600'
                    }`}
                    style={{ width: `${quorumProgressPct}%` }}
                  />
                  <div
                    title={`Quorum threshold: ${quorumRequired} of ${totalEligible}`}
                    className="absolute top-0 bottom-0 w-0.5 bg-slate-900/70"
                    style={{ left: `${quorumThresholdMarkerPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                  <span>0 cast</span>
                  <span>Quorum target: {quorumRequired} ballots</span>
                  <span>{totalEligible} eligible</span>
                </div>
              </div>
            </div>

            {/* Accreditation Progress Card */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-xl bg-primary-50 text-primary-700 border border-primary-100 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div>
                    <h3 className="text-base font-heading font-bold text-slate-900">
                      Delegate Accreditation (2/2)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Dual Electoral Officer KYC verification
                    </p>
                  </div>
                </div>

                {pendingKycCount > 0 && (
                  <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 shrink-0 tabular-nums">
                    {pendingKycCount} pending review
                  </span>
                )}
              </div>

              <div className="flex items-baseline justify-between gap-2">
                <p className="text-3xl font-heading font-bold text-slate-900 tabular-nums">
                  {accreditedCount}
                  <span className="text-base font-medium text-slate-400">
                    {' '}
                    / {totalEligible} eligible
                  </span>
                </p>
                <span className="text-sm font-bold text-primary-700 tabular-nums">
                  {accreditedPct}% accredited
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="w-full h-3.5 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full bg-primary-600 rounded-full transition-all duration-500"
                    style={{ width: `${accreditedPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                  <span>{accreditedCount} approved (2/2)</span>
                  <span>{pendingKycCount} in KYC queue</span>
                </div>
              </div>
            </div>
          </div>

          {/* Published Certified Results Preview (Unlocked Once Published) */}
          {snapshot.publishedRounds.length > 0 && (
            <div className="bg-white rounded-2xl border border-emerald-200 shadow-sm overflow-hidden">
              <div className="bg-emerald-600 text-white px-5 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Award className="w-5 h-5 text-emerald-100 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-100">
                      Certified &amp; Published
                    </p>
                    <h3 className="text-base sm:text-lg font-heading font-bold text-white">
                      Official Results Available (Round {Math.max(...snapshot.publishedRounds)})
                    </h3>
                  </div>
                </div>
                <Link
                  to={resultsHref}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white hover:bg-emerald-50 text-emerald-800 text-xs sm:text-sm font-bold shrink-0 transition-colors"
                >
                  <span>Full Certified Certificate &amp; Receipts</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </Link>
              </div>

              {publishedPreview && publishedPreview.results.length > 0 && (
                <div className="divide-y divide-slate-100">
                  {[...publishedPreview.results]
                    .sort((a, b) => a.display_order - b.display_order)
                    .map((race) => {
                      const winnerIds = new Set(race.winner_candidate_ids ?? []);
                      if (race.winner_candidate_id) winnerIds.add(race.winner_candidate_id);
                      const winners = race.candidate_tallies
                        .filter((c) => winnerIds.has(c.candidate_id))
                        .map((c) => c.full_name);

                      return (
                        <div
                          key={race.id}
                          className="px-5 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm"
                        >
                          <div>
                            <p className="font-bold text-slate-900">{race.position_title}</p>
                            {winners.length > 0 && (
                              <p className="text-slate-600 text-xs mt-0.5">
                                Elected: <span className="font-semibold text-slate-900">{winners.join(', ')}</span>
                              </p>
                            )}
                          </div>

                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                              race.outcome === 'elected'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : race.outcome === 'tied'
                                ? 'bg-amber-50 text-amber-900 border-amber-200'
                                : 'bg-slate-100 text-slate-700 border-slate-200'
                            }`}
                          >
                            {race.outcome === 'elected'
                              ? 'Elected ✓'
                              : race.outcome === 'tied'
                              ? 'Tied'
                              : race.outcome === 'no_quorum'
                              ? 'No Quorum'
                              : 'Not Carried'}
                          </span>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          )}

          {/* Official Governance Milestones Timeline */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-primary-600" aria-hidden="true" />
                <h3 className="text-base font-heading font-bold text-slate-900">
                  Official Election Governance Timeline
                </h3>
              </div>
              <Link
                to={portalHref}
                className="inline-flex items-center gap-1 text-xs font-semibold text-primary-700 hover:text-primary-800"
              >
                <Users className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Delegate Sign In</span>
              </Link>
            </div>

            {snapshot.milestones.length === 0 ? (
              <p className="text-xs sm:text-sm text-slate-500">
                Governance checkpoints will appear here automatically as the Electoral Committee
                executes 2-of-3 transitions.
              </p>
            ) : (
              <ol className="relative border-l-2 border-slate-200 ml-2.5 space-y-4 pl-5">
                {snapshot.milestones.map((milestone, idx) => (
                  <li key={`${milestone.label}-${milestone.timestamp}-${idx}`} className="relative">
                    <span
                      className="w-3 h-3 rounded-full bg-primary-600 border-2 border-white ring-2 ring-primary-100 absolute -left-[27px] top-1"
                      aria-hidden="true"
                    />
                    <p className="text-sm font-semibold text-slate-900">{milestone.label}</p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {formatTimestamp(milestone.timestamp)}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </VotingShell>
  );
};

export default ElectionObserverPage;
