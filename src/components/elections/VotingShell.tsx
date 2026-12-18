import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  Award,
  Clock,
  Eye,
  LogOut,
  ShieldCheck,
  Vote,
} from 'lucide-react';
import Logo from '../ui/Logo';
import {
  ELECTION_STATUS_LABELS,
  type ElectionStatus,
  type PublicElectionInfo,
} from '../../types/elections';

export interface VotingShellProps {
  election?: PublicElectionInfo | null;
  slug?: string;
  serverTimeIso?: string | null;
  activeNav: 'portal' | 'observer' | 'results';
  delegateName?: string | null;
  organizationName?: string | null;
  onSignOut?: () => void;
  isSigningOut?: boolean;
  onCountdownElapsed?: () => void;
  maxWidthClass?: string;
  children: React.ReactNode;
}

const STATUS_BADGE_STYLES: Record<
  ElectionStatus,
  { bg: string; text: string; dot: string; border: string }
> = {
  draft: {
    bg: 'bg-slate-100',
    text: 'text-slate-700',
    dot: 'bg-slate-400',
    border: 'border-slate-200',
  },
  registration_open: {
    bg: 'bg-primary-50',
    text: 'text-primary-700',
    dot: 'bg-primary-600',
    border: 'border-primary-200',
  },
  roll_frozen: {
    bg: 'bg-amber-50',
    text: 'text-amber-800',
    dot: 'bg-amber-500',
    border: 'border-amber-200',
  },
  voting_open: {
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    dot: 'bg-emerald-500',
    border: 'border-emerald-200',
  },
  voting_closed: {
    bg: 'bg-slate-100',
    text: 'text-slate-800',
    dot: 'bg-slate-600',
    border: 'border-slate-300',
  },
  certified: {
    bg: 'bg-emerald-50',
    text: 'text-emerald-900',
    dot: 'bg-emerald-600',
    border: 'border-emerald-300',
  },
};

