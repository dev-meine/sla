import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Award,
  Edit2,
  Loader2,
  Lock,
  Plus,
  SlidersHorizontal,
  Trash2,
  User,
  UserPlus,
  X,
} from 'lucide-react';
import AdminBadge from '../AdminBadge';
import AdminEmptyState from '../AdminEmptyState';
import ImageCropUpload from '../../ui/ImageCropUpload';
import ElectionDialog from './ElectionDialog';
import type { ElectionConsoleWorkspace } from './electionUiHelpers';
import { supabase } from '../../../lib/supabase';
import {
  deleteElectionCandidate,
  deleteElectionRace,
  reorderElectionRaces,
  updateElection,
  upsertElectionCandidate,
  upsertElectionRace,
} from '../../../lib/electionAdminApi';
import {
  ELECTION_STATUS_LABELS,
  type ElectionCandidate,
  type ElectionRaceWithCandidates,
  type OtherAppointmentItem,
} from '../../../types/elections';

interface ElectionSetupTabProps {
  workspace: ElectionConsoleWorkspace;
  isSuperAdmin: boolean;
  onRefresh: () => Promise<void>;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

const ElectionSetupTab: React.FC<ElectionSetupTabProps> = ({
  workspace,
  isSuperAdmin,
  onRefresh,
  onSuccess,
  onError,
}) => {
  const election = workspace.activeElection;
  const canEdit = Boolean(isSuperAdmin && election && election.status === 'draft');

  const sortedRaces = useMemo(
    () => [...workspace.races].sort((a, b) => a.display_order - b.display_order),
    [workspace.races]
  );

  // Race Modal State
  const [isRaceModalOpen, setIsRaceModalOpen] = useState(false);
  const [editingRace, setEditingRace] = useState<ElectionRaceWithCandidates | null>(null);
  const [raceTitle, setRaceTitle] = useState('');
  const [raceSeats, setRaceSeats] = useState(1);
  const [raceAllowAbstain, setRaceAllowAbstain] = useState(true);
  const [raceDescription, setRaceDescription] = useState('');
  const [raceError, setRaceError] = useState<string | null>(null);
  const [isSavingRace, setIsSavingRace] = useState(false);

  // Candidate Modal State
  const [candidateRace, setCandidateRace] = useState<ElectionRaceWithCandidates | null>(null);
  const [editingCandidate, setEditingCandidate] = useState<ElectionCandidate | null>(null);
  const [candName, setCandName] = useState('');
  const [candNominatedBy, setCandNominatedBy] = useState('');
  const [candSecondedBy, setCandSecondedBy] = useState('');
  const [candBio, setCandBio] = useState('');
  const [candPhotoUrl, setCandPhotoUrl] = useState<string | null>(null);
  const [candIsActive, setCandIsActive] = useState(true);
  const [isUploadingPortrait, setIsUploadingPortrait] = useState(false);
  const [candError, setCandError] = useState<string | null>(null);
  const [isSavingCand, setIsSavingCand] = useState(false);

  // Election Settings Modal State
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsTitle, setSettingsTitle] = useState('');
  const [settingsDescription, setSettingsDescription] = useState('');
  const [settingsQuorum, setSettingsQuorum] = useState(50);
  const [settingsAppointmentsText, setSettingsAppointmentsText] = useState('');
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  // Delete Confirmation State
  const [deleteRaceTarget, setDeleteRaceTarget] = useState<ElectionRaceWithCandidates | null>(null);
  const [deleteCandidateTarget, setDeleteCandidateTarget] = useState<{
    race: ElectionRaceWithCandidates;
    candidate: ElectionCandidate;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!election) return null;

  const openAddRaceModal = () => {
    setEditingRace(null);
    setRaceTitle('');
    setRaceSeats(1);
    setRaceAllowAbstain(true);
    setRaceDescription('');
    setRaceError(null);
    setIsRaceModalOpen(true);
  };

  const openEditRaceModal = (race: ElectionRaceWithCandidates) => {
    setEditingRace(race);
    setRaceTitle(race.position_title);
    setRaceSeats(race.seats_to_fill);
    setRaceAllowAbstain(race.allow_abstain);
    setRaceDescription(race.description ?? '');
    setRaceError(null);
    setIsRaceModalOpen(true);
  };

