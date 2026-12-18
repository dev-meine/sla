import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Award,
  Camera,
  CheckCircle2,
  ChevronDown,
  Clock,
  FileImage,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Vote,
} from 'lucide-react';
import VotingShell from '../components/elections/VotingShell';
import DelegateAuthFlow from '../components/elections/DelegateAuthFlow';
import BallotWizard from '../components/elections/BallotWizard';
import LiveSelfieCapture from '../components/elections/LiveSelfieCapture';
import {
  ElectionApiError,
  clearVoterToken,
  getDelegateBallot,
  getDelegateStatus,
  getPublicElectionSummary,
  getVoterToken,
  logoutDelegate,
  requestKycUploadUrls,
  resubmitDelegateKyc,
  uploadKycFileToSignedUrl,
} from '../lib/electionVoterApi';
import { optimizeImageFile } from '../utils/imageOptimizer';
import {
  ELECTION_STATUS_LABELS,
  type CastBallotResponse,
  type KycAllowedMimeType,
  type PublicElectionSummaryResponse,
  type VoterBallotResponse,
  type VoterStatusResponse,
} from '../types/elections';

interface PreparedResubmitPhoto {
  file: File;
  mimeType: KycAllowedMimeType;
  previewUrl: string;
  compressedBytes: number;
}

const ALLOWED_KYC_MIMES: readonly KycAllowedMimeType[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];
const MAX_KYC_BYTES = 3 * 1024 * 1024;

function detectInAppBrowser(): string | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  if (/WhatsApp/i.test(ua)) return 'WhatsApp';
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return 'Facebook';
  if (/Instagram/i.test(ua)) return 'Instagram';
  if (/Line\/|MicroMessenger/i.test(ua)) return 'in-app';
  return null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

async function prepareKycResubmitPhoto(file: File): Promise<PreparedResubmitPhoto> {
  let optimized = await optimizeImageFile(file, {
    maxDimension: 1280,
    quality: 0.82,
  });
  if (optimized.size > MAX_KYC_BYTES) {
    optimized = await optimizeImageFile(file, {
      maxDimension: 960,
      quality: 0.7,
    });
  }

  const mimeType = optimized.type as KycAllowedMimeType;
  if (!ALLOWED_KYC_MIMES.includes(mimeType)) {
    throw new Error('Please upload a JPEG, PNG, or WebP photo.');
  }
  if (optimized.size > MAX_KYC_BYTES) {
    throw new Error(`Photo exceeds 3 MB limit (${formatBytes(optimized.size)}).`);
  }

  return {
    file: optimized,
    mimeType,
    previewUrl: URL.createObjectURL(optimized),
    compressedBytes: optimized.size,
  };
}

interface KycResubmitCardProps {
  delegateName: string;
  organizationName: string;
  delegateReason: string | null;
  registrationOpen: boolean;
  onResubmitted: () => Promise<void>;
}

