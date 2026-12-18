import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  Clock,
  Eye,
  FileCheck2,
  Loader2,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  Vote,
  XCircle,
} from 'lucide-react';
import VotingShell from '../components/elections/VotingShell';
import Logo from '../components/ui/Logo';
import {
  ElectionApiError,
  getPublicElectionResults,
  getPublicElectionSummary,
} from '../lib/electionVoterApi';
import {
  ELECTION_STATUS_LABELS,
  type CandidateTallyItem,
  type ElectionCandidate,
  type PublicElectionResultsResponse,
  type PublicElectionSummaryResponse,
  type RaceResultOutcome,
} from '../types/elections';

const OUTCOME_BADGE_MAP: Record<
  RaceResultOutcome,
  { label: string; className: string }
> = {
  elected: {
    label: 'Elected ✓',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  not_carried: {
    label: 'Not Carried',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  tied: {
    label: 'Tied · Runoff Required',
    className: 'bg-amber-50 text-amber-900 border-amber-200',
  },
  no_quorum: {
    label: 'No Quorum',
    className: 'bg-slate-100 text-slate-700 border-slate-300',
  },
};

function getInitials(name: string): string {
  const cleaned = name
    .replace(/^(Mr\.?|Ms\.?|Mrs\.?|Dr\.?|Hon\.?|Prof\.?)\s+/i, '')
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'SL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function normalizeReceiptInput(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleaned) return '';
  const body = cleaned.startsWith('SLA') ? cleaned.slice(3) : cleaned;
  if (body.length === 8) {
    return `SLA-${body.slice(0, 4)}-${body.slice(4)}`;
  }
  return raw.trim().toUpperCase();
}

function safePercent(count: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((count / total) * 10000) / 100;
}

interface ResultPortraitProps {
  name: string;
  photoUrl?: string | null;
}

const ResultPortrait: React.FC<ResultPortraitProps> = ({ name, photoUrl }) => {
  const [failed, setFailed] = useState(false);

  if (photoUrl && !failed) {
    return (
      <img
        src={photoUrl}
        alt={name}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl object-cover object-top border border-slate-200 bg-slate-100 shrink-0"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl bg-primary-50 border border-primary-200 text-primary-700 font-heading font-bold text-sm sm:text-base flex items-center justify-center shrink-0"
    >
      {getInitials(name)}
    </div>
  );
};

const ElectionResultsPage: React.FC = () => {
  const { slug } = useParams<{ slug?: string }>();

  const [summary, setSummary] = useState<PublicElectionSummaryResponse | null>(null);
  const [resultsData, setResultsData] = useState<PublicElectionResultsResponse | null>(null);
  const [selectedRound, setSelectedRound] = useState<number | undefined>(undefined);

  const [isLoading, setIsLoading] = useState(true);
  const [isSwitchingRound, setIsSwitchingRound] = useState(false);
  const [isUnpublished, setIsUnpublished] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Interactive receipt verifier
  const [receiptQuery, setReceiptQuery] = useState('');
  const [showAllReceipts, setShowAllReceipts] = useState(false);

  const loadResults = useCallback(
    async (
      roundOverride?: number,
      options: { switching?: boolean; electionSlug?: string } = {}
    ) => {
      if (options.switching) {
        setIsSwitchingRound(true);
      } else {
        setIsLoading(true);
      }
      setErrorMsg(null);

      const targetSlug = slug || options.electionSlug;

      try {
        // Query public_results FIRST so a slugless load prioritizes the latest published
        // election rather than being masked by a newer draft election.
        try {
          const res = await getPublicElectionResults({
            ...(targetSlug ? { slug: targetSlug } : {}),
            ...(roundOverride !== undefined ? { roundNumber: roundOverride } : {}),
          });
          setResultsData(res);
          setSelectedRound(res.roundSummary.round_number);
          setIsUnpublished(false);

          // Non-blocking summary fetch scoped to the exact published election slug
          // for candidate portraits & nominator/seconder fallback metadata.
          if (!options.switching) {
            try {
              const summaryRes = await getPublicElectionSummary(res.election.slug);
              setSummary(summaryRes);
            } catch {
              // Enrichment is optional; keep certified results displayed cleanly
            }
          }
          return;
        } catch (err) {
          if (err instanceof ElectionApiError && (err.status === 404 || err.status === 403)) {
            const summaryRes = await getPublicElectionSummary(slug);
            setSummary(summaryRes);
            setResultsData(null);
            setIsUnpublished(Boolean(summaryRes.election));
            return;
          }
          throw err;
        }
      } catch (err) {
        if (err instanceof ElectionApiError) {
          setErrorMsg(err.message);
        } else {
          setErrorMsg('Unable to load official election results. Please try again.');
        }
      } finally {
        setIsLoading(false);
        setIsSwitchingRound(false);
      }
    },
    [slug]
  );

  useEffect(() => {
    setReceiptQuery('');
    setShowAllReceipts(false);
    void loadResults();
  }, [loadResults]);

  // Build candidate metadata lookup from summary.races as fallback enrichment
  const candidateLookup = useMemo(() => {
    const map = new Map<string, ElectionCandidate>();
    if (!summary?.races) return map;
    for (const race of summary.races) {
      for (const candidate of race.candidates) {
        map.set(candidate.id, candidate);
      }
    }
    return map;
  }, [summary]);

  const sortedReceipts = useMemo(() => {
    if (!resultsData?.publishedReceipts) return [];
    return [...resultsData.publishedReceipts].sort((a, b) => a.localeCompare(b));
  }, [resultsData]);

  const receiptVerification = useMemo(() => {
    const trimmed = receiptQuery.trim();
    if (!trimmed) return null;
    const normalized = normalizeReceiptInput(trimmed);
    const index = sortedReceipts.findIndex(
      (code) => code.toUpperCase() === normalized.toUpperCase()
    );
    return {
      normalized,
      matched: index !== -1,
      position: index + 1,
      readyToFlagMiss: trimmed.replace(/[^A-Za-z0-9]/g, '').length >= 8,
    };
  }, [receiptQuery, sortedReceipts]);

  const orderedResults = useMemo(() => {
    if (!resultsData?.results) return [];
    return [...resultsData.results].sort((a, b) => a.display_order - b.display_order);
  }, [resultsData]);

  const sortedAppointments = useMemo(() => {
    const list = resultsData?.election.other_appointments ?? summary?.election?.other_appointments ?? [];
    return [...list].sort((a, b) => a.order - b.order);
  }, [resultsData, summary]);

  const election = resultsData?.election ?? summary?.election ?? null;
  const serverTimeIso = resultsData?.serverTime ?? summary?.serverTime ?? null;
  const resolvedSlug = slug || election?.slug;
  const portalHref = resolvedSlug ? `/vote/${resolvedSlug}` : '/vote';
  const observerHref = resolvedSlug ? `/vote/observer/${resolvedSlug}` : '/vote/observer';

  const enrichTallyCandidate = (item: CandidateTallyItem) => {
    const fallback = candidateLookup.get(item.candidate_id);
    return {
      photoUrl: item.photo_url ?? fallback?.photo_url ?? null,
      nominatedBy: item.nominated_by ?? fallback?.nominated_by ?? null,
      secondedBy: item.seconded_by ?? fallback?.seconded_by ?? null,
    };
  };

  return (
    <VotingShell
      election={election}
      slug={slug}
      serverTimeIso={serverTimeIso}
      activeNav="results"
      maxWidthClass="max-w-4xl"
    >
      {isLoading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3 shadow-sm">
          <Loader2 className="w-8 h-8 animate-spin text-primary-600 mx-auto" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-600">
            Loading Official Certified Results...
          </p>
        </div>
      ) : errorMsg ? (
        <div className="bg-white rounded-2xl border border-rose-200 p-6 sm:p-8 text-center space-y-4 shadow-sm">
          <AlertTriangle className="w-10 h-10 text-rose-600 mx-auto" aria-hidden="true" />
          <div>
            <h2 className="text-lg font-heading font-bold text-slate-900">
              Unable to Load Results
            </h2>
            <p className="text-sm text-slate-600 mt-1">{errorMsg}</p>
          </div>
          <button
            type="button"
            onClick={() => loadResults(selectedRound)}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      ) : !election ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3 shadow-sm">
          <Award className="w-10 h-10 text-slate-400 mx-auto" aria-hidden="true" />
          <h2 className="text-xl font-heading font-bold text-slate-900">
            No Election Record Found
          </h2>
          <p className="text-sm text-slate-600">
            No official election results record is available at this address.
          </p>
        </div>
      ) : isUnpublished || !resultsData ? (
        /* Unpublished Results Clean Status Card */
        <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-10 text-center space-y-5 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-primary-50 text-primary-600 flex items-center justify-center mx-auto border border-primary-100">
            <Clock className="w-7 h-7" aria-hidden="true" />
          </div>

          <div className="max-w-lg mx-auto space-y-2">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-primary-600">
              {election.title} · {ELECTION_STATUS_LABELS[election.status]}
            </p>
            <h2 className="text-xl sm:text-2xl font-heading font-bold text-slate-900">
              Results Awaiting Official Publication
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Official certified results have not yet been published by the Electoral Committee.
              Under SLA electoral governance, two independent Electoral Officers must close voting,
              unseal and verify ballot box reconciliation, and publish the official certificate.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Link
              to={observerHref}
              className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold shadow-sm"
            >
              <Eye className="w-4 h-4" aria-hidden="true" />
              <span>Open Live Observer Monitor</span>
            </Link>
            <Link
              to={portalHref}
              className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
            >
              <Vote className="w-4 h-4 text-primary-600" aria-hidden="true" />
              <span>Delegate Portal</span>
            </Link>
            <button
              type="button"
              onClick={() => loadResults()}
              className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>Check Again</span>
            </button>
          </div>
        </div>
      ) : (
        /* ================================================================ */
        /* OFFICIAL PUBLISHED RESULTS CERTIFICATE                           */
        /* ================================================================ */
        <div className="space-y-6 election-print-certificate">
          {/* Round Selector Tabs (if Round 2+ runoff occurred) */}
          {resultsData.allPublishedRounds.length > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 no-print">
              <div
                role="tablist"
                aria-label="Published election rounds"
                className="inline-flex items-center gap-1.5 bg-white border border-slate-200 p-1 rounded-xl shadow-sm"
              >
                {[...resultsData.allPublishedRounds]
                  .sort((a, b) => a - b)
                  .map((roundNum) => {
                    const isActive = resultsData.roundSummary.round_number === roundNum;
                    return (
                      <button
                        key={roundNum}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        disabled={isSwitchingRound}
                        onClick={() =>
                          loadResults(roundNum, {
                            switching: true,
                            electionSlug: resultsData.election.slug,
                          })
                        }
                        className={`px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                          isActive
                            ? 'bg-primary-600 text-white shadow-sm'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                        }`}
                      >
                        {roundNum === 1 ? 'Round 1 (Main Ballot)' : `Round ${roundNum} (Runoff)`}
                      </button>
                    );
                  })}
              </div>

              {isSwitchingRound && (
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  Loading round...
                </span>
              )}
            </div>
          )}

          {/* Official Certificate Header Banner */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden election-print-card">
            <div className="bg-slate-900 text-white px-5 sm:px-7 py-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="bg-white rounded-full p-1 shrink-0">
                    <Logo size={52} />
                  </div>
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-primary-300">
                      Sierra Leone Swimming, Diving &amp; Water Polo Association
                    </p>
                    <h2 className="text-xl sm:text-2xl font-heading font-bold text-white mt-0.5">
                      Official Certified Election Results
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-300 mt-0.5">
                      {resultsData.election.title} ·{' '}
                      {resultsData.roundSummary.round_number === 1
                        ? 'Round 1'
                        : `Round ${resultsData.roundSummary.round_number} Tie-Breaker Runoff`}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => window.print()}
                  className="no-print self-start sm:self-center min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-900 text-xs sm:text-sm font-bold transition-colors shadow-sm shrink-0"
                >
                  <Printer className="w-4 h-4 text-primary-600" aria-hidden="true" />
                  <span>Print / Save Official PDF</span>
                </button>
              </div>
            </div>

            {/* Certification & Publication Dual-Control Metadata */}
            <div className="px-5 sm:px-7 py-4 bg-slate-50 border-b border-slate-200 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="flex items-start gap-2.5">
                <FileCheck2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-bold uppercase tracking-wider text-slate-500">
                    Unsealed &amp; Certified (2-of-3 Electoral Officers)
                  </p>
                  <p className="text-slate-900 font-semibold mt-0.5">
                    {formatDateTime(resultsData.roundSummary.certified_at)}
                  </p>
                  <p className="text-slate-600 mt-0.5">
                    Certified by:{' '}
                    <span className="font-semibold text-slate-800">
                      {resultsData.roundSummary.certified_by_1_name || 'Electoral Officer 1'}
                    </span>{' '}
                    &amp;{' '}
                    <span className="font-semibold text-slate-800">
                      {resultsData.roundSummary.certified_by_2_name || 'Electoral Officer 2'}
                    </span>
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-primary-600 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-bold uppercase tracking-wider text-slate-500">
                    Authorized for Public Release
                  </p>
                  <p className="text-slate-900 font-semibold mt-0.5">
                    {formatDateTime(resultsData.roundSummary.published_at)}
                  </p>
                  <p className="text-slate-600 mt-0.5">
                    Published by:{' '}
                    <span className="font-semibold text-slate-800">
                      {resultsData.roundSummary.published_by_1_name || 'Electoral Officer 1'}
                    </span>{' '}
                    &amp;{' '}
                    <span className="font-semibold text-slate-800">
                      {resultsData.roundSummary.published_by_2_name || 'Electoral Officer 2'}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* Ballot Box Integrity & Quorum Reconciliation Banner */}
            <div className="p-5 sm:px-7 sm:py-5 space-y-4">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Eligible Members
                  </p>
                  <p className="text-2xl font-heading font-bold text-slate-900 mt-1 tabular-nums">
                    {resultsData.roundSummary.total_eligible_count}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Accredited (2/2)
                  </p>
                  <p className="text-2xl font-heading font-bold text-primary-700 mt-1 tabular-nums">
                    {resultsData.roundSummary.accredited_count}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="flex items-center justify-between gap-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Quorum ({resultsData.election.quorum_percentage}%)
                    </p>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        resultsData.roundSummary.quorum_met
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border-rose-200'
                      }`}
                    >
                      {resultsData.roundSummary.quorum_met ? 'Met ✓' : 'Not Met'}
                    </span>
                  </div>
                  <p className="text-2xl font-heading font-bold text-slate-900 mt-1 tabular-nums">
                    {resultsData.roundSummary.quorum_required}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Ballots Cast
                  </p>
                  <p className="text-2xl font-heading font-bold text-emerald-700 mt-1 tabular-nums">
                    {resultsData.roundSummary.ballots_cast_count}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                    {safePercent(
                      resultsData.roundSummary.ballots_cast_count,
                      resultsData.roundSummary.total_eligible_count
                    )}
                    % of eligible
                  </p>
                </div>
              </div>

              {/* Mathematical Reconciliation Seal */}
              <div
                className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm ${
                  resultsData.roundSummary.integrity_verified
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-amber-50 border-amber-200 text-amber-950'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2
                    className={`w-4 h-4 shrink-0 ${
                      resultsData.roundSummary.integrity_verified
                        ? 'text-emerald-600'
                        : 'text-amber-600'
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {resultsData.roundSummary.integrity_verified
                      ? `Ballot Box Integrity Reconciled: Turnout (${resultsData.roundSummary.ballots_cast_count}) === Published Receipts (${sortedReceipts.length}) === Per-Position Ballots ✓`
                      : 'Integrity verification status pending review'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* ============================================================== */}
          {/* PER-POSITION CERTIFIED RESULT CARDS                            */}
          {/* ============================================================== */}
          <div className="space-y-4">
            <h3 className="text-base sm:text-lg font-heading font-bold text-slate-900 px-1">
              Certified Outcomes by Position ({orderedResults.length})
            </h3>

            {orderedResults.map((raceResult, idx) => {
              const outcomeMeta = OUTCOME_BADGE_MAP[raceResult.outcome];
              const abstainPct = safePercent(
                raceResult.abstain_count,
                raceResult.total_ballots
              );
              const winnerSet = new Set<string>(raceResult.winner_candidate_ids ?? []);
              if (raceResult.winner_candidate_id) {
                winnerSet.add(raceResult.winner_candidate_id);
              }
              const tiedSet = new Set<string>(raceResult.tied_candidate_ids ?? []);

              return (
                <article
                  key={raceResult.id}
                  className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden election-print-card"
                >
                  <div className="px-5 sm:px-6 py-4 bg-slate-50/80 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-primary-700">
                          Position {idx + 1}
                        </span>
                        <span className="text-xs text-slate-400">·</span>
                        <span className="text-xs font-medium text-slate-500">
                          {raceResult.ballot_mode === 'unopposed'
                            ? 'Unopposed (For / Against / Abstain)'
                            : raceResult.seats_to_fill > 1
                            ? `Contested (${raceResult.seats_to_fill} Seats)`
                            : 'Contested'}
                        </span>
                      </div>
                      <h4 className="text-lg sm:text-xl font-heading font-bold text-slate-900 mt-0.5">
                        {raceResult.position_title}
                      </h4>
                    </div>

                    <span
                      className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-bold border ${outcomeMeta.className}`}
                    >
                      {outcomeMeta.label}
                    </span>
                  </div>

                  <div className="p-5 sm:p-6 space-y-4">
                    {raceResult.ballot_mode === 'unopposed' ? (
                      (() => {
                        const nominee = raceResult.candidate_tallies[0];
                        const enriched = nominee ? enrichTallyCandidate(nominee) : null;
                        const votesFor = nominee?.votes_for ?? nominee?.votes ?? 0;
                        const votesAgainst = nominee?.votes_against ?? 0;
                        const pctFor =
                          nominee?.percentage_for ??
                          safePercent(votesFor, raceResult.total_ballots);
                        const pctAgainst =
                          nominee?.percentage_against ??
                          safePercent(votesAgainst, raceResult.total_ballots);

                        return (
                          <div className="space-y-4">
                            {nominee && (
                              <div className="flex items-start gap-3.5">
                                <ResultPortrait
                                  name={nominee.full_name}
                                  photoUrl={enriched?.photoUrl}
                                />
                                <div className="min-w-0">
                                  <p className="text-base sm:text-lg font-bold text-slate-900">
                                    {nominee.full_name}
                                  </p>
                                  {(enriched?.nominatedBy || enriched?.secondedBy) && (
                                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                                      {enriched.nominatedBy && (
                                        <span>Nominated by {enriched.nominatedBy}</span>
                                      )}
                                      {enriched.nominatedBy && enriched.secondedBy && (
                                        <span className="mx-1.5 text-slate-400">·</span>
                                      )}
                                      {enriched.secondedBy && (
                                        <span>Seconded by {enriched.secondedBy}</span>
                                      )}
                                    </p>
                                  )}
                                </div>
                              </div>
                            )}

                            {/* For / Against / Abstain Bars */}
                            <div className="space-y-3 pt-1">
                              {/* FOR */}
                              <div>
                                <div className="flex items-center justify-between text-xs sm:text-sm mb-1">
                                  <span className="font-semibold text-emerald-800">For</span>
                                  <span className="font-bold text-slate-900 tabular-nums">
                                    {votesFor} vote{votesFor === 1 ? '' : 's'}{' '}
                                    <span className="text-slate-500 font-medium">
                                      ({pctFor.toFixed(1)}%)
                                    </span>
                                  </span>
                                </div>
                                <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
                                  <div
                                    className="h-full bg-emerald-600 rounded-full"
                                    style={{ width: `${Math.min(100, pctFor)}%` }}
                                  />
                                </div>
                              </div>

                              {/* AGAINST */}
                              <div>
                                <div className="flex items-center justify-between text-xs sm:text-sm mb-1">
                                  <span className="font-semibold text-rose-800">Against</span>
                                  <span className="font-bold text-slate-900 tabular-nums">
                                    {votesAgainst} vote{votesAgainst === 1 ? '' : 's'}{' '}
                                    <span className="text-slate-500 font-medium">
                                      ({pctAgainst.toFixed(1)}%)
                                    </span>
                                  </span>
                                </div>
                                <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
                                  <div
                                    className="h-full bg-rose-500 rounded-full"
                                    style={{ width: `${Math.min(100, pctAgainst)}%` }}
                                  />
                                </div>
                              </div>

                              {/* ABSTAIN */}
                              <div>
                                <div className="flex items-center justify-between text-xs sm:text-sm mb-1">
                                  <span className="font-semibold text-slate-600">Abstain</span>
                                  <span className="font-bold text-slate-800 tabular-nums">
                                    {raceResult.abstain_count} vote
                                    {raceResult.abstain_count === 1 ? '' : 's'}{' '}
                                    <span className="text-slate-500 font-medium">
                                      ({abstainPct.toFixed(1)}%)
                                    </span>
                                  </span>
                                </div>
                                <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                                  <div
                                    className="h-full bg-slate-400 rounded-full"
                                    style={{ width: `${Math.min(100, abstainPct)}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })()
                    ) : (
                      /* CONTESTED CANDIDATE TALLIES */
                      <div className="space-y-4">
                        {raceResult.candidate_tallies.map((tally) => {
                          const enriched = enrichTallyCandidate(tally);
                          const isWinner =
                            raceResult.outcome !== 'no_quorum' &&
                            winnerSet.has(tally.candidate_id);
                          const isTied = tiedSet.has(tally.candidate_id);
                          const pct =
                            typeof tally.percentage === 'number'
                              ? tally.percentage
                              : safePercent(tally.votes, raceResult.total_ballots);

                          return (
                            <div
                              key={tally.candidate_id}
                              className={`rounded-xl border p-3.5 space-y-2.5 ${
                                isWinner
                                  ? 'border-emerald-200 bg-emerald-50/40'
                                  : isTied
                                  ? 'border-amber-200 bg-amber-50/40'
                                  : 'border-slate-200 bg-white'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex items-start gap-3 min-w-0">
                                  <ResultPortrait
                                    name={tally.full_name}
                                    photoUrl={enriched.photoUrl}
                                  />
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <p className="text-sm sm:text-base font-bold text-slate-900">
                                        {tally.full_name}
                                      </p>
                                      {isWinner && (
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                          Elected
                                        </span>
                                      )}
                                      {isTied && (
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                                          Tied
                                        </span>
                                      )}
                                    </div>
                                    {(enriched.nominatedBy || enriched.secondedBy) && (
                                      <p className="text-xs text-slate-600 mt-0.5">
                                        {enriched.nominatedBy && (
                                          <span>Nominated by {enriched.nominatedBy}</span>
                                        )}
                                        {enriched.nominatedBy && enriched.secondedBy && (
                                          <span className="mx-1 text-slate-400">·</span>
                                        )}
                                        {enriched.secondedBy && (
                                          <span>Seconded by {enriched.secondedBy}</span>
                                        )}
                                      </p>
                                    )}
                                  </div>
                                </div>

                                <div className="text-right shrink-0 tabular-nums">
                                  <p className="text-base font-bold text-slate-900">
                                    {tally.votes}
                                  </p>
                                  <p className="text-xs text-slate-500">{pct.toFixed(1)}%</p>
                                </div>
                              </div>

                              <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    isWinner
                                      ? 'bg-emerald-600'
                                      : isTied
                                      ? 'bg-amber-500'
                                      : 'bg-primary-600'
                                  }`}
                                  style={{ width: `${Math.min(100, pct)}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}

                        {/* Abstentions Row */}
                        <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs sm:text-sm text-slate-600">
                          <span className="font-medium">Abstentions</span>
                          <span className="font-semibold text-slate-800 tabular-nums">
                            {raceResult.abstain_count} ({abstainPct.toFixed(1)}%)
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
                      <span>Total Ballots Counted: {raceResult.total_ballots}</span>
                      <span>Certified {formatDateTime(raceResult.certified_at)}</span>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {/* ============================================================== */}
          {/* INTERACTIVE RECEIPT CODE VERIFIER                              */}
          {/* ============================================================== */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-4 election-print-card">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-primary-50 text-primary-600 flex items-center justify-center shrink-0 border border-primary-100">
                <Search className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-base sm:text-lg font-heading font-bold text-slate-900">
                  Public Ballot Receipt Verifier
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
                  Enter your one-time <span className="font-mono font-semibold">SLA-XXXX-XXXX</span>{' '}
                  receipt code to confirm your anonymous ballot is included in the certified Round{' '}
                  {resultsData.roundSummary.round_number} ballot box.
                </p>
              </div>
            </div>

            <div className="no-print space-y-3">
              <div className="relative">
                <Search
                  className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={receiptQuery}
                  onChange={(e) => setReceiptQuery(e.target.value)}
                  placeholder="Enter receipt code, e.g. SLA-7K9P-4M2X"
                  aria-label="Verify ballot receipt code"
                  spellCheck={false}
                  autoCapitalize="characters"
                  className="w-full min-h-[46px] pl-10 pr-24 py-2.5 rounded-xl border border-slate-300 text-sm sm:text-base font-mono uppercase tracking-wider text-slate-900 placeholder:font-sans placeholder:tracking-normal placeholder:text-slate-400 focus:outline-none focus:border-primary-600 focus:ring-4 focus:ring-primary-50"
                />
                {receiptQuery && (
                  <button
                    type="button"
                    onClick={() => setReceiptQuery('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-500 hover:text-slate-800 px-2 py-1"
                  >
                    Clear
                  </button>
                )}
              </div>

              {receiptVerification && (
                <div
                  role="status"
                  className={`rounded-xl border p-3.5 flex items-start gap-2.5 text-xs sm:text-sm ${
                    receiptVerification.matched
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                      : receiptVerification.readyToFlagMiss
                      ? 'bg-rose-50 border-rose-200 text-rose-950'
                      : 'bg-slate-50 border-slate-200 text-slate-600'
                  }`}
                >
                  {receiptVerification.matched ? (
                    <>
                      <CheckCircle2
                        className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <div>
                        <p className="font-bold">
                          Verified ✓ — Receipt{' '}
                          <span className="font-mono">{receiptVerification.normalized}</span> is
                          present in the certified Round {resultsData.roundSummary.round_number}{' '}
                          ballot box.
                        </p>
                        <p className="text-xs text-emerald-800 mt-0.5">
                          Listed alphabetically at entry #{receiptVerification.position} of{' '}
                          {sortedReceipts.length}.
                        </p>
                      </div>
                    </>
                  ) : receiptVerification.readyToFlagMiss ? (
                    <>
                      <XCircle
                        className="w-5 h-5 text-rose-600 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <div>
                        <p className="font-bold">
                          Receipt{' '}
                          <span className="font-mono">{receiptVerification.normalized}</span> was
                          not found in Round {resultsData.roundSummary.round_number}.
                        </p>
                        <p className="text-xs text-rose-800 mt-0.5">
                          Double-check the characters (zero/O and one/I are never used) or switch
                          election rounds above if applicable.
                        </p>
                      </div>
                    </>
                  ) : (
                    <span>Type your complete SLA-XXXX-XXXX receipt code to check inclusion.</span>
                  )}
                </div>
              )}
            </div>

            {/* Expandable Alphabetical Published Receipts List */}
            <div className="pt-1 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowAllReceipts((prev) => !prev)}
                aria-expanded={showAllReceipts}
                className="no-print inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-primary-700 hover:text-primary-800"
              >
                <span>
                  {showAllReceipts
                    ? 'Hide Complete Certified Receipt List'
                    : `View All ${sortedReceipts.length} Alphabetically Sorted Receipts`}
                </span>
                <ChevronDown
                  className={`w-4 h-4 transition-transform ${showAllReceipts ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>

              {showAllReceipts && (
                <div className="mt-3 rounded-xl bg-slate-50 border border-slate-200 p-4">
                  {sortedReceipts.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No ballot receipts were recorded in this round.
                    </p>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                      {sortedReceipts.map((code) => {
                        const isMatch =
                          receiptVerification?.matched &&
                          receiptVerification.normalized.toUpperCase() === code.toUpperCase();
                        return (
                          <div
                            key={code}
                            className={`px-2.5 py-1.5 rounded-lg font-mono text-xs text-center border ${
                              isMatch
                                ? 'bg-emerald-100 border-emerald-400 text-emerald-950 font-bold'
                                : 'bg-white border-slate-200 text-slate-800'
                            }`}
                          >
                            {code}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* ============================================================== */}
          {/* INFORMATIONAL OTHER CONGRESS APPOINTMENTS CARD                 */}
          {/* ============================================================== */}
          {sortedAppointments.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-3 election-print-card">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                    <Users className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div>
                    <h3 className="text-base sm:text-lg font-heading font-bold text-slate-900">
                      Other Congress Appointments
                    </h3>
                    <p className="text-xs text-slate-500">
                      Recorded for Elective General Assembly reference (non-ballot statutory
                      appointments).
                    </p>
                  </div>
                </div>
              </div>

              <ol className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {sortedAppointments.map((item) => (
                  <li
                    key={`${item.order}-${item.title}`}
                    className="px-4 py-3 bg-slate-50/50 flex items-baseline gap-3 text-sm"
                  >
                    <span className="font-mono font-bold text-xs text-primary-700 w-5 shrink-0">
                      {item.order}.
                    </span>
                    <div>
                      <span className="font-semibold text-slate-900">{item.title}</span>
                      {item.note && (
                        <p className="text-xs text-slate-600 mt-0.5">{item.note}</p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </VotingShell>
  );
};

export default ElectionResultsPage;