function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (days > 0) {
    return `${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;
  }
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

const VotingShell: React.FC<VotingShellProps> = ({
  election,
  slug,
  serverTimeIso,
  activeNav,
  delegateName,
  organizationName,
  onSignOut,
  isSigningOut = false,
  onCountdownElapsed,
  maxWidthClass = 'max-w-3xl',
  children,
}) => {
  // Compute clock skew offset against server time so device clock drift never breaks countdowns
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(() => {
    if (!serverTimeIso) return 0;
    const parsed = Date.parse(serverTimeIso);
    return Number.isNaN(parsed) ? 0 : parsed - Date.now();
  });

  useEffect(() => {
    if (!serverTimeIso) return;
    const parsed = Date.parse(serverTimeIso);
    if (!Number.isNaN(parsed)) {
      setClockOffsetMs(parsed - Date.now());
    }
  }, [serverTimeIso]);

  const countdownTarget = useMemo(() => {
    if (!election) return null;
    if (election.status === 'voting_open' && election.voting_ends_at) {
      const targetMs = Date.parse(election.voting_ends_at);
      if (!Number.isNaN(targetMs)) {
        return { label: 'Voting closes in', elapsedLabel: 'Voting window elapsed', targetMs };
      }
    }
    if (election.status === 'roll_frozen' && election.voting_opens_at) {
      const targetMs = Date.parse(election.voting_opens_at);
      if (!Number.isNaN(targetMs)) {
        return { label: 'Voting opens in', elapsedLabel: 'Awaiting committee opening', targetMs };
      }
    }
    return null;
  }, [election]);

  const [nowServerMs, setNowServerMs] = useState<number>(() => Date.now() + clockOffsetMs);
  const elapsedTriggeredRef = useRef<string | null>(null);

  useEffect(() => {
    setNowServerMs(Date.now() + clockOffsetMs);
    if (!countdownTarget) return;

    const interval = window.setInterval(() => {
      setNowServerMs(Date.now() + clockOffsetMs);
    }, 1000);

    return () => window.clearInterval(interval);
  }, [clockOffsetMs, countdownTarget]);

  const remainingMs = countdownTarget ? countdownTarget.targetMs - nowServerMs : null;

  useEffect(() => {
    if (!countdownTarget || remainingMs === null || !onCountdownElapsed) return;
    const targetKey = `${election?.id ?? ''}:${election?.status ?? ''}:${countdownTarget.targetMs}`;
    if (remainingMs <= 0 && elapsedTriggeredRef.current !== targetKey) {
      elapsedTriggeredRef.current = targetKey;
      onCountdownElapsed();
    }
  }, [countdownTarget, remainingMs, onCountdownElapsed, election?.id, election?.status]);

  const resolvedSlug = slug || election?.slug;
  const portalHref = resolvedSlug ? `/vote/${resolvedSlug}` : '/vote';
  const observerHref = resolvedSlug ? `/vote/observer/${resolvedSlug}` : '/vote/observer';
  const resultsHref = resolvedSlug ? `/vote/results/${resolvedSlug}` : '/vote/results';

  const statusStyle = election ? STATUS_BADGE_STYLES[election.status] : null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Official Utility Bar */}
      <div className="bg-slate-900 text-slate-200 border-b border-slate-800 no-print">
        <div className={`${maxWidthClass} mx-auto px-4 sm:px-6 h-10 flex items-center justify-between gap-3 text-xs`}>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-slate-300 hover:text-white transition-colors font-medium"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Back to SLA Website</span>
          </Link>

          <div className="flex items-center gap-3">
            <span className="hidden sm:inline-flex items-center gap-1.5 text-slate-400">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              <span>Secret Ballot · End-to-End Audited</span>
            </span>
            {onSignOut && (
              <button
                type="button"
                onClick={onSignOut}
                disabled={isSigningOut}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-100 font-medium transition-colors disabled:opacity-60"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isSigningOut ? 'Signing out...' : 'Sign Out'}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Election Masthead */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30 no-print">
        <div className={`${maxWidthClass} mx-auto px-4 sm:px-6 py-3.5`}>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <Link to={portalHref} className="shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 rounded-full">
                <Logo size={42} />
              </Link>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-primary-600 leading-tight">
                  Sierra Leone Aquatics · Elections
                </p>
                <h1 className="text-base sm:text-lg font-heading font-bold text-slate-900 truncate leading-snug">
                  {election?.title || 'Elective General Assembly'}
                </h1>
              </div>
            </div>

            {election && statusStyle && (
              <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                {election.current_round > 1 && (
                  <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-900 border border-amber-200">
                    Round {election.current_round} Runoff
                  </span>
                )}
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${statusStyle.bg} ${statusStyle.text} ${statusStyle.border}`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${statusStyle.dot} ${
                      election.status === 'voting_open' ? 'animate-pulse' : ''
                    }`}
                    aria-hidden="true"
                  />
                  {ELECTION_STATUS_LABELS[election.status]}
                </span>
              </div>
            )}
          </div>

          {/* Server-Synced Countdown + Signed-In Identity Strip */}
          {(countdownTarget || delegateName) && (
            <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
              {countdownTarget && remainingMs !== null ? (
                <div
                  className={`inline-flex items-center gap-1.5 font-medium px-2.5 py-1 rounded-md border ${
                    remainingMs > 0
                      ? 'bg-primary-50/70 border-primary-100 text-primary-800'
                      : 'bg-amber-50 border-amber-200 text-amber-800'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  {remainingMs > 0 ? (
                    <>
                      <span>{countdownTarget.label}:</span>
                      <span className="font-mono font-bold tabular-nums tracking-tight">
                        {formatCountdown(remainingMs)}
                      </span>
                    </>
                  ) : (
                    <span>{countdownTarget.elapsedLabel}</span>
                  )}
                </div>
              ) : (
                <div />
              )}

              {delegateName && (
                <div className="text-slate-600 truncate max-w-full">
                  <span className="text-slate-400 mr-1">Delegate:</span>
                  <span className="font-semibold text-slate-900">{delegateName}</span>
                  {organizationName && (
                    <span className="text-slate-500"> · {organizationName}</span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Quick Section Navigation */}
          <nav
            aria-label="Election portal navigation"
            className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-0.5 -mx-1 px-1"
          >
            <Link
              to={portalHref}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                activeNav === 'portal'
                  ? 'bg-primary-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <Vote className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Delegate Portal</span>
            </Link>
            <Link
              to={observerHref}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                activeNav === 'observer'
                  ? 'bg-primary-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <Eye className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Observer Monitor</span>
            </Link>
            <Link
              to={resultsHref}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                activeNav === 'results'
                  ? 'bg-primary-600 text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <Award className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Official Results</span>
            </Link>
          </nav>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 w-full">
        <div className={`${maxWidthClass} mx-auto px-4 sm:px-6 py-6 sm:py-8`}>
          {children}
        </div>
      </main>

      {/* Minimal Official Footer */}
      <footer className="border-t border-slate-200 bg-white mt-auto no-print">
        <div className={`${maxWidthClass} mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500`}>
          <p>
            Sierra Leone Swimming, Diving &amp; Water Polo Association (SLSDWA) · Electoral Committee
          </p>
          <p className="text-slate-400">
            Constitutional Secret Ballot (Art. 14a–b)
          </p>
        </div>
      </footer>
    </div>
  );
};

export default VotingShell;