const KycResubmitCard: React.FC<KycResubmitCardProps> = ({
  delegateName,
  organizationName,
  delegateReason,
  registrationOpen,
  onResubmitted,
}) => {
  const [idPhoto, setIdPhoto] = useState<PreparedResubmitPhoto | null>(null);
  const [selfiePhoto, setSelfiePhoto] = useState<PreparedResubmitPhoto | null>(null);
  const [isProcessingId, setIsProcessingId] = useState(false);
  const [isProcessingSelfie, setIsProcessingSelfie] = useState(false);
  const [uploadStage, setUploadStage] = useState<null | 'urls' | 'id' | 'selfie' | 'submitting'>(
    null
  );
  const [uploadedPaths, setUploadedPaths] = useState<{
    idPath: string | null;
    selfiePath: string | null;
    idRef: File | null;
    selfieRef: File | null;
  }>({ idPath: null, selfiePath: null, idRef: null, selfieRef: null });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const idCameraRef = useRef<HTMLInputElement>(null);
  const idGalleryRef = useRef<HTMLInputElement>(null);

  const inAppBrowser = useMemo(() => detectInAppBrowser(), []);

  useEffect(() => {
    return () => {
      if (idPhoto?.previewUrl) URL.revokeObjectURL(idPhoto.previewUrl);
    };
  }, [idPhoto]);

  useEffect(() => {
    return () => {
      if (selfiePhoto?.previewUrl) URL.revokeObjectURL(selfiePhoto.previewUrl);
    };
  }, [selfiePhoto]);

  const handleSelectIdPhoto = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    setIsProcessingId(true);

    try {
      const prepared = await prepareKycResubmitPhoto(file);
      setIdPhoto(prepared);
      setUploadedPaths((prev) => ({ ...prev, idPath: null, idRef: null }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to process image.');
    } finally {
      setIsProcessingId(false);
    }
  };

  const handleCaptureSelfie = async (capturedFile: File) => {
    setErrorMsg(null);
    setIsProcessingSelfie(true);

    try {
      const prepared = await prepareKycResubmitPhoto(capturedFile);
      setSelfiePhoto(prepared);
      setUploadedPaths((prev) => ({ ...prev, selfiePath: null, selfieRef: null }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to process captured selfie.');
    } finally {
      setIsProcessingSelfie(false);
    }
  };

  const handleResubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!idPhoto || !selfiePhoto || isSubmitting) return;
    setErrorMsg(null);
    setIsSubmitting(true);

    try {
      let idPath = uploadedPaths.idRef === idPhoto.file ? uploadedPaths.idPath : null;
      let selfiePath =
        uploadedPaths.selfieRef === selfiePhoto.file ? uploadedPaths.selfiePath : null;

      if (!idPath || !selfiePath) {
        setUploadStage('urls');
        const urls = await requestKycUploadUrls({
          idMimeType: idPhoto.mimeType,
          selfieMimeType: selfiePhoto.mimeType,
        });

        if (!idPath) {
          setUploadStage('id');
          await uploadKycFileToSignedUrl(
            urls.idUpload.signedUrl,
            idPhoto.file,
            idPhoto.mimeType
          );
          idPath = urls.idUpload.path;
          setUploadedPaths((prev) => ({ ...prev, idPath, idRef: idPhoto.file }));
        }

        if (!selfiePath) {
          setUploadStage('selfie');
          await uploadKycFileToSignedUrl(
            urls.selfieUpload.signedUrl,
            selfiePhoto.file,
            selfiePhoto.mimeType
          );
          selfiePath = urls.selfieUpload.path;
          setUploadedPaths((prev) => ({ ...prev, selfiePath, selfieRef: selfiePhoto.file }));
        }
      }

      setUploadStage('submitting');
      await resubmitDelegateKyc({
        idDocumentPath: idPath,
        selfiePath,
      });
      await onResubmitted();
    } catch (err) {
      if (err instanceof ElectionApiError || err instanceof Error) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Failed to upload replacement photos. Please retry.');
      }
    } finally {
      setUploadStage(null);
      setIsSubmitting(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-rose-200 shadow-xs p-5 sm:p-7 space-y-5">
      <div className="space-y-1 pb-4 border-b border-slate-100">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-600">
          <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
          Resubmission Required
        </span>
        <h2 className="text-lg font-heading font-bold text-slate-900">
          Re-upload Verification Photos
        </h2>
        <p className="text-xs text-slate-500">
          {delegateName} · {organizationName}
        </p>
      </div>

      <div className="rounded-xl bg-rose-50 border border-rose-200/80 p-3.5 text-xs text-rose-900">
        <span className="font-semibold">Reason: </span>
        {delegateReason || 'Please upload clearer ID and selfie photos.'}
      </div>

      {!registrationOpen ? (
        <p className="text-sm text-slate-600">
          Accreditation is closed and the voter roll is locked. Contact the Electoral Committee for
          assistance.
        </p>
      ) : (
        <form onSubmit={handleResubmit} className="space-y-5" noValidate>
          {inAppBrowser && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 flex items-start gap-2 text-xs text-amber-950">
              <Smartphone className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                Opened in {inAppBrowser}. Open this link in Chrome or Safari to take your live
                selfie.
              </p>
            </div>
          )}

          {/* Replacement ID */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-medium text-slate-900">1. Government ID</label>
              {idPhoto && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Ready ({formatBytes(idPhoto.compressedBytes)})
                </span>
              )}
            </div>
            <input
              ref={idCameraRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleSelectIdPhoto}
              className="sr-only"
            />
            <input
              ref={idGalleryRef}
              type="file"
              accept="image/*"
              onChange={handleSelectIdPhoto}
              className="sr-only"
            />

            {idPhoto ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex items-center gap-3.5">
                <img
                  src={idPhoto.previewUrl}
                  alt="Replacement ID preview"
                  className="w-20 h-16 object-cover rounded-lg border border-slate-200 bg-white shrink-0"
                />
                <div className="flex-1 min-w-0 space-y-1.5">
                  <p className="text-xs font-medium text-slate-700 truncate">{idPhoto.file.name}</p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => idCameraRef.current?.click()}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
                    >
                      Retake
                    </button>
                    <button
                      type="button"
                      onClick={() => idGalleryRef.current?.click()}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
                    >
                      Replace
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={isProcessingId}
                  onClick={() => idCameraRef.current?.click()}
                  className="min-h-[46px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 hover:bg-slate-100/80 text-slate-800 text-xs sm:text-sm font-medium"
                >
                  {isProcessingId ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Camera className="w-4 h-4 text-primary-600" aria-hidden="true" />
                  )}
                  <span>{isProcessingId ? 'Preparing...' : 'Take Photo'}</span>
                </button>
                <button
                  type="button"
                  disabled={isProcessingId}
                  onClick={() => idGalleryRef.current?.click()}
                  className="min-h-[46px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-medium"
                >
                  <FileImage className="w-4 h-4 text-slate-500" aria-hidden="true" />
                  <span>Gallery</span>
                </button>
              </div>
            )}
          </div>

          {/* Replacement Selfie (Camera-Only — Gallery Uploads Disabled) */}
          <LiveSelfieCapture
            selfie={
              selfiePhoto
                ? {
                    previewUrl: selfiePhoto.previewUrl,
                    compressedBytes: selfiePhoto.compressedBytes,
                    fileName: selfiePhoto.file.name,
                  }
                : null
            }
            isProcessing={isProcessingSelfie}
            disabled={isSubmitting}
            onCaptureFile={handleCaptureSelfie}
            formatBytes={formatBytes}
          />

          {uploadStage && (
            <div className="rounded-xl bg-primary-50 border border-primary-100 px-3.5 py-2.5 flex items-center gap-2 text-xs text-primary-900 font-medium">
              <Loader2 className="w-4 h-4 animate-spin text-primary-600 shrink-0" aria-hidden="true" />
              <span>
                {uploadStage === 'urls' && 'Preparing upload...'}
                {uploadStage === 'id' && 'Uploading ID (1 of 2)...'}
                {uploadStage === 'selfie' && 'Uploading selfie (2 of 2)...'}
                {uploadStage === 'submitting' && 'Submitting photos...'}
              </span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-900 font-medium"
            >
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={!idPhoto || !selfiePhoto || isSubmitting}
            className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors disabled:opacity-50"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Uploading...</span>
              </>
            ) : (
              <>
                <Upload className="w-4 h-4" aria-hidden="true" />
                <span>Resubmit Verification Photos</span>
              </>
            )}
          </button>
        </form>
      )}
    </div>
  );
};

