import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  Lock,
  ShieldCheck,
  Trophy,
  User,
} from 'lucide-react';
import AdminBadge from '../AdminBadge';
import AdminEmptyState from '../AdminEmptyState';
import {
  formatDateTimeUtc,
  getOutcomeBadgeMeta,
  type ElectionConsoleWorkspace,
} from './electionUiHelpers';

interface CertifiedResultsTabProps {
  workspace: ElectionConsoleWorkspace;
}

const CertifiedResultsTab: React.FC<CertifiedResultsTabProps> = ({ workspace }) => {
  const election = workspace.activeElection;

  const sortedSummaries = useMemo(
    () => [...workspace.roundSummaries].sort((a, b) => b.round_number - a.round_number),
    [workspace.roundSummaries]
  );

  const [selectedRound, setSelectedRound] = useState<number>(
    sortedSummaries[0]?.round_number ?? 1
  );

  useEffect(() => {
    if (
      sortedSummaries.length > 0 &&
      !sortedSummaries.some((s) => s.round_number === selectedRound)
    ) {
      setSelectedRound(sortedSummaries[0].round_number);
    }
  }, [sortedSummaries, selectedRound]);

  const activeSummary = useMemo(
    () => sortedSummaries.find((s) => s.round_number === selectedRound) ?? null,
    [sortedSummaries, selectedRound]
  );

  const roundResults = useMemo(() => {
    if (!activeSummary) return [];
    return workspace.results
      .filter((r) => r.round_number === activeSummary.round_number)
      .sort((a, b) => a.display_order - b.display_order);
  }, [workspace.results, activeSummary]);

  if (!election) return null;

  if (sortedSummaries.length === 0 || !activeSummary) {
    return (
      <AdminEmptyState
        icon={Lock}
        title="Ballot Results Not Yet Certified"
        description="Vote tallies remain mathematically sealed until 2-of-3 Electoral Officers close voting and execute Unseal & Certify Results in the Committee Controls tab."
      />
    );
  }

  const isPublished = Boolean(activeSummary.published_at);

  return (
    <div className="space-y-6">
      {/* Round Selector + Publication Status Banner */}
      <div
        className={`admin-card p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 ${
          isPublished
            ? 'border-accent-200 bg-gradient-to-r from-accent-50/70 via-white to-white'
            : 'border-primary-200 bg-gradient-to-r from-primary-50/70 via-white to-white'
        }`}
      >
        <div className="flex items-start gap-3.5">
          <div
            className={`w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 ${
              isPublished
                ? 'bg-accent-100 text-accent-700 border border-accent-200'
                : 'bg-primary-100 text-primary-700 border border-primary-200'
            }`}
          >
            {isPublished ? <Award size={22} /> : <ClipboardCheck size={22} />}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 font-heading">
                {isPublished
                  ? `Round ${activeSummary.round_number} Official Certified Results (Published)`
                  : `Round ${activeSummary.round_number} Certified Results — Internal Preview`}
              </h2>
              <AdminBadge variant={isPublished ? 'success' : 'warning'} size="sm">
                {isPublished ? 'Publicly Published' : 'Not Yet Published'}
              </AdminBadge>
            </div>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              {isPublished ? (
                <>
                  Published on <strong>{formatDateTimeUtc(activeSummary.published_at)}</strong> by{' '}
                  <strong>{activeSummary.published_by_1_name || 'Officer 1'}</strong> &amp;{' '}
                  <strong>{activeSummary.published_by_2_name || 'Officer 2'}</strong>.
                </>
              ) : (
                <>
                  Certified internally on{' '}
                  <strong>{formatDateTimeUtc(activeSummary.certified_at)}</strong>. Confirm{' '}
                  <strong>Publish Official Results</strong> (2-of-3) in Committee Controls to release on{' '}
                  <code className="font-mono">/vote/results/{election.slug}</code>.
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 flex-shrink-0">
          {sortedSummaries.length > 1 && (
            <select
              value={selectedRound}
              onChange={(e) => setSelectedRound(Number(e.target.value))}
              aria-label="Select certified round"
              className="admin-select text-xs py-2 w-auto min-w-[130px]"
            >
              {sortedSummaries.map((s) => (
                <option key={s.id} value={s.round_number}>
                  Round {s.round_number} {s.published_at ? '(Published)' : '(Preview)'}
                </option>
              ))}
            </select>
          )}
          <a
            href={`/vote/results/${election.slug}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50 shadow-2xs"
          >
            <span>Open Public Results Page</span>
            <ExternalLink size={13} />
          </a>
        </div>
      </div>

      {/* Reconciliation & Governance Verification Card */}
      <div className="admin-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <ShieldCheck size={16} className="text-accent-600" />
            <h3 className="text-sm font-bold text-slate-900 font-heading">
              Reconciliation &amp; Certification Summary
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <AdminBadge
              variant={activeSummary.integrity_verified ? 'success' : 'danger'}
              size="sm"
            >
              {activeSummary.integrity_verified
                ? 'Turnout = Receipts = Ballots Verified'
                : 'Integrity Check Warning'}
            </AdminBadge>
            <AdminBadge variant={activeSummary.quorum_met ? 'success' : 'danger'} size="sm">
              {activeSummary.quorum_met ? 'Quorum Met' : 'Quorum Not Met'}
            </AdminBadge>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Eligible Members
            </p>
            <p className="text-xl font-bold text-slate-900 font-heading mt-0.5">
              {activeSummary.total_eligible_count}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Accredited (2/2)
            </p>
            <p className="text-xl font-bold text-slate-900 font-heading mt-0.5">
              {activeSummary.accredited_count}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Quorum Required
            </p>
            <p className="text-xl font-bold text-slate-900 font-heading mt-0.5">
              {activeSummary.quorum_required}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Ballots Cast
            </p>
            <p className="text-xl font-bold text-primary-700 font-heading mt-0.5">
              {activeSummary.ballots_cast_count}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 col-span-2 sm:col-span-1">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Verified Receipts
            </p>
            <p className="text-xl font-bold text-accent-700 font-heading mt-0.5">
              {activeSummary.ballots_cast_count}
            </p>
          </div>
        </div>

        <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-5 gap-y-1 pt-1">
          <span>
            <strong className="text-slate-800">Certified By (2-of-3):</strong>{' '}
            {activeSummary.certified_by_1_name || 'Officer 1'} &amp;{' '}
            {activeSummary.certified_by_2_name || 'Officer 2'}
          </span>
          <span>
            <strong className="text-slate-800">Certified At:</strong>{' '}
            {formatDateTimeUtc(activeSummary.certified_at)}
          </span>
        </div>
      </div>

      {/* Per-Position Tallies */}
      <div className="space-y-4">
        {roundResults.map((result, idx) => {
          const outcomeMeta = getOutcomeBadgeMeta(result.outcome);
          const abstainPct =
            result.total_ballots > 0
              ? Math.round((result.abstain_count / result.total_ballots) * 1000) / 10
              : 0;
          const winnerIds = new Set(
            result.winner_candidate_ids?.length > 0
              ? result.winner_candidate_ids
              : result.winner_candidate_id
                ? [result.winner_candidate_id]
                : []
          );
          const tiedIds = new Set(result.tied_candidate_ids ?? []);

          return (
            <div key={result.id} className="admin-card overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200/80 bg-slate-50/60 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="w-7 h-7 rounded-lg bg-slate-900 text-white text-xs font-bold flex items-center justify-center">
                    #{idx + 1}
                  </span>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 font-heading">
                      {result.position_title}
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      {result.ballot_mode === 'unopposed'
                        ? 'Unopposed Confirmation (For / Against / Abstain)'
                        : `Contested Race · ${result.seats_to_fill} Seat(s)`}{' '}
                      · {result.total_ballots} Total Ballot(s)
                    </p>
                  </div>
                </div>
                <AdminBadge variant={outcomeMeta.variant} size="sm">
                  {outcomeMeta.label}
                </AdminBadge>
              </div>

              <div className="p-5 space-y-4">
                {result.ballot_mode === 'unopposed' && result.candidate_tallies[0] ? (
                  (() => {
                    const nominee = result.candidate_tallies[0];
                    const votesFor = nominee.votes_for ?? nominee.votes ?? 0;
                    const votesAgainst = nominee.votes_against ?? 0;
                    const pctFor =
                      nominee.percentage_for ??
                      (result.total_ballots > 0
                        ? Math.round((votesFor / result.total_ballots) * 1000) / 10
                        : 0);
                    const pctAgainst =
                      nominee.percentage_against ??
                      (result.total_ballots > 0
                        ? Math.round((votesAgainst / result.total_ballots) * 1000) / 10
                        : 0);

                    return (
                      <div className="space-y-4">
                        <div className="flex items-center gap-3.5">
                          {nominee.photo_url ? (
                            <img
                              src={nominee.photo_url}
                              alt={nominee.full_name}
                              className="w-12 h-12 rounded-xl object-cover border border-slate-200 flex-shrink-0"
                            />
                          ) : (
                            <div className="w-12 h-12 rounded-xl bg-primary-50 border border-primary-100 text-primary-600 flex items-center justify-center flex-shrink-0">
                              <User size={20} />
                            </div>
                          )}
                          <div>
                            <div className="flex items-center gap-2">
                              <p className="text-sm font-bold text-slate-900">{nominee.full_name}</p>
                              {result.outcome === 'elected' && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-accent-700">
                                  <Trophy size={12} /> Elected
                                </span>
                              )}
                            </div>
                            {(nominee.nominated_by || nominee.seconded_by) && (
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                {nominee.nominated_by && `Nominated by ${nominee.nominated_by}`}
                                {nominee.nominated_by && nominee.seconded_by && ' · '}
                                {nominee.seconded_by && `Seconded by ${nominee.seconded_by}`}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div className="p-3 rounded-xl bg-accent-50/60 border border-accent-200/80 space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-bold text-accent-800">For</span>
                              <span className="font-bold text-accent-900">
                                {votesFor} ({pctFor}%)
                              </span>
                            </div>
                            <div className="h-2 bg-white rounded-full overflow-hidden">
                              <div
                                style={{ width: `${Math.min(100, pctFor)}%` }}
                                className="h-full bg-accent-600 rounded-full"
                              />
                            </div>
                          </div>

                          <div className="p-3 rounded-xl bg-rose-50/60 border border-rose-200/80 space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-bold text-rose-800">Against</span>
                              <span className="font-bold text-rose-900">
                                {votesAgainst} ({pctAgainst}%)
                              </span>
                            </div>
                            <div className="h-2 bg-white rounded-full overflow-hidden">
                              <div
                                style={{ width: `${Math.min(100, pctAgainst)}%` }}
                                className="h-full bg-rose-500 rounded-full"
                              />
                            </div>
                          </div>

                          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-bold text-slate-700">Abstain</span>
                              <span className="font-bold text-slate-800">
                                {result.abstain_count} ({abstainPct}%)
                              </span>
                            </div>
                            <div className="h-2 bg-white rounded-full overflow-hidden">
                              <div
                                style={{ width: `${Math.min(100, abstainPct)}%` }}
                                className="h-full bg-slate-400 rounded-full"
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  <div className="space-y-3">
                    {[...result.candidate_tallies]
                      .sort((a, b) => b.votes - a.votes)
                      .map((cand) => {
                        const isWinner = winnerIds.has(cand.candidate_id);
                        const isTied = tiedIds.has(cand.candidate_id);
                        return (
                          <div
                            key={cand.candidate_id}
                            className={`p-3.5 rounded-xl border space-y-2 ${
                              isWinner
                                ? 'bg-accent-50/50 border-accent-200'
                                : isTied
                                  ? 'bg-amber-50/50 border-amber-200'
                                  : 'bg-white border-slate-200/80'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex items-center gap-2.5 min-w-0">
                                {cand.photo_url ? (
                                  <img
                                    src={cand.photo_url}
                                    alt={cand.full_name}
                                    className="w-9 h-9 rounded-lg object-cover border border-slate-200 flex-shrink-0"
                                  />
                                ) : (
                                  <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-500 flex items-center justify-center flex-shrink-0">
                                    <User size={16} />
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-xs font-bold text-slate-900 truncate">
                                      {cand.full_name}
                                    </span>
                                    {isWinner && (
                                      <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-accent-700 bg-accent-100 px-1.5 py-0.5 rounded-full">
                                        <CheckCircle2 size={10} /> Winner
                                      </span>
                                    )}
                                    {isTied && (
                                      <span className="text-[10px] font-bold text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded-full">
                                        Tied
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                              <span className="text-xs font-bold text-slate-900 whitespace-nowrap">
                                {cand.votes} vote{cand.votes === 1 ? '' : 's'} ({cand.percentage}%)
                              </span>
                            </div>
                            <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                              <div
                                style={{ width: `${Math.min(100, cand.percentage)}%` }}
                                className={`h-full rounded-full ${
                                  isWinner
                                    ? 'bg-accent-600'
                                    : isTied
                                      ? 'bg-amber-500'
                                      : 'bg-primary-600'
                                }`}
                              />
                            </div>
                          </div>
                        );
                      })}

                    <div className="flex items-center justify-between px-3.5 py-2 rounded-lg bg-slate-50 border border-slate-200/70 text-xs text-slate-600">
                      <span className="font-semibold">Abstentions</span>
                      <span className="font-bold text-slate-800">
                        {result.abstain_count} ({abstainPct}%)
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Other Congress Appointments */}
      {election.other_appointments && election.other_appointments.length > 0 && (
        <div className="admin-card p-5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
            Other Congress Appointments
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {election.other_appointments.map((item) => (
              <div
                key={`${item.order}-${item.title}`}
                className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs"
              >
                <span className="font-bold text-primary-700 mr-1">{item.order}.</span>
                <span className="font-semibold text-slate-800">{item.title}</span>
                {item.note && <p className="text-[11px] text-slate-500 mt-0.5">{item.note}</p>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default CertifiedResultsTab;
