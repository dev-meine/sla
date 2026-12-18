import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Award,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  Loader2,
  Lock,
  MinusCircle,
  Printer,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import {
  ElectionApiError,
  castDelegateBallot,
} from '../../lib/electionVoterApi';
import type {
  BallotRaceItem,
  BallotSelectionInput,
  CastBallotResponse,
  ElectionCandidate,
  PublicElectionInfo,
} from '../../types/elections';

export interface BallotWizardProps {
  election: PublicElectionInfo;
  slug?: string;
  roundNumber: number;
  races: BallotRaceItem[];
  delegateName: string;
  organizationName: string;
  onBallotRecorded?: (result: CastBallotResponse) => void;
  onFinishReceipt?: () => void;
}

type DraftRaceSelection =
  | { kind: 'abstain' }
  | { kind: 'unopposed'; choice: 'for' | 'against'; candidateId: string }
  | { kind: 'contested'; candidateIds: string[] };

type DraftSelectionMap = Record<string, DraftRaceSelection>;

function getDraftStorageKey(electionId: string, roundNumber: number): string {
  return `sla_ballot_draft:${electionId}:${roundNumber}`;
}

function clearDraftStorage(electionId: string, roundNumber: number): void {
  try {
    window.sessionStorage.removeItem(getDraftStorageKey(electionId, roundNumber));
  } catch {
    // Ignore storage errors
  }
}

function loadDraftSelections(
  electionId: string,
  roundNumber: number,
  races: BallotRaceItem[]
): DraftSelectionMap {
  try {
    const raw = window.sessionStorage.getItem(getDraftStorageKey(electionId, roundNumber));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};

    const raceMap = new Map(races.map((r) => [r.race_id, r]));
    const sanitized: DraftSelectionMap = {};

    for (const [raceId, value] of Object.entries(parsed)) {
      const race = raceMap.get(raceId);
      if (!race || !value || typeof value !== 'object') continue;
      const entry = value as Record<string, unknown>;
      const eligibleIds = new Set(race.candidates.map((c) => c.id));

      if (entry.kind === 'abstain' && race.allow_abstain) {
        sanitized[raceId] = { kind: 'abstain' };
      } else if (
        entry.kind === 'unopposed' &&
        race.ballot_mode === 'unopposed' &&
        (entry.choice === 'for' || entry.choice === 'against') &&
        typeof entry.candidateId === 'string' &&
        eligibleIds.has(entry.candidateId)
      ) {
        sanitized[raceId] = {
          kind: 'unopposed',
          choice: entry.choice,
          candidateId: entry.candidateId,
        };
      } else if (
        entry.kind === 'contested' &&
        race.ballot_mode === 'contested' &&
        Array.isArray(entry.candidateIds)
      ) {
        const validIds = Array.from(
          new Set(
            entry.candidateIds.filter(
              (id): id is string => typeof id === 'string' && eligibleIds.has(id)
            )
          )
        ).slice(0, race.seats_to_fill);

        if (validIds.length > 0) {
          sanitized[raceId] = { kind: 'contested', candidateIds: validIds };
        }
      }
    }

    return sanitized;
  } catch {
    return {};
  }
}

function getInitials(name: string): string {
  const cleaned = name
    .replace(/^(Mr\.?|Ms\.?|Mrs\.?|Dr\.?|Hon\.?|Prof\.?)\s+/i, '')
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'SL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function isRaceSelectionValid(race: BallotRaceItem, sel?: DraftRaceSelection): boolean {
  if (!sel) return false;
  if (sel.kind === 'abstain') return race.allow_abstain;
  if (race.ballot_mode === 'unopposed') {
    return sel.kind === 'unopposed' && Boolean(sel.candidateId);
  }
  return (
    sel.kind === 'contested' &&
    sel.candidateIds.length >= 1 &&
    sel.candidateIds.length <= race.seats_to_fill
  );
}

interface CandidateAvatarProps {
  candidate: ElectionCandidate;
  sizeClass?: string;
}

