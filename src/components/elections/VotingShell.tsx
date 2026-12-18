import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Clock, LogOut } from 'lucide-react';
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
    text: 'text-slate-600',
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
    text: 'text-slate-700',
    dot: 'bg-slate-500',
    border: 'border-slate-200',
  },
  certified: {
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    dot: 'bg-emerald-600',
    border: 'border-emerald-200',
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
    return `${days}d ${pad(hours)}h ${pad(minutes)}m`;
  }
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

const VIEW_LABEL: Record<'portal' | 'observer' | 'results', string | null> = {
  portal: null,
  observer: 'Observer',
  results: 'Official Results',
};

const VotingShell: React.FC<VotingShellProps> = ({
  election,
  serverTimeIso,
  activeNav,
  onSignOut,
  isSigningOut = false,
  onCountdownElapsed,
  maxWidthClass = 'max-w-lg',
  children,
}) => {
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
        return { label: 'Closes in', elapsedLabel: 'Window elapsed', targetMs };
      }
    }
    if (election.status === 'roll_frozen' && election.voting_opens_at) {
      const targetMs = Date.parse(election.voting_opens_at);
      if (!Number.isNaN(targetMs)) {
        return { label: 'Opens in', elapsedLabel: 'Opening soon', targetMs };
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

  const statusStyle = election ? STATUS_BADGE_STYLES[election.status] : null;
  const viewTag = VIEW_LABEL[activeNav];

  return (
    <div className="min-h-screen bg-slate-50/70 text-slate-900 flex flex-col">
      {/* Minimal Single-Row Header */}
      <header className="bg-white/95 backdrop-blur-sm border-b border-slate-200/80 sticky top-0 z-30 no-print">
        <div
          className={`${maxWidthClass} mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              to="/"
              aria-label="Sierra Leone Aquatics Home"
              className="shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-600 rounded-full"
            >
              <Logo size={30} />
            </Link>
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-heading font-bold text-slate-900 truncate">
                Sierra Leone Aquatics
              </span>
              {viewTag && (
                <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 text-slate-600">
                  {viewTag}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {countdownTarget && remainingMs !== null && remainingMs > 0 && (
              <span className="hidden sm:inline-flex items-center gap-1 text-xs font-mono font-semibold text-primary-700 bg-primary-50 px-2 py-1 rounded-md tabular-nums">
                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                {formatCountdown(remainingMs)}
              </span>
            )}

            {election && statusStyle && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${statusStyle.bg} ${statusStyle.text} ${statusStyle.border}`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${statusStyle.dot} ${
                    election.status === 'voting_open' ? 'animate-pulse' : ''
                  }`}
                  aria-hidden="true"
                />
                {ELECTION_STATUS_LABELS[election.status]}
              </span>
            )}

            {onSignOut ? (
              <button
                type="button"
                onClick={onSignOut}
                disabled={isSigningOut}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">
                  {isSigningOut ? 'Signing out...' : 'Sign out'}
                </span>
              </button>
            ) : (
              <Link
                to="/"
                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Site</span>
              </Link>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full">
        <div className={`${maxWidthClass} mx-auto px-4 sm:px-6 py-8 sm:py-10`}>{children}</div>
      </main>

      {/* Subtle Single-Line Footer */}
      <footer className="py-5 text-center text-[11px] text-slate-400 no-print">
        Sierra Leone Aquatics · Secret Ballot
      </footer>
    </div>
  );
};

export default VotingShell;