  const handleSaveRace = async (e: React.FormEvent) => {
    e.preventDefault();
    setRaceError(null);
    const trimmed = raceTitle.trim();
    if (trimmed.length < 2) {
      setRaceError('Position title must be at least 2 characters.');
      return;
    }
    if (raceSeats < 1 || raceSeats > 10) {
      setRaceError('Seats to fill must be between 1 and 10.');
      return;
    }

    setIsSavingRace(true);
    try {
      const nextOrder = editingRace
        ? editingRace.display_order
        : sortedRaces.length > 0
          ? Math.max(...sortedRaces.map((r) => r.display_order)) + 1
          : 1;

      await upsertElectionRace({
        electionId: election.id,
        raceId: editingRace?.id,
        positionTitle: trimmed,
        displayOrder: nextOrder,
        seatsToFill: raceSeats,
        allowAbstain: raceAllowAbstain,
        description: raceDescription.trim() || null,
      });

      setIsRaceModalOpen(false);
      onSuccess(
        editingRace
          ? `Updated position "${trimmed}".`
          : `Added position "${trimmed}".`
      );
      await onRefresh();
    } catch (err) {
      setRaceError(err instanceof Error ? err.message : 'Unable to save election position.');
    } finally {
      setIsSavingRace(false);
    }
  };