const CandidateAvatar: React.FC<CandidateAvatarProps> = ({
  candidate,
  sizeClass = 'w-16 h-16 sm:w-20 sm:h-20',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (candidate.photo_url && !imgFailed) {
    return (
      <img
        src={candidate.photo_url}
        alt={candidate.full_name}
        loading="lazy"
        decoding="async"
        onError={() => setImgFailed(true)}
        className={`${sizeClass} rounded-2xl object-cover object-top border border-slate-200 bg-slate-100 shrink-0`}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${sizeClass} rounded-2xl bg-primary-50 border border-primary-200 text-primary-700 font-heading font-bold text-lg sm:text-xl flex items-center justify-center shrink-0`}
    >
      {getInitials(candidate.full_name)}
    </div>
  );
};

const BallotWizard: React.FC<BallotWizardProps> = ({
  election,
  slug,
  roundNumber,
  races,
  delegateName,
  organizationName,
  onBallotRecorded,
  onFinishReceipt,
}) => {
  const orderedRaces = useMemo(
    () => [...races].sort((a, b) => a.display_order - b.display_order),
    [races]
  );

  const [selections, setSelections] = useState<DraftSelectionMap>(() =>
    loadDraftSelections(election.id, roundNumber, orderedRaces)
  );
  const [currentStep, setCurrentStep] = useState<number>(0);
  const [returnToReview, setReturnToReview] = useState(false);
  const [attested, setAttested] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [receiptResult, setReceiptResult] = useState<CastBallotResponse | null>(null);
  const [copiedReceipt, setCopiedReceipt] = useState(false);

  // Persist draft selections in sessionStorage until submission or logout
  useEffect(() => {
    if (receiptResult) return;
    try {
      window.sessionStorage.setItem(
        getDraftStorageKey(election.id, roundNumber),
        JSON.stringify(selections)
      );
    } catch {
      // Ignore storage quota exceptions
    }
  }, [selections, election.id, roundNumber, receiptResult]);

  // Smooth scroll to top of ballot card when navigating steps
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [currentStep, receiptResult]);

  const totalPositions = orderedRaces.length;
  const isReviewStep = currentStep >= totalPositions;
  const activeRace = !isReviewStep ? orderedRaces[currentStep] : null;

  const answeredCount = useMemo(
    () => orderedRaces.filter((race) => isRaceSelectionValid(race, selections[race.race_id])).length,
    [orderedRaces, selections]
  );
  const allPositionsAnswered = totalPositions > 0 && answeredCount === totalPositions;

  const resolvedSlug = slug || election.slug;
  const observerHref = resolvedSlug ? `/vote/observer/${resolvedSlug}` : '/vote/observer';
  const resultsHref = resolvedSlug ? `/vote/results/${resolvedSlug}` : '/vote/results';

  const setUnopposedChoice = (
    race: BallotRaceItem,
    choice: 'for' | 'against' | 'abstain'
  ) => {
    setSubmitError(null);
    if (choice === 'abstain') {
      setSelections((prev) => ({
        ...prev,
        [race.race_id]: { kind: 'abstain' },
      }));
      return;
    }
    const nominee = race.candidates[0];
    if (!nominee) return;
    setSelections((prev) => ({
      ...prev,
      [race.race_id]: {
        kind: 'unopposed',
        choice,
        candidateId: nominee.id,
      },
    }));
  };

  const toggleContestedCandidate = (race: BallotRaceItem, candidateId: string) => {
    setSubmitError(null);
    setSelections((prev) => {
      const existing = prev[race.race_id];
      if (race.seats_to_fill === 1) {
        return {
          ...prev,
          [race.race_id]: {
            kind: 'contested',
            candidateIds: [candidateId],
          },
        };
      }

      const currentIds = existing?.kind === 'contested' ? existing.candidateIds : [];
      if (currentIds.includes(candidateId)) {
        const nextIds = currentIds.filter((id) => id !== candidateId);
        if (nextIds.length === 0) {
          const clone = { ...prev };
          delete clone[race.race_id];
          return clone;
        }
        return {
          ...prev,
          [race.race_id]: { kind: 'contested', candidateIds: nextIds },
        };
      }

      if (currentIds.length >= race.seats_to_fill) {
        return prev;
      }

      return {
        ...prev,
        [race.race_id]: {
          kind: 'contested',
          candidateIds: [...currentIds, candidateId],
        },
      };
    });
  };

  const selectContestedAbstain = (race: BallotRaceItem) => {
    setSubmitError(null);
    setSelections((prev) => ({
      ...prev,
      [race.race_id]: { kind: 'abstain' },
    }));
  };

  const handleNext = () => {
    if (returnToReview && allPositionsAnswered) {
      setReturnToReview(false);
      setCurrentStep(totalPositions);
      return;
    }
    if (currentStep < totalPositions) {
      setCurrentStep((prev) => prev + 1);
    }
  };

  const handlePrevious = () => {
    setReturnToReview(false);
    if (currentStep > 0) {
      setCurrentStep((prev) => prev - 1);
    }
  };

  const handleJumpToEdit = (raceIndex: number) => {
    setReturnToReview(true);
    setCurrentStep(raceIndex);
  };

  const handleCastBallot = async () => {
    if (!allPositionsAnswered || !attested || isSubmitting) return;
    setSubmitError(null);
    setIsSubmitting(true);

    try {
      const payloadSelections: BallotSelectionInput[] = orderedRaces.map((race) => {
        const sel = selections[race.race_id];
        if (!sel || sel.kind === 'abstain') {
          return {
            race_id: race.race_id,
            ballot_choice: 'abstain',
          };
        }
        if (sel.kind === 'unopposed') {
          return {
            race_id: race.race_id,
            ballot_choice: sel.choice,
            candidate_id: sel.candidateId,
          };
        }
        return race.seats_to_fill === 1
          ? {
              race_id: race.race_id,
              ballot_choice: 'candidate',
              candidate_id: sel.candidateIds[0],
              candidate_ids: sel.candidateIds,
            }
          : {
              race_id: race.race_id,
              ballot_choice: 'candidate',
              candidate_ids: sel.candidateIds,
            };
      });

      const response = await castDelegateBallot({ selections: payloadSelections });
      clearDraftStorage(election.id, roundNumber);
      setReceiptResult(response);
      onBallotRecorded?.(response);
    } catch (err) {
      if (err instanceof ElectionApiError) {
        setSubmitError(err.message);
      } else if (err instanceof Error && err.message) {
        setSubmitError(err.message);
      } else {
        setSubmitError(
          'Unable to submit your ballot due to a network interruption. Your selections are preserved — please retry.'
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopyReceipt = async () => {
    if (!receiptResult?.receiptCode) return;
    const code = receiptResult.receiptCode;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = code;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedReceipt(true);
      window.setTimeout(() => setCopiedReceipt(false), 3000);
    } catch {
      setCopiedReceipt(false);
    }
  };

  // ============================================================================
  // RECEIPT CONFIRMATION SCREEN (Post-Submission)
  // ============================================================================
  if (receiptResult) {
    const isFreshReceipt = Boolean(receiptResult.receiptCode) && !receiptResult.alreadyVoted;

    return (
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden election-print-certificate">
        <div className="bg-emerald-600 text-white px-5 sm:px-6 py-5">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-full bg-white/15 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-6 h-6 text-white" aria-hidden="true" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-100">
                {election.title} · Round {receiptResult.roundNumber}
              </p>
              <h2 className="text-xl sm:text-2xl font-heading font-bold text-white mt-0.5">
                {receiptResult.alreadyVoted
                  ? 'Ballot Already Recorded'
                  : 'Official Ballot Sealed & Recorded'}
              </h2>
            </div>
          </div>
        </div>

        <div className="p-5 sm:p-6 space-y-6">
          {isFreshReceipt && receiptResult.receiptCode ? (
            <>
              <div className="rounded-2xl bg-slate-50 border-2 border-slate-200 p-5 sm:p-6 text-center space-y-3">
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                  One-Time Anonymous Ballot Receipt Code
                </p>
                <p
                  className="text-2xl sm:text-4xl font-mono font-bold tracking-[0.16em] text-slate-900 select-all"
                  data-testid="ballot-receipt-code"
                >
                  {receiptResult.receiptCode}
                </p>
                <p className="text-xs text-slate-500">
                  Issued to accredited delegate <span className="font-semibold text-slate-700">{delegateName}</span>{' '}
                  ({organizationName}) · {new Date().toLocaleString()}
                </p>

                <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5 no-print">
                  <button
                    type="button"
                    onClick={handleCopyReceipt}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors shadow-sm"
                  >
                    {copiedReceipt ? (
                      <>
                        <Check className="w-4 h-4" aria-hidden="true" />
                        <span>Copied to Clipboard</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" aria-hidden="true" />
                        <span>Copy Receipt Code</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold transition-colors"
                  >
                    <Printer className="w-4 h-4" aria-hidden="true" />
                    <span>Print / Save Receipt</span>
                  </button>
                </div>
              </div>

              <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 flex items-start gap-3 text-xs sm:text-sm text-amber-950">
                <Lock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1.5 leading-relaxed">
                  <p className="font-semibold">
                    Save or screenshot this receipt code now — it is shown once only.
                  </p>
                  <p className="text-amber-900">
                    To protect the constitutional secret ballot (Art. 14a–b), this receipt code is
                    not stored against your name or linked to how you voted, and cannot be retrieved
                    again once you leave this page. When official results are published, enter this
                    code on the <span className="font-semibold">Official Results</span> page to
                    independently confirm your ballot was counted in the certified box.
                  </p>
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-xl bg-primary-50 border border-primary-200 p-5 space-y-2 text-sm text-primary-950">
              <p className="font-semibold text-base">
                Your ballot for Round {receiptResult.roundNumber} was already recorded safely.
              </p>
              <p className="text-primary-900 leading-relaxed">
                If your connection dropped right as you submitted, your original ballot succeeded and
                has been counted once. Because receipt codes are unlinkable to voter accounts for
                ballot secrecy, a previously issued receipt code cannot be re-displayed on retry.
              </p>
            </div>
          )}

          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 no-print">
            <div className="flex flex-wrap items-center gap-2.5">
              <Link
                to={observerHref}
                className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs sm:text-sm font-semibold transition-colors"
              >
                <Eye className="w-4 h-4 text-primary-600" aria-hidden="true" />
                <span>Live Observer Monitor</span>
              </Link>
              <Link
                to={resultsHref}
                className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs sm:text-sm font-semibold transition-colors"
              >
                <Award className="w-4 h-4 text-primary-600" aria-hidden="true" />
                <span>Official Results Page</span>
              </Link>
            </div>

            {onFinishReceipt && (
              <button
                type="button"
                onClick={onFinishReceipt}
                className="min-h-[44px] px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
              >
                Return to Portal Status
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (totalPositions === 0) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-slate-600">
        No active positions are available on the ballot for Round {roundNumber}.
      </div>
    );
  }

  const progressPercentage = Math.round(
    (Math.min(currentStep + (isReviewStep ? 0 : 1), totalPositions) / totalPositions) * 100
  );

  // ============================================================================
  // MAIN WIZARD SHELL (Positions 1..N + Final Review)
  // ============================================================================
  return (
    <div className="space-y-4">
      {/* Screen-reader live step announcement */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {isReviewStep
          ? `Final Review of your ballot. All ${totalPositions} positions ready for confirmation.`
          : `Position ${currentStep + 1} of ${totalPositions}: ${activeRace?.position_title ?? ''}`}
      </div>

      {/* Top Progress Bar Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm">
        <div className="flex items-center justify-between gap-2 text-xs sm:text-sm mb-2.5">
          <span className="font-bold text-primary-700">
            {isReviewStep
              ? 'Final Review & Confirmation'
              : `Position ${currentStep + 1} of ${totalPositions}`}
          </span>
          <span className="text-slate-500 font-medium tabular-nums">
            {answeredCount} of {totalPositions} completed
          </span>
        </div>

        <div
          className="w-full h-2 rounded-full bg-slate-100 overflow-hidden"
          role="progressbar"
          aria-valuenow={isReviewStep ? 100 : progressPercentage}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Ballot progress"
        >
          <div
            className="h-full bg-primary-600 rounded-full transition-all duration-300"
            style={{ width: `${isReviewStep ? 100 : progressPercentage}%` }}
          />
        </div>

        {/* Compact step pills for easy overview & navigation */}
        <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {orderedRaces.map((race, idx) => {
            const valid = isRaceSelectionValid(race, selections[race.race_id]);
            const isCurrent = !isReviewStep && currentStep === idx;
            const canJump = valid || idx <= currentStep || allPositionsAnswered;
            return (
              <button
                key={race.race_id}
                type="button"
                disabled={!canJump}
                onClick={() => {
                  setReturnToReview(false);
                  setCurrentStep(idx);
                }}
                title={`${idx + 1}. ${race.position_title}`}
                className={`h-7 min-w-[28px] px-2 rounded-md text-xs font-semibold transition-colors shrink-0 ${
                  isCurrent
                    ? 'bg-primary-600 text-white'
                    : valid
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                    : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                }`}
              >
                {valid && !isCurrent ? `${idx + 1} ✓` : idx + 1}
              </button>
            );
          })}
          <button
            type="button"
            disabled={!allPositionsAnswered}
            onClick={() => {
              setReturnToReview(false);
              setCurrentStep(totalPositions);
            }}
            className={`h-7 px-2.5 rounded-md text-xs font-semibold transition-colors shrink-0 ${
              isReviewStep
                ? 'bg-primary-600 text-white'
                : allPositionsAnswered
                ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                : 'bg-slate-50 text-slate-400 cursor-not-allowed'
            }`}
          >
            Review
          </button>
        </div>
      </div>

      {/* ==================================================================== */}
      {/* STEP BODY: INDIVIDUAL POSITION CARD                                  */}
      {/* ==================================================================== */}
      {!isReviewStep && activeRace && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 sm:px-6 py-4 border-b border-slate-100 bg-slate-50/70">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wider bg-primary-50 text-primary-700 border border-primary-100">
                {activeRace.ballot_mode === 'unopposed'
                  ? 'Unopposed Nominee'
                  : activeRace.seats_to_fill > 1
                  ? `Contested · Select up to ${activeRace.seats_to_fill}`
                  : 'Contested · Select 1 Candidate'}
              </span>

              {activeRace.ballot_mode === 'contested' && activeRace.seats_to_fill > 1 && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-900 text-white tabular-nums">
                  {selections[activeRace.race_id]?.kind === 'abstain'
                    ? 'Abstaining'
                    : `Selected ${
                        selections[activeRace.race_id]?.kind === 'contested'
                          ? (selections[activeRace.race_id] as { kind: 'contested'; candidateIds: string[] })
                              .candidateIds.length
                          : 0
                      } of ${activeRace.seats_to_fill}`}
                </span>
              )}
            </div>

            <h2 className="text-xl sm:text-2xl font-heading font-bold text-slate-900 mt-2">
              {activeRace.position_title}
            </h2>
            {activeRace.description && (
              <p className="text-xs sm:text-sm text-slate-600 mt-1">{activeRace.description}</p>
            )}
          </div>

          <div className="p-5 sm:p-6 space-y-5">
            {activeRace.ballot_mode === 'unopposed' ? (
              (() => {
                const nominee = activeRace.candidates[0];
                const currentSel = selections[activeRace.race_id];
                const chosenValue =
                  currentSel?.kind === 'abstain'
                    ? 'abstain'
                    : currentSel?.kind === 'unopposed'
                    ? currentSel.choice
                    : null;

                return (
                  <>
                    {nominee ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 flex items-start gap-4">
                        <CandidateAvatar candidate={nominee} />
                        <div className="min-w-0 flex-1">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-primary-600">
                            Official Secretariat Nominee
                          </p>
                          <h3 className="text-lg sm:text-xl font-heading font-bold text-slate-900 mt-0.5">
                            {nominee.full_name}
                          </h3>
                          {(nominee.nominated_by || nominee.seconded_by) && (
                            <p className="text-xs sm:text-sm text-slate-600 mt-1 leading-relaxed">
                              {nominee.nominated_by && (
                                <span>
                                  Nominated by{' '}
                                  <span className="font-semibold text-slate-800">
                                    {nominee.nominated_by}
                                  </span>
                                </span>
                              )}
                              {nominee.nominated_by && nominee.seconded_by && (
                                <span className="mx-1.5 text-slate-400">·</span>
                              )}
                              {nominee.seconded_by && (
                                <span>
                                  Seconded by{' '}
                                  <span className="font-semibold text-slate-800">
                                    {nominee.seconded_by}
                                  </span>
                                </span>
                              )}
                            </p>
                          )}
                          {nominee.bio && (
                            <p className="text-xs text-slate-600 mt-2 leading-relaxed">
                              {nominee.bio}
                            </p>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                        No nominee record found for this position.
                      </div>
                    )}

                    {/* Unopposed 3-Choice Accessible Radio Group */}
                    <div
                      role="radiogroup"
                      aria-label={`Vote for ${activeRace.position_title}`}
                      className="space-y-3"
                    >
                      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                        Select your vote for this position
                      </p>

                      {/* FOR */}
                      <button
                        type="button"
                        role="radio"
                        aria-checked={chosenValue === 'for'}
                        disabled={!nominee}
                        onClick={() => setUnopposedChoice(activeRace, 'for')}
                        className={`w-full min-h-[64px] p-4 rounded-xl border-2 text-left flex items-center justify-between gap-3 transition-all ${
                          chosenValue === 'for'
                            ? 'border-emerald-600 bg-emerald-50/70 ring-2 ring-emerald-100'
                            : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-3.5">
                          <div
                            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                              chosenValue === 'for'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            <ThumbsUp className="w-5 h-5" aria-hidden="true" />
                          </div>
                          <div>
                            <p className="text-base font-bold text-slate-900">For</p>
                            <p className="text-xs text-slate-600">
                              Vote in favour of electing {nominee?.full_name ?? 'this nominee'}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 ${
                            chosenValue === 'for'
                              ? 'border-emerald-600 bg-emerald-600 text-white'
                              : 'border-slate-300 bg-white'
                          }`}
                        >
                          {chosenValue === 'for' && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                        </span>
                      </button>

                      {/* AGAINST */}
                      <button
                        type="button"
                        role="radio"
                        aria-checked={chosenValue === 'against'}
                        disabled={!nominee}
                        onClick={() => setUnopposedChoice(activeRace, 'against')}
                        className={`w-full min-h-[64px] p-4 rounded-xl border-2 text-left flex items-center justify-between gap-3 transition-all ${
                          chosenValue === 'against'
                            ? 'border-rose-600 bg-rose-50/70 ring-2 ring-rose-100'
                            : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-3.5">
                          <div
                            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                              chosenValue === 'against'
                                ? 'bg-rose-600 text-white'
                                : 'bg-rose-50 text-rose-700'
                            }`}
                          >
                            <ThumbsDown className="w-5 h-5" aria-hidden="true" />
                          </div>
                          <div>
                            <p className="text-base font-bold text-slate-900">Against</p>
                            <p className="text-xs text-slate-600">
                              Vote against electing {nominee?.full_name ?? 'this nominee'}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 ${
                            chosenValue === 'against'
                              ? 'border-rose-600 bg-rose-600 text-white'
                              : 'border-slate-300 bg-white'
                          }`}
                        >
                          {chosenValue === 'against' && (
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                        </span>
                      </button>

                      {/* ABSTAIN */}
                      {activeRace.allow_abstain && (
                        <button
                          type="button"
                          role="radio"
                          aria-checked={chosenValue === 'abstain'}
                          onClick={() => setUnopposedChoice(activeRace, 'abstain')}
                          className={`w-full min-h-[64px] p-4 rounded-xl border-2 text-left flex items-center justify-between gap-3 transition-all ${
                            chosenValue === 'abstain'
                              ? 'border-slate-700 bg-slate-100 ring-2 ring-slate-200'
                              : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-3.5">
                            <div
                              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                                chosenValue === 'abstain'
                                  ? 'bg-slate-700 text-white'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              <MinusCircle className="w-5 h-5" aria-hidden="true" />
                            </div>
                            <div>
                              <p className="text-base font-bold text-slate-900">Abstain</p>
                              <p className="text-xs text-slate-600">
                                Record an official abstention for {activeRace.position_title}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 ${
                              chosenValue === 'abstain'
                                ? 'border-slate-700 bg-slate-700 text-white'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {chosenValue === 'abstain' && (
                              <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                          </span>
                        </button>
                      )}
                    </div>
                  </>
                );
              })()
            ) : (
              /* CONTESTED RACE (Single-Seat Radio or Multi-Seat Checkbox + Mutually Exclusive Abstain) */
              (() => {
                const currentSel = selections[activeRace.race_id];
                const isAbstaining = currentSel?.kind === 'abstain';
                const selectedIds =
                  currentSel?.kind === 'contested' ? currentSel.candidateIds : [];
                const isMultiSeat = activeRace.seats_to_fill > 1;
                const limitReached = isMultiSeat && selectedIds.length >= activeRace.seats_to_fill;

                return (
                  <div
                    role={isMultiSeat ? 'group' : 'radiogroup'}
                    aria-label={`Candidates for ${activeRace.position_title}`}
                    className="space-y-3"
                  >
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      {isMultiSeat
                        ? `Select between 1 and ${activeRace.seats_to_fill} candidates, or choose Abstain`
                        : 'Select 1 candidate, or choose Abstain'}
                    </p>

                    {activeRace.candidates.map((candidate) => {
                      const isSelected = selectedIds.includes(candidate.id);
                      const isDisabledByLimit = !isSelected && limitReached;

                      return (
                        <button
                          key={candidate.id}
                          type="button"
                          role={isMultiSeat ? 'checkbox' : 'radio'}
                          aria-checked={isSelected}
                          disabled={isDisabledByLimit}
                          onClick={() => toggleContestedCandidate(activeRace, candidate.id)}
                          className={`w-full min-h-[76px] p-4 rounded-xl border-2 text-left flex items-center justify-between gap-3.5 transition-all ${
                            isSelected
                              ? 'border-primary-600 bg-primary-50/60 ring-2 ring-primary-100'
                              : isDisabledByLimit
                              ? 'border-slate-200 bg-slate-50/70 opacity-60 cursor-not-allowed'
                              : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-start gap-3.5 min-w-0">
                            <CandidateAvatar candidate={candidate} sizeClass="w-14 h-14" />
                            <div className="min-w-0">
                              <p className="text-base font-bold text-slate-900 leading-snug">
                                {candidate.full_name}
                              </p>
                              {(candidate.nominated_by || candidate.seconded_by) && (
                                <p className="text-xs text-slate-600 mt-1">
                                  {candidate.nominated_by && (
                                    <span>Nominated by {candidate.nominated_by}</span>
                                  )}
                                  {candidate.nominated_by && candidate.seconded_by && (
                                    <span className="mx-1 text-slate-400">·</span>
                                  )}
                                  {candidate.seconded_by && (
                                    <span>Seconded by {candidate.seconded_by}</span>
                                  )}
                                </p>
                              )}
                              {candidate.bio && (
                                <p className="text-xs text-slate-500 mt-1 line-clamp-2">
                                  {candidate.bio}
                                </p>
                              )}
                            </div>
                          </div>

                          <span
                            className={`w-6 h-6 ${
                              isMultiSeat ? 'rounded-md' : 'rounded-full'
                            } border-2 flex items-center justify-center shrink-0 ${
                              isSelected
                                ? 'border-primary-600 bg-primary-600 text-white'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {isSelected && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                          </span>
                        </button>
                      );
                    })}

                    {activeRace.allow_abstain && (
                      <div className="pt-2 border-t border-slate-100">
                        <button
                          type="button"
                          role={isMultiSeat ? 'checkbox' : 'radio'}
                          aria-checked={isAbstaining}
                          onClick={() => selectContestedAbstain(activeRace)}
                          className={`w-full min-h-[60px] p-4 rounded-xl border-2 text-left flex items-center justify-between gap-3 transition-all ${
                            isAbstaining
                              ? 'border-slate-700 bg-slate-100 ring-2 ring-slate-200'
                              : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <div
                              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                                isAbstaining
                                  ? 'bg-slate-700 text-white'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              <MinusCircle className="w-5 h-5" aria-hidden="true" />
                            </div>
                            <div>
                              <p className="text-sm sm:text-base font-bold text-slate-900">
                                Abstain
                              </p>
                              <p className="text-xs text-slate-600">
                                Clears candidate selection and records an abstention
                              </p>
                            </div>
                          </div>

                          <span
                            className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 ${
                              isAbstaining
                                ? 'border-slate-700 bg-slate-700 text-white'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {isAbstaining && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()
            )}
          </div>

          {/* Step Navigation Footer */}
          <div className="px-5 sm:px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={handlePrevious}
              disabled={currentStep === 0}
              className="min-h-[46px] inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-sm font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              <span>Previous</span>
            </button>

            <button
              type="button"
              onClick={handleNext}
              disabled={!isRaceSelectionValid(activeRace, selections[activeRace.race_id])}
              className="min-h-[46px] inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors disabled:opacity-45 disabled:cursor-not-allowed shadow-sm"
            >
              <span>
                {returnToReview && allPositionsAnswered
                  ? 'Save & Return to Review'
                  : currentStep === totalPositions - 1
                  ? 'Review Ballot'
                  : 'Next Position'}
              </span>
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* FINAL REVIEW SCREEN                                                  */}
      {/* ==================================================================== */}
      {isReviewStep && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="bg-slate-900 text-white px-5 sm:px-6 py-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Final Verification · Round {roundNumber}
            </p>
            <h2 className="text-lg sm:text-xl font-heading font-bold text-white mt-0.5">
              Review Your Ballot Before Casting
            </h2>
            <p className="text-xs text-slate-300 mt-1">
              Verify every selection carefully. Tap Edit on any position to make changes before
              sealing your ballot.
            </p>
          </div>

          <div className="p-5 sm:p-6 space-y-5">
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {orderedRaces.map((race, idx) => {
                const sel = selections[race.race_id];
                const candMap = new Map(race.candidates.map((c) => [c.id, c]));

                let badgeLabel = 'Unanswered';
                let badgeClass = 'bg-rose-50 text-rose-700 border-rose-200';
                let detailText = '';

                if (sel?.kind === 'abstain') {
                  badgeLabel = 'Abstain';
                  badgeClass = 'bg-slate-100 text-slate-700 border-slate-200';
                } else if (sel?.kind === 'unopposed') {
                  const cand = candMap.get(sel.candidateId);
                  detailText = cand?.full_name ?? '';
                  if (sel.choice === 'for') {
                    badgeLabel = 'For';
                    badgeClass = 'bg-emerald-50 text-emerald-800 border-emerald-200';
                  } else {
                    badgeLabel = 'Against';
                    badgeClass = 'bg-rose-50 text-rose-800 border-rose-200';
                  }
                } else if (sel?.kind === 'contested') {
                  const chosenNames = sel.candidateIds
                    .map((id) => candMap.get(id)?.full_name)
                    .filter(Boolean)
                    .join(', ');
                  badgeLabel = chosenNames || 'Selected';
                  badgeClass = 'bg-primary-50 text-primary-800 border-primary-200';
                }

                return (
                  <li
                    key={race.race_id}
                    className="p-4 flex items-center justify-between gap-3 bg-white hover:bg-slate-50/70"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-400">
                        {idx + 1}. {race.position_title}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${badgeClass}`}
                        >
                          {badgeLabel}
                        </span>
                        {detailText && (
                          <span className="text-sm font-medium text-slate-800 truncate">
                            {detailText}
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleJumpToEdit(idx)}
                      disabled={isSubmitting}
                      className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors disabled:opacity-50"
                    >
                      <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Edit</span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {/* Secret Ballot Guarantee Box */}
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex items-start gap-3 text-xs text-slate-600 leading-relaxed">
              <ShieldCheck className="w-5 h-5 text-primary-600 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                <span className="font-semibold text-slate-900">Secret Ballot Protection:</span> Your
                attendance will be recorded on the official turnout roll, while your ballot choices
                are sealed separately with zero link to your identity.
              </p>
            </div>

            {/* Explicit Final Attestation Checkbox */}
            <label
              htmlFor="ballot-final-attestation"
              className="flex items-start gap-3 p-4 rounded-xl border-2 border-slate-200 hover:border-primary-300 bg-white cursor-pointer transition-colors"
            >
              <input
                id="ballot-final-attestation"
                type="checkbox"
                checked={attested}
                onChange={(e) => setAttested(e.target.checked)}
                disabled={isSubmitting}
                className="mt-0.5 h-5 w-5 rounded border-slate-300 text-primary-600 focus:ring-primary-600 shrink-0"
              />
              <span className="text-xs sm:text-sm font-medium text-slate-800 leading-relaxed">
                I understand my ballot is final, anonymous, and cannot be changed once submitted.
              </span>
            </label>

            {submitError && (
              <div
                role="alert"
                className="rounded-xl bg-rose-50 border border-rose-200 p-4 flex items-start gap-2.5 text-rose-900 text-xs sm:text-sm"
              >
                <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                <p className="font-medium">{submitError}</p>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={handlePrevious}
                disabled={isSubmitting}
                className="w-full sm:w-auto min-h-[48px] inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-sm font-semibold transition-colors disabled:opacity-50"
              >
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                <span>Back to Positions</span>
              </button>

              <button
                type="button"
                onClick={handleCastBallot}
                disabled={!allPositionsAnswered || !attested || isSubmitting}
                className="w-full sm:flex-1 min-h-[52px] inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm sm:text-base transition-colors disabled:opacity-45 disabled:cursor-not-allowed shadow-sm"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
                    <span>Sealing &amp; Casting Final Ballot...</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-4 h-4" aria-hidden="true" />
                    <span>Confirm &amp; Cast Final Ballot</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default BallotWizard;