const VotingPortalPage: React.FC = () => {
  const { slug } = useParams<{ slug?: string }>();

  const [publicSummary, setPublicSummary] = useState<PublicElectionSummaryResponse | null>(null);
  const [voterStatus, setVoterStatus] = useState<VoterStatusResponse | null>(null);
  const [ballotData, setBallotData] = useState<VoterBallotResponse | null>(null);

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingBallot, setIsLoadingBallot] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [viewingFreshReceipt, setViewingFreshReceipt] = useState(false);
  const [authResetKey, setAuthResetKey] = useState(0);

  const [pageError, setPageError] = useState<string | null>(null);
  const [ballotError, setBallotError] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const loadBallot = useCallback(async () => {
    setIsLoadingBallot(true);
    setBallotError(null);
    try {
      const ballot = await getDelegateBallot();
      setBallotData(ballot);
      if (ballot.hasVotedCurrentRound) {
        setVoterStatus((prev) => (prev ? { ...prev, hasVotedCurrentRound: true } : prev));
      }
    } catch (err) {
      if (err instanceof ElectionApiError) {
        if (err.status === 401) {
          setVoterStatus(null);
          setBallotData(null);
          setSessionNotice('Your session expired. Please sign in again.');
          return;
        }
        setBallotError(err.message);
      } else {
        setBallotError('Unable to load the ballot. Check your connection and retry.');
      }
    } finally {
      setIsLoadingBallot(false);
    }
  }, []);

  const loadPortalState = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!options.silent) {
        setIsInitialLoading(true);
      } else {
        setIsRefreshing(true);
      }
      setPageError(null);

      try {
        const summary = await getPublicElectionSummary(slug);
        setPublicSummary(summary);

        const existingToken = getVoterToken();
        if (existingToken) {
          try {
            const status = await getDelegateStatus();
            if (slug && status.election.slug !== slug) {
              clearVoterToken();
              setVoterStatus(null);
              setBallotData(null);
            } else {
              setVoterStatus(status);
              setSessionNotice(null);
            }
          } catch (err) {
            if (err instanceof ElectionApiError && err.status === 401) {
              setVoterStatus(null);
              setBallotData(null);
              setSessionNotice('Your session expired. Please sign in again.');
            } else if (err instanceof ElectionApiError) {
              setPageError(err.message);
            }
          }
        } else {
          setVoterStatus(null);
          setBallotData(null);
        }
      } catch (err) {
        if (err instanceof ElectionApiError) {
          setPageError(err.message);
        } else {
          setPageError('Unable to reach the voting server. Please try again.');
        }
      } finally {
        setIsInitialLoading(false);
        setIsRefreshing(false);
      }
    },
    [slug]
  );

  useEffect(() => {
    setViewingFreshReceipt(false);
    void loadPortalState();
  }, [loadPortalState]);

  const shouldLoadBallot = Boolean(
    voterStatus &&
      voterStatus.sessionScope === 'voter' &&
      voterStatus.delegate.kyc_status === 'approved' &&
      voterStatus.election.status === 'voting_open' &&
      !voterStatus.hasVotedCurrentRound &&
      !viewingFreshReceipt
  );

  useEffect(() => {
    if (!shouldLoadBallot) return;
    if (
      ballotData &&
      ballotData.election.id === voterStatus?.election.id &&
      ballotData.roundNumber === voterStatus?.election.current_round
    ) {
      return;
    }
    void loadBallot();
  }, [shouldLoadBallot, ballotData, voterStatus, loadBallot]);

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      await logoutDelegate();
    } catch {
      clearVoterToken();
    } finally {
      setVoterStatus(null);
      setBallotData(null);
      setViewingFreshReceipt(false);
      setBallotError(null);
      setSessionNotice(null);
      setAuthResetKey((prev) => prev + 1);
      setIsSigningOut(false);
    }
  };

  const handleAuthenticated = async () => {
    setSessionNotice(null);
    setBallotData(null);
    setViewingFreshReceipt(false);
    await loadPortalState({ silent: true });
  };

  const handleBallotRecorded = (result: CastBallotResponse) => {
    setViewingFreshReceipt(true);
    setVoterStatus((prev) =>
      prev
        ? {
            ...prev,
            hasVotedCurrentRound: true,
            votedAt: new Date().toISOString(),
          }
        : prev
    );
    if (result.alreadyVoted) {
      setBallotData((prev) => (prev ? { ...prev, hasVotedCurrentRound: true } : prev));
    }
  };

  const handleFinishReceipt = async () => {
    setViewingFreshReceipt(false);
    await loadPortalState({ silent: true });
  };

  const activeElection = voterStatus?.election ?? publicSummary?.election ?? null;
  const serverTimeIso =
    ballotData?.serverTime ?? voterStatus?.serverTime ?? publicSummary?.serverTime ?? null;
  const resolvedSlug = slug || activeElection?.slug;
  const resultsHref = resolvedSlug ? `/vote/results/${resolvedSlug}` : '/vote/results';

  const isAuthenticated = Boolean(voterStatus);
  const isInActiveBallot = Boolean(shouldLoadBallot || viewingFreshReceipt);
  const isPreFreeze = Boolean(
    voterStatus &&
      (voterStatus.election.status === 'draft' ||
        voterStatus.election.status === 'registration_open')
  );

  return (
    <VotingShell
      election={activeElection}
      slug={slug}
      serverTimeIso={serverTimeIso}
      activeNav="portal"
      delegateName={voterStatus?.delegate.full_name}
      organizationName={voterStatus?.delegate.organization_name}
      onSignOut={isAuthenticated ? handleSignOut : undefined}
      isSigningOut={isSigningOut}
      maxWidthClass={isInActiveBallot ? 'max-w-2xl' : 'max-w-lg'}
      onCountdownElapsed={() => {
        if (!viewingFreshReceipt) {
          void loadPortalState({ silent: true });
        }
      }}
    >
      {isInitialLoading ? (
        <div className="py-16 text-center space-y-3">
          <Loader2 className="w-7 h-7 animate-spin text-primary-600 mx-auto" aria-hidden="true" />
          <p className="text-xs font-medium text-slate-500">Loading voting portal...</p>
        </div>
      ) : pageError && !activeElection ? (
        <div className="bg-white rounded-2xl border border-rose-200 p-6 text-center space-y-4 shadow-xs">
          <AlertTriangle className="w-8 h-8 text-rose-600 mx-auto" aria-hidden="true" />
          <div>
            <h2 className="text-base font-heading font-bold text-slate-900">Connection Error</h2>
            <p className="text-xs text-slate-600 mt-1">{pageError}</p>
          </div>
          <button
            type="button"
            onClick={() => loadPortalState()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-semibold"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      ) : !activeElection ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2.5 shadow-xs">
          <Vote className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
          <h2 className="text-lg font-heading font-bold text-slate-900">No Active Election</h2>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            There is currently no active election open at this link.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {sessionNotice && (
            <div
              role="status"
              className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-950 font-medium flex items-center gap-2"
            >
              <Clock className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
              <span>{sessionNotice}</span>
            </div>
          )}

          {pageError && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-900 font-medium flex items-center justify-between gap-3"
            >
              <span>{pageError}</span>
              <button
                type="button"
                onClick={() => loadPortalState({ silent: true })}
                className="shrink-0 font-bold underline"
              >
                Retry
              </button>
            </div>
          )}

          {/* ============================================================== */}
          {/* VIEW A: SIGNED OUT — MINIMAL DELEGATE SIGN-IN                  */}
          {/* ============================================================== */}
          {!voterStatus && (
            <>
              <div className="text-center pb-1">
                <h1 className="text-xl sm:text-2xl font-heading font-bold text-slate-900 tracking-tight">
                  {activeElection.title}
                </h1>
              </div>

              {publicSummary && publicSummary.publishedRounds.length > 0 && (
                <Link
                  to={resultsHref}
                  className="flex items-center justify-between gap-3 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs sm:text-sm font-semibold text-emerald-900 hover:bg-emerald-100/70 transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <Award className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
                    Official certified results are published
                  </span>
                  <span className="text-emerald-700 shrink-0">View →</span>
                </Link>
              )}

              {activeElection.status === 'draft' ? (
                <div className="bg-white rounded-2xl border border-slate-200/90 p-7 text-center space-y-2 shadow-xs">
                  <Clock className="w-7 h-7 text-slate-400 mx-auto" aria-hidden="true" />
                  <h2 className="text-base font-heading font-bold text-slate-900">
                    Registration Not Open Yet
                  </h2>
                </div>
              ) : (
                <DelegateAuthFlow
                  key={authResetKey}
                  election={activeElection}
                  slug={slug}
                  onAuthenticated={handleAuthenticated}
                  onCancelSession={handleSignOut}
                />
              )}

              {publicSummary && publicSummary.races.length > 0 && (
                <details className="group pt-1">
                  <summary className="cursor-pointer list-none flex items-center justify-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 py-1.5">
                    <span>Positions on ballot ({publicSummary.races.length})</span>
                    <ChevronDown
                      className="w-3.5 h-3.5 transition-transform group-open:rotate-180"
                      aria-hidden="true"
                    />
                  </summary>
                  <div className="mt-2 bg-white rounded-xl border border-slate-200/90 divide-y divide-slate-100">
                    {publicSummary.races.map((race, idx) => (
                      <div key={race.id} className="px-4 py-3">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          {idx + 1}. {race.position_title}
                        </p>
                        <div className="mt-1 space-y-0.5">
                          {race.candidates
                            .filter((c) => c.is_active)
                            .map((cand) => (
                              <p key={cand.id} className="text-xs font-medium text-slate-800">
                                {cand.full_name}
                              </p>
                            ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}

          {/* ============================================================== */}
          {/* VIEW B: ONBOARDING / PIN RESET SESSION                         */}
          {/* ============================================================== */}
          {voterStatus &&
            (voterStatus.sessionScope === 'onboarding' ||
              voterStatus.sessionScope === 'pin_reset') && (
              <>
                {/* B1: Upload ID + Selfie ONLY (not_started while registration_open) */}
                {voterStatus.sessionScope === 'onboarding' &&
                  voterStatus.delegate.kyc_status === 'not_started' &&
                  voterStatus.election.status === 'registration_open' && (
                    <DelegateAuthFlow
                      election={voterStatus.election}
                      slug={slug}
                      initialSession={{
                        mode: 'kyc_upload',
                        delegate: voterStatus.delegate,
                      }}
                      onAuthenticated={handleAuthenticated}
                      onCancelSession={handleSignOut}
                    />
                  )}

                {/* B2: Pending 2-of-3 Electoral Committee Verification (NO PIN yet!) */}
                {voterStatus.sessionScope === 'onboarding' &&
                  isPreFreeze &&
                  (voterStatus.delegate.kyc_status === 'submitted' ||
                    voterStatus.delegate.kyc_status === 'partially_approved') && (
                    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 sm:p-7 space-y-5">
                      <div className="space-y-1">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary-700">
                          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                          Awaiting Verification ({voterStatus.approvalsCount}/
                          {voterStatus.approvalsRequired})
                        </span>
                        <h2 className="text-lg font-heading font-bold text-slate-900">
                          Identity Under Review
                        </h2>
                        <p className="text-xs text-slate-500">
                          {voterStatus.delegate.full_name} · {voterStatus.delegate.organization_name}
                        </p>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        {[1, 2].map((stepNum) => {
                          const done = voterStatus.approvalsCount >= stepNum;
                          return (
                            <div
                              key={stepNum}
                              className={`rounded-xl border px-3.5 py-3 flex items-center gap-2.5 ${
                                done
                                  ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                                  : 'bg-slate-50 border-slate-200 text-slate-600'
                              }`}
                            >
                              {done ? (
                                <CheckCircle2
                                  className="w-4 h-4 text-emerald-600 shrink-0"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Clock
                                  className="w-4 h-4 text-slate-400 shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                              <div className="text-xs">
                                <p className="font-semibold">Officer {stepNum}</p>
                                <p className="text-[11px] opacity-80">
                                  {done ? 'Approved' : 'Pending'}
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <p className="text-xs text-slate-500">
                        Once approved by 2 Electoral Officers, you will be accredited. You will set your Voting PIN once voting opens.
                      </p>

                      <button
                        type="button"
                        onClick={() => loadPortalState({ silent: true })}
                        disabled={isRefreshing}
                        className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{isRefreshing ? 'Checking...' : 'Refresh Status'}</span>
                      </button>
                    </div>
                  )}

                {/* B3: KYC Rejected — Resubmit Photos (NO PIN yet!) */}
                {voterStatus.sessionScope === 'onboarding' &&
                  isPreFreeze &&
                  voterStatus.delegate.kyc_status === 'rejected' && (
                    <KycResubmitCard
                      delegateName={voterStatus.delegate.full_name}
                      organizationName={voterStatus.delegate.organization_name}
                      delegateReason={voterStatus.delegate.rejection_reason}
                      registrationOpen={voterStatus.election.status === 'registration_open'}
                      onResubmitted={async () => {
                        await loadPortalState({ silent: true });
                      }}
                    />
                  )}

                {/* B4a: Identity Approved (2/2) BEFORE Voting Opens — PIN setup stays locked */}
                {voterStatus.delegate.kyc_status === 'approved' &&
                  (voterStatus.election.status === 'draft' ||
                    voterStatus.election.status === 'registration_open' ||
                    voterStatus.election.status === 'roll_frozen') && (
                    <div className="bg-white rounded-2xl border border-emerald-200 shadow-xs p-5 sm:p-7 space-y-5">
                      <div className="space-y-1">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                          <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                          Verified (2/2)
                        </span>
                        <h2 className="text-lg font-heading font-bold text-slate-900">
                          Verification Approved
                        </h2>
                        <p className="text-xs text-slate-500">
                          {voterStatus.delegate.full_name} · {voterStatus.delegate.organization_name}
                        </p>
                      </div>

                      <p className="text-xs text-slate-600 leading-relaxed">
                        You are accredited to vote. Keep your access code safe — once voting opens,
                        return here to create your 6-digit Voting PIN and cast your ballot.
                      </p>

                      {voterStatus.election.voting_opens_at && (
                        <p className="text-xs font-medium text-slate-700">
                          Scheduled opening: {formatTimestamp(voterStatus.election.voting_opens_at)}
                        </p>
                      )}

                      <button
                        type="button"
                        onClick={() => loadPortalState({ silent: true })}
                        disabled={isRefreshing}
                        className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{isRefreshing ? 'Checking...' : 'Check If Voting Is Open'}</span>
                      </button>
                    </div>
                  )}

                {/* B4b: Identity Approved (2/2) & Voting Open -> Create or Reset 6-Digit Voting PIN */}
                {voterStatus.delegate.kyc_status === 'approved' &&
                  voterStatus.election.status === 'voting_open' && (
                    <DelegateAuthFlow
                      election={voterStatus.election}
                      slug={slug}
                      initialSession={{
                        mode: 'pin_setup',
                        isReset: voterStatus.sessionScope === 'pin_reset',
                        delegate: voterStatus.delegate,
                      }}
                      onAuthenticated={handleAuthenticated}
                      onCancelSession={handleSignOut}
                    />
                  )}

                {/* B4c: Identity Approved (2/2) & Voting Already Closed / Certified */}
                {voterStatus.delegate.kyc_status === 'approved' &&
                  (voterStatus.election.status === 'voting_closed' ||
                    voterStatus.election.status === 'certified') && (
                    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 sm:p-7 space-y-4">
                      <div className="space-y-1">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                          <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                          {ELECTION_STATUS_LABELS[voterStatus.election.status]}
                        </span>
                        <h2 className="text-lg font-heading font-bold text-slate-900">
                          {voterStatus.election.status === 'certified'
                            ? 'Election Certified'
                            : 'Voting Has Closed'}
                        </h2>
                      </div>
                      {voterStatus.publishedResultsAvailable && (
                        <Link
                          to={resultsHref}
                          className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
                        >
                          <Award className="w-4 h-4" aria-hidden="true" />
                          <span>View Official Results</span>
                        </Link>
                      )}
                    </div>
                  )}

                {/* B5: Post-freeze unverified fallback */}
                {!isPreFreeze && voterStatus.delegate.kyc_status !== 'approved' && (
                  <div className="bg-white rounded-2xl border border-amber-200 shadow-xs p-5 sm:p-7 space-y-3">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                      <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                      Accreditation Closed
                    </span>
                    <h2 className="text-lg font-heading font-bold text-slate-900">
                      Voter Roll Locked
                    </h2>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Only delegates verified (2/2) before the voter roll closed are eligible to
                      vote.
                    </p>
                  </div>
                )}
              </>
            )}

          {/* ============================================================== */}
          {/* VIEW C: AUTHENTICATED VOTER SESSION (PIN VERIFIED)             */}
          {/* ============================================================== */}
          {voterStatus && voterStatus.sessionScope === 'voter' && (
            <>
              {/* C1: Active Ballot Wizard OR Fresh Receipt */}
              {((voterStatus.delegate.kyc_status === 'approved' &&
                voterStatus.election.status === 'voting_open' &&
                !voterStatus.hasVotedCurrentRound) ||
                viewingFreshReceipt) && (
                <>
                  {isLoadingBallot && !ballotData ? (
                    <div className="py-12 text-center space-y-3">
                      <Loader2
                        className="w-7 h-7 animate-spin text-primary-600 mx-auto"
                        aria-hidden="true"
                      />
                      <p className="text-xs font-medium text-slate-500">Loading your ballot...</p>
                    </div>
                  ) : ballotError && !ballotData ? (
                    <div className="bg-white rounded-2xl border border-rose-200 p-6 text-center space-y-4 shadow-xs">
                      <AlertTriangle className="w-8 h-8 text-rose-600 mx-auto" aria-hidden="true" />
                      <div>
                        <h2 className="text-base font-heading font-bold text-slate-900">
                          Unable to Load Ballot
                        </h2>
                        <p className="text-xs text-slate-600 mt-1">{ballotError}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => loadBallot()}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-semibold"
                      >
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    </div>
                  ) : ballotData ? (
                    <BallotWizard
                      election={voterStatus.election}
                      slug={slug}
                      roundNumber={ballotData.roundNumber}
                      races={ballotData.races}
                      delegateName={voterStatus.delegate.full_name}
                      organizationName={voterStatus.delegate.organization_name}
                      onBallotRecorded={handleBallotRecorded}
                      onFinishReceipt={handleFinishReceipt}
                    />
                  ) : null}
                </>
              )}

              {/* C2: Accredited & Ready — Waiting for Polls to Open */}
              {!viewingFreshReceipt &&
                !voterStatus.hasVotedCurrentRound &&
                voterStatus.delegate.kyc_status === 'approved' &&
                (voterStatus.election.status === 'draft' ||
                  voterStatus.election.status === 'registration_open' ||
                  voterStatus.election.status === 'roll_frozen') && (
                  <div className="bg-white rounded-2xl border border-emerald-200 shadow-xs p-5 sm:p-7 space-y-5">
                    <div className="space-y-1">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                        <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                        Verified &amp; Ready (2/2)
                      </span>
                      <h2 className="text-lg font-heading font-bold text-slate-900">
                        Waiting for Polls to Open
                      </h2>
                      <p className="text-xs text-slate-500">
                        {voterStatus.delegate.full_name} · {voterStatus.delegate.organization_name}
                      </p>
                    </div>

                    <p className="text-xs text-slate-500">
                      Your ballot will appear here once voting opens.
                    </p>

                    {voterStatus.election.voting_opens_at && (
                      <p className="text-xs font-medium text-slate-700">
                        Scheduled opening: {formatTimestamp(voterStatus.election.voting_opens_at)}
                      </p>
                    )}

                    <button
                      type="button"
                      onClick={() => loadPortalState({ silent: true })}
                      disabled={isRefreshing}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{isRefreshing ? 'Checking...' : 'Check If Polls Are Open'}</span>
                    </button>
                  </div>
                )}

              {/* C3: Ballot Recorded */}
              {!viewingFreshReceipt && voterStatus.hasVotedCurrentRound && (
                <div className="bg-white rounded-2xl border border-emerald-200 shadow-xs p-5 sm:p-7 space-y-5">
                  <div className="space-y-1">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      Round {voterStatus.election.current_round}
                    </span>
                    <h2 className="text-lg font-heading font-bold text-slate-900">
                      Ballot Recorded
                    </h2>
                    <p className="text-xs text-slate-500">
                      {voterStatus.delegate.full_name} · {voterStatus.delegate.organization_name}
                    </p>
                  </div>

                  {voterStatus.votedAt && (
                    <p className="text-xs text-slate-500">
                      Recorded {formatTimestamp(voterStatus.votedAt)}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5">
                    {voterStatus.publishedResultsAvailable && (
                      <Link
                        to={resultsHref}
                        className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
                      >
                        <Award className="w-4 h-4" aria-hidden="true" />
                        <span>View Official Results</span>
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => loadPortalState({ silent: true })}
                      disabled={isRefreshing}
                      className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>Refresh</span>
                    </button>
                  </div>
                </div>
              )}

              {/* C4: Voting Closed / Certified (did not cast ballot) */}
              {!viewingFreshReceipt &&
                !voterStatus.hasVotedCurrentRound &&
                voterStatus.delegate.kyc_status === 'approved' &&
                (voterStatus.election.status === 'voting_closed' ||
                  voterStatus.election.status === 'certified') && (
                  <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 sm:p-7 space-y-4">
                    <div className="space-y-1">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                        <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                        {ELECTION_STATUS_LABELS[voterStatus.election.status]}
                      </span>
                      <h2 className="text-lg font-heading font-bold text-slate-900">
                        {voterStatus.election.status === 'certified'
                          ? 'Election Certified'
                          : 'Voting Has Closed'}
                      </h2>
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">
                      {voterStatus.election.status === 'certified'
                        ? 'The Electoral Committee has certified the results for this round.'
                        : 'Voting has closed. The Electoral Committee is unsealing and certifying the ballot box.'}
                    </p>

                    {voterStatus.publishedResultsAvailable && (
                      <Link
                        to={resultsHref}
                        className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
                      >
                        <Award className="w-4 h-4" aria-hidden="true" />
                        <span>View Official Results</span>
                      </Link>
                    )}
                  </div>
                )}

              {/* C5: Legacy edge fallback if a voter-scoped session is somehow unapproved */}
              {!viewingFreshReceipt &&
                !voterStatus.hasVotedCurrentRound &&
                voterStatus.delegate.kyc_status !== 'approved' && (
                  <div className="bg-white rounded-2xl border border-amber-200 shadow-xs p-5 sm:p-7 space-y-3">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
                      <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                      Not Accredited
                    </span>
                    <h2 className="text-lg font-heading font-bold text-slate-900">
                      Verification Required
                    </h2>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Your account does not have 2/2 Electoral Committee approval for voting.
                    </p>
                  </div>
                )}
            </>
          )}
        </div>
      )}
    </VotingShell>
  );
};

export default VotingPortalPage;