  const handleMoveRace = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= sortedRaces.length) return;
    const reordered = [...sortedRaces];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);

    setBusyId(moved.id);
    try {
      await reorderElectionRaces({
        electionId: election.id,
        orderedRaceIds: reordered.map((r) => r.id),
      });
      onSuccess(`Reordered "${moved.position_title}" to position #${targetIdx + 1}.`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to reorder positions.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDeleteRace = async () => {
    if (!deleteRaceTarget) return;
    const target = deleteRaceTarget;
    setBusyId(target.id);
    try {
      await deleteElectionRace({ electionId: election.id, raceId: target.id });
      setDeleteRaceTarget(null);
      onSuccess(`Deleted position "${target.position_title}".`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to delete position.');
    } finally {
      setBusyId(null);
    }
  };

  const openAddCandidateModal = (race: ElectionRaceWithCandidates) => {
    setCandidateRace(race);
    setEditingCandidate(null);
    setCandName('');
    setCandNominatedBy('');
    setCandSecondedBy('');
    setCandBio('');
    setCandPhotoUrl(null);
    setCandIsActive(true);
    setCandError(null);
  };

  const openEditCandidateModal = (
    race: ElectionRaceWithCandidates,
    candidate: ElectionCandidate
  ) => {
    setCandidateRace(race);
    setEditingCandidate(candidate);
    setCandName(candidate.full_name);
    setCandNominatedBy(candidate.nominated_by ?? '');
    setCandSecondedBy(candidate.seconded_by ?? '');
    setCandBio(candidate.bio ?? '');
    setCandPhotoUrl(candidate.photo_url ?? null);
    setCandIsActive(candidate.is_active);
    setCandError(null);
  };

  const uploadCandidatePortrait = async (file: File): Promise<string> => {
    setIsUploadingPortrait(true);
    setCandError(null);
    try {
      const rand = Math.random().toString(36).slice(2, 10);
      const filePath = `elections/${Date.now()}-${rand}.webp`;

      const { error: uploadError } = await supabase.storage
        .from('images')
        .upload(filePath, file, { contentType: file.type || 'image/webp' });

      if (uploadError) throw uploadError;

      const {
        data: { publicUrl },
      } = supabase.storage.from('images').getPublicUrl(filePath);

      setCandPhotoUrl(publicUrl);
      return publicUrl;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to upload candidate portrait.';
      setCandError(`Portrait upload failed: ${message}`);
      throw new Error(message);
    } finally {
      setIsUploadingPortrait(false);
    }
  };

  const handleSaveCandidate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!candidateRace || isUploadingPortrait) return;
    setCandError(null);

    const trimmedName = candName.trim();
    if (trimmedName.length < 2) {
      setCandError('Candidate full name must be at least 2 characters.');
      return;
    }

    setIsSavingCand(true);
    try {
      const nextOrder = editingCandidate
        ? editingCandidate.display_order
        : candidateRace.candidates.length > 0
          ? Math.max(...candidateRace.candidates.map((c) => c.display_order)) + 1
          : 1;

      await upsertElectionCandidate({
        electionId: election.id,
        raceId: candidateRace.id,
        candidateId: editingCandidate?.id,
        fullName: trimmedName,
        nominatedBy: candNominatedBy.trim() || null,
        secondedBy: candSecondedBy.trim() || null,
        photoUrl: candPhotoUrl,
        bio: candBio.trim() || null,
        displayOrder: nextOrder,
        isActive: candIsActive,
      });

      const posTitle = candidateRace.position_title;
      setCandidateRace(null);
      setEditingCandidate(null);
      onSuccess(
        editingCandidate
          ? `Updated nominee "${trimmedName}" for ${posTitle}.`
          : `Added nominee "${trimmedName}" for ${posTitle}.`
      );
      await onRefresh();
    } catch (err) {
      setCandError(err instanceof Error ? err.message : 'Unable to save candidate.');
    } finally {
      setIsSavingCand(false);
    }
  };

  const handleConfirmDeleteCandidate = async () => {
    if (!deleteCandidateTarget) return;
    const { candidate, race } = deleteCandidateTarget;
    setBusyId(candidate.id);
    try {
      await deleteElectionCandidate({
        electionId: election.id,
        candidateId: candidate.id,
      });
      setDeleteCandidateTarget(null);
      onSuccess(`Removed nominee "${candidate.full_name}" from ${race.position_title}.`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to remove candidate.');
    } finally {
      setBusyId(null);
    }
  };

  const openSettingsModal = () => {
    setSettingsTitle(election.title);
    setSettingsDescription(election.description ?? '');
    setSettingsQuorum(election.quorum_percentage);
    setSettingsAppointmentsText(
      (election.other_appointments ?? [])
        .map((item) => (item.note ? `${item.title} | ${item.note}` : item.title))
        .join('\n')
    );
    setSettingsError(null);
    setIsSettingsOpen(true);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsError(null);
    const trimmedTitle = settingsTitle.trim();
    if (trimmedTitle.length < 3) {
      setSettingsError('Election title must be at least 3 characters.');
      return;
    }
    if (settingsQuorum < 1 || settingsQuorum > 100) {
      setSettingsError('Quorum percentage must be between 1 and 100.');
      return;
    }

    const otherAppointments: OtherAppointmentItem[] = settingsAppointmentsText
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

    setIsSavingSettings(true);
    try {
      await updateElection({
        electionId: election.id,
        title: trimmedTitle,
        description: settingsDescription.trim() || null,
        quorumPercentage: settingsQuorum,
        otherAppointments,
      });
      setIsSettingsOpen(false);
      onSuccess('Updated election settings.');
      await onRefresh();
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Unable to update election settings.');
    } finally {
      setIsSavingSettings(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Lock / Role Banner */}
      {!canEdit ? (
        <div className="p-4 rounded-xl bg-slate-100 border border-slate-200 flex items-start gap-3">
          <Lock size={17} className="text-slate-600 flex-shrink-0 mt-0.5" />
          <div className="text-xs text-slate-700 leading-relaxed">
            {election.status !== 'draft' ? (
              <>
                <strong className="text-slate-900 font-semibold">
                  Positions &amp; Candidates Permanently Locked ({ELECTION_STATUS_LABELS[election.status]}):
                </strong>{' '}
                Ballot structure and nominee profiles are frozen read-only once an election leaves Draft to preserve constitutional integrity.
              </>
            ) : (
              <>
                <strong className="text-slate-900 font-semibold">
                  Read-Only Governance View:
                </strong>{' '}
                Electoral Officers inspect positions and nominees read-only. Only Super Administrators may edit positions and nominees while the election is in Draft.
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="admin-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            <strong className="text-slate-900">Draft Mode Active:</strong> Configure positions, ordering, seats, and candidate portraits. Everything locks permanently once 2-of-3 Electoral Officers open registration.
          </div>
          <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={openSettingsModal}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
            >
              <SlidersHorizontal size={14} />
              <span>Election Settings</span>
            </button>
            <button
              type="button"
              onClick={openAddRaceModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 transition-colors shadow-xs"
            >
              <Plus size={14} />
              <span>Add Position</span>
            </button>
          </div>
        </div>
      )}

      {/* Positions & Nominees List */}
      {sortedRaces.length === 0 ? (
        <AdminEmptyState
          icon={Award}
          title="No positions configured"
          description="Add official elective positions and their nominated candidates before opening registration."
          action={
            canEdit ? (
              <button
                type="button"
                onClick={openAddRaceModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700"
              >
                <Plus size={14} /> Add First Position
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-4">
          {sortedRaces.map((race, idx) => {
            const activeCandidates = race.candidates.filter((c) => c.is_active);
            const sortedCandidates = [...race.candidates].sort(
              (a, b) => a.display_order - b.display_order
            );
            const isUnopposed = activeCandidates.length === 1;
            const isContested = activeCandidates.length >= 2;
            const isRowBusy = busyId === race.id;

            return (
              <div key={race.id} className="admin-card overflow-hidden">
                {/* Race Header */}
                <div className="px-5 py-4 border-b border-slate-200/80 bg-slate-50/60 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <span className="w-8 h-8 rounded-lg bg-primary-600 text-white font-bold text-xs flex items-center justify-center flex-shrink-0 shadow-xs">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-slate-900 font-heading">
                          {race.position_title}
                        </h3>
                        {isUnopposed ? (
                          <AdminBadge variant="info" size="sm">
                            Unopposed ({race.allow_abstain ? 'For/Against/Abstain' : 'For/Against'})
                          </AdminBadge>
                        ) : isContested ? (
                          <AdminBadge variant="success" size="sm">
                            Contested ({activeCandidates.length} Nominees)
                          </AdminBadge>
                        ) : (
                          <AdminBadge variant="warning" size="sm">
                            No Active Nominees
                          </AdminBadge>
                        )}
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-white border border-slate-200 text-slate-600">
                          {race.seats_to_fill === 1
                            ? '1 Seat'
                            : `${race.seats_to_fill} Seats`}
                        </span>
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-white border border-slate-200 text-slate-600">
                          {race.allow_abstain ? 'Abstain Allowed' : 'No Abstain'}
                        </span>
                      </div>
                      {race.description && (
                        <p className="text-xs text-slate-500 mt-1">{race.description}</p>
                      )}
                    </div>
                  </div>

                  {canEdit && (
                    <div className="flex flex-wrap items-center gap-1.5 flex-shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0 || isRowBusy}
                        onClick={() => void handleMoveRace(idx, -1)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-white border border-transparent hover:border-slate-200 disabled:opacity-30"
                        title="Move position up"
                        aria-label={`Move ${race.position_title} up`}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        disabled={idx === sortedRaces.length - 1 || isRowBusy}
                        onClick={() => void handleMoveRace(idx, 1)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-white border border-transparent hover:border-slate-200 disabled:opacity-30"
                        title="Move position down"
                        aria-label={`Move ${race.position_title} down`}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditRaceModal(race)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-primary-600 hover:bg-primary-50"
                        title="Edit position"
                        aria-label={`Edit ${race.position_title}`}
                      >
                        <Edit2 size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteRaceTarget(race)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                        title="Delete position"
                        aria-label={`Delete ${race.position_title}`}
                      >
                        <Trash2 size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => openAddCandidateModal(race)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white border border-primary-200 text-primary-700 rounded-lg hover:bg-primary-50 transition-colors ml-1"
                      >
                        <UserPlus size={13} />
                        <span>Add Candidate</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Candidates Grid */}
                <div className="p-5">
                  {sortedCandidates.length === 0 ? (
                    <div className="py-5 text-center rounded-xl border border-dashed border-slate-200 text-xs text-slate-500">
                      No candidates nominated for this position yet.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {sortedCandidates.map((cand) => (
                        <div
                          key={cand.id}
                          className={`p-4 rounded-xl border flex items-start gap-3.5 transition-colors ${
                            cand.is_active
                              ? 'bg-white border-slate-200/90'
                              : 'bg-slate-50 border-slate-200/70 opacity-70'
                          }`}
                        >
                          {cand.photo_url ? (
                            <img
                              src={cand.photo_url}
                              alt={cand.full_name}
                              className="w-16 h-16 rounded-xl object-cover border border-slate-200 flex-shrink-0"
                            />
                          ) : (
                            <div className="w-16 h-16 rounded-xl bg-primary-50 border border-primary-100 text-primary-600 flex items-center justify-center flex-shrink-0">
                              <User size={24} />
                            </div>
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <h4 className="text-sm font-bold text-slate-900 leading-snug">
                                    {cand.full_name}
                                  </h4>
                                  {!cand.is_active && (
                                    <AdminBadge variant="neutral" size="sm">
                                      Inactive
                                    </AdminBadge>
                                  )}
                                  {!cand.photo_url && canEdit && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                                      No Portrait
                                    </span>
                                  )}
                                </div>
                              </div>
                              {canEdit && (
                                <div className="flex items-center gap-1 flex-shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => openEditCandidateModal(race, cand)}
                                    className="p-1 rounded-md text-slate-400 hover:text-primary-600 hover:bg-primary-50"
                                    title="Edit candidate"
                                    aria-label={`Edit ${cand.full_name}`}
                                  >
                                    <Edit2 size={13} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDeleteCandidateTarget({ race, candidate: cand })
                                    }
                                    className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                    title="Delete candidate"
                                    aria-label={`Delete ${cand.full_name}`}
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </div>
                              )}
                            </div>

                            <div className="mt-1.5 space-y-0.5 text-[11px] text-slate-600">
                              {cand.nominated_by && (
                                <p>
                                  <span className="text-slate-400 font-medium">Nominated by:</span>{' '}
                                  <span className="font-medium text-slate-700">{cand.nominated_by}</span>
                                </p>
                              )}
                              {cand.seconded_by && (
                                <p>
                                  <span className="text-slate-400 font-medium">Seconded by:</span>{' '}
                                  <span className="font-medium text-slate-700">{cand.seconded_by}</span>
                                </p>
                              )}
                            </div>

                            {cand.bio && (
                              <p className="mt-2 text-xs text-slate-500 line-clamp-2 leading-relaxed">
                                {cand.bio}
                              </p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Other Congress Appointments Preview */}
      {election.other_appointments && election.other_appointments.length > 0 && (
        <div className="admin-card p-5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
            Other Congress Appointments (Informational — Displayed on Official Results)
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {election.other_appointments.map((item) => (
              <div
                key={`${item.order}-${item.title}`}
                className="px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs"
              >
                <span className="font-bold text-primary-700 mr-1.5">{item.order}.</span>
                <span className="font-semibold text-slate-800">{item.title}</span>
                {item.note && <p className="text-[11px] text-slate-500 mt-0.5">{item.note}</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add / Edit Race Modal */}
      <ElectionDialog
        isOpen={isRaceModalOpen}
        onClose={() => setIsRaceModalOpen(false)}
        labelledBy="race-dialog-title"
        maxWidthClass="max-w-lg"
      >
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <h2 id="race-dialog-title" className="text-base font-bold text-slate-900 font-heading">
            {editingRace ? 'Edit Election Position' : 'Add Election Position'}
          </h2>
          <button
            type="button"
            onClick={() => setIsRaceModalOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSaveRace} className="p-6 space-y-4 overflow-y-auto">
          {raceError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
              <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
              <p className="text-xs font-medium text-rose-800">{raceError}</p>
            </div>
          )}

          <div>
            <label
              htmlFor="race-position-title"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Position Title *
            </label>
            <input
              id="race-position-title"
              type="text"
              required
              minLength={2}
              value={raceTitle}
              onChange={(e) => setRaceTitle(e.target.value)}
              placeholder="e.g. President, Secretary General"
              className="admin-input text-xs py-2.5"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="race-seats"
                className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
              >
                Seats to Fill *
              </label>
              <input
                id="race-seats"
                type="number"
                min={1}
                max={10}
                required
                value={raceSeats}
                onChange={(e) => setRaceSeats(Number(e.target.value))}
                className="admin-input text-xs py-2.5"
              />
            </div>

            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={raceAllowAbstain}
                  onChange={(e) => setRaceAllowAbstain(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                />
                <span className="text-xs font-medium text-slate-700">
                  Allow &ldquo;Abstain&rdquo; option on ballot
                </span>
              </label>
            </div>
          </div>

          <div>
            <label
              htmlFor="race-desc"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Position Description (Optional)
            </label>
            <textarea
              id="race-desc"
              rows={3}
              value={raceDescription}
              onChange={(e) => setRaceDescription(e.target.value)}
              placeholder="Brief constitutional mandate or eligibility notes..."
              className="admin-input text-xs"
            />
          </div>

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsRaceModalOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSavingRace}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50"
            >
              {isSavingRace ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <span>{editingRace ? 'Save Position' : 'Create Position'}</span>
              )}
            </button>
          </div>
        </form>
      </ElectionDialog>

      {/* Add / Edit Candidate Modal */}
      <ElectionDialog
        isOpen={Boolean(candidateRace)}
        onClose={() => {
          setCandidateRace(null);
          setEditingCandidate(null);
        }}
        labelledBy="candidate-dialog-title"
        maxWidthClass="max-w-2xl"
      >
        {candidateRace && (
          <>
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div>
                <h2 id="candidate-dialog-title" className="text-base font-bold text-slate-900 font-heading">
                  {editingCandidate ? 'Edit Candidate Profile' : 'Add Candidate Nominee'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Position: <strong>{candidateRace.position_title}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCandidateRace(null);
                  setEditingCandidate(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveCandidate} className="p-6 space-y-5 overflow-y-auto">
              {candError && (
                <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
                  <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-rose-800">{candError}</p>
                </div>
              )}

              <div>
                <label
                  htmlFor="cand-full-name"
                  className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                >
                  Candidate Full Name *
                </label>
                <input
                  id="cand-full-name"
                  type="text"
                  required
                  minLength={2}
                  value={candName}
                  onChange={(e) => setCandName(e.target.value)}
                  placeholder="e.g. Mr. Mohamed Abdul Turay"
                  className="admin-input text-xs py-2.5"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="cand-nominated-by"
                    className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                  >
                    Nominated By
                  </label>
                  <input
                    id="cand-nominated-by"
                    type="text"
                    value={candNominatedBy}
                    onChange={(e) => setCandNominatedBy(e.target.value)}
                    placeholder="e.g. Northern Region Swimming Association"
                    className="admin-input text-xs py-2.5"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cand-seconded-by"
                    className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                  >
                    Seconded By
                  </label>
                  <input
                    id="cand-seconded-by"
                    type="text"
                    value={candSecondedBy}
                    onChange={(e) => setCandSecondedBy(e.target.value)}
                    placeholder="e.g. Susan's Bay Swimming Club"
                    className="admin-input text-xs py-2.5"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Official Candidate Portrait (1:1 Square Crop)
                </label>
                <ImageCropUpload
                  key={editingCandidate?.id ?? 'new-candidate'}
                  currentImage={candPhotoUrl}
                  onImageUpload={async (file) => {
                    await uploadCandidatePortrait(file);
                  }}
                  onImageRemove={() => setCandPhotoUrl(null)}
                  aspectRatio={1}
                />
              </div>

              <div>
                <label
                  htmlFor="cand-bio"
                  className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                >
                  Short Biography / Manifesto (Optional)
                </label>
                <textarea
                  id="cand-bio"
                  rows={3}
                  value={candBio}
                  onChange={(e) => setCandBio(e.target.value)}
                  placeholder="Brief federation background and qualifications..."
                  className="admin-input text-xs"
                />
              </div>

              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={candIsActive}
                  onChange={(e) => setCandIsActive(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                />
                <span className="text-xs font-medium text-slate-700">
                  Active nominee (appears on ballot)
                </span>
              </label>

              <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setCandidateRace(null);
                    setEditingCandidate(null);
                  }}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingCand || isUploadingPortrait}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50"
                >
                  {isUploadingPortrait ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Uploading Portrait...</span>
                    </>
                  ) : isSavingCand ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>{editingCandidate ? 'Save Candidate' : 'Add Candidate'}</span>
                  )}
                </button>
              </div>
            </form>
          </>
        )}
      </ElectionDialog>

      {/* Edit Election Settings Modal */}
      <ElectionDialog
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        labelledBy="election-settings-title"
        maxWidthClass="max-w-lg"
      >
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <h2 id="election-settings-title" className="text-base font-bold text-slate-900 font-heading">
            Edit Election Settings (Draft)
          </h2>
          <button
            type="button"
            onClick={() => setIsSettingsOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSaveSettings} className="p-6 space-y-4 overflow-y-auto">
          {settingsError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2">
              <AlertCircle size={15} className="text-rose-600 flex-shrink-0 mt-0.5" />
              <p className="text-xs font-medium text-rose-800">{settingsError}</p>
            </div>
          )}

          <div>
            <label
              htmlFor="settings-title"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Election Title *
            </label>
            <input
              id="settings-title"
              type="text"
              required
              minLength={3}
              value={settingsTitle}
              onChange={(e) => setSettingsTitle(e.target.value)}
              className="admin-input text-xs py-2.5"
            />
          </div>

          <div>
            <label
              htmlFor="settings-desc"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Description
            </label>
            <textarea
              id="settings-desc"
              rows={3}
              value={settingsDescription}
              onChange={(e) => setSettingsDescription(e.target.value)}
              className="admin-input text-xs"
            />
          </div>

          <div>
            <label
              htmlFor="settings-quorum"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Quorum Percentage (%) *
            </label>
            <input
              id="settings-quorum"
              type="number"
              min={1}
              max={100}
              required
              value={settingsQuorum}
              onChange={(e) => setSettingsQuorum(Number(e.target.value))}
              className="admin-input text-xs py-2.5"
            />
          </div>

          <div>
            <label
              htmlFor="settings-other-appointments"
              className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Other Congress Appointments (One per line, optional &ldquo;| note&rdquo;)
            </label>
            <textarea
              id="settings-other-appointments"
              rows={4}
              value={settingsAppointmentsText}
              onChange={(e) => setSettingsAppointmentsText(e.target.value)}
              placeholder={'Honorary Members\nEuropean Representative\nAmericas Representative\nEx-Officio Members (4)'}
              className="admin-input text-xs font-mono"
            />
          </div>

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsSettingsOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSavingSettings}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50"
            >
              {isSavingSettings ? <Loader2 size={14} className="animate-spin" /> : null}
              <span>Save Settings</span>
            </button>
          </div>
        </form>
      </ElectionDialog>

      {/* Delete Race Confirmation Dialog */}
      <ElectionDialog
        isOpen={Boolean(deleteRaceTarget)}
        onClose={() => setDeleteRaceTarget(null)}
        labelledBy="delete-race-title"
        maxWidthClass="max-w-md"
      >
        {deleteRaceTarget && (
          <div className="p-6 space-y-4">
            <h2 id="delete-race-title" className="text-base font-bold text-slate-900 font-heading">
              Delete Position &ldquo;{deleteRaceTarget.position_title}&rdquo;?
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              This removes the position and its {deleteRaceTarget.candidates.length} candidate(s) from this draft election.
            </p>
            <div className="pt-2 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteRaceTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === deleteRaceTarget.id}
                onClick={() => void handleConfirmDeleteRace()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-rose-600 text-white rounded-lg hover:bg-rose-700 disabled:opacity-50"
              >
                {busyId === deleteRaceTarget.id ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                <span>Delete Position</span>
              </button>
            </div>
          </div>
        )}
      </ElectionDialog>

      {/* Delete Candidate Confirmation Dialog */}
      <ElectionDialog
        isOpen={Boolean(deleteCandidateTarget)}
        onClose={() => setDeleteCandidateTarget(null)}
        labelledBy="delete-cand-title"
        maxWidthClass="max-w-md"
      >
        {deleteCandidateTarget && (
          <div className="p-6 space-y-4">
            <h2 id="delete-cand-title" className="text-base font-bold text-slate-900 font-heading">
              Remove Candidate &ldquo;{deleteCandidateTarget.candidate.full_name}&rdquo;?
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              This removes the nominee from <strong>{deleteCandidateTarget.race.position_title}</strong>.
            </p>
            <div className="pt-2 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteCandidateTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyId === deleteCandidateTarget.candidate.id}
                onClick={() => void handleConfirmDeleteCandidate()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-rose-600 text-white rounded-lg hover:bg-rose-700 disabled:opacity-50"
              >
                {busyId === deleteCandidateTarget.candidate.id ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                <span>Remove Candidate</span>
              </button>
            </div>
          </div>
        )}
      </ElectionDialog>
    </div>
  );
};

export default ElectionSetupTab;
