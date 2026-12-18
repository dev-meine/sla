import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Award,
  Camera,
  CheckCircle2,
  ChevronDown,
  Clock,
  Eye,
  FileImage,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Upload,
  Users,
  Vote,
} from 'lucide-react';
import VotingShell from '../components/elections/VotingShell';
import DelegateAuthFlow from '../components/elections/DelegateAuthFlow';
import BallotWizard from '../components/elections/BallotWizard';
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
import { formatPhoneDisplay } from '../lib/phone';
import { optimizeImageFile } from '../utils/imageOptimizer';
import {
  ELECTION_STATUS_LABELS,
  KYC_STATUS_LABELS,
  ORGANIZATION_CATEGORY_LABELS,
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
    throw new Error('Unsupported image format. Please upload a JPEG, PNG, or WebP photo.');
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
  delegateReason: string | null;
  registrationOpen: boolean;
  onResubmitted: () => Promise<void>;
}

const KycResubmitCard: React.FC<KycResubmitCardProps> = ({
  delegateReason,
  registrationOpen,
  onResubmitted,
}) => {
  const [idPhoto, setIdPhoto] = useState<PreparedResubmitPhoto | null>(null);
  const [selfiePhoto, setSelfiePhoto] = useState<PreparedResubmitPhoto | null>(null);
  const [isProcessingId, setIsProcessingId] = useState(false);
  const [isProcessingSelfie, setIsProcessingSelfie] = useState(false);
  const [uploadStage, setUploadStage] = useState<
    null | 'urls' | 'id' | 'selfie' | 'submitting'
  >(null);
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
  const selfieCameraRef = useRef<HTMLInputElement>(null);
  const selfieGalleryRef = useRef<HTMLInputElement>(null);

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

  const handleSelectPhoto = async (
    kind: 'id' | 'selfie',
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    if (kind === 'id') setIsProcessingId(true);
    else setIsProcessingSelfie(true);

    try {
      const prepared = await prepareKycResubmitPhoto(file);
      if (kind === 'id') {
        setIdPhoto(prepared);
        setUploadedPaths((prev) => ({ ...prev, idPath: null, idRef: null }));
      } else {
        setSelfiePhoto(prepared);
        setUploadedPaths((prev) => ({ ...prev, selfiePath: null, selfieRef: null }));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to process image.');
    } finally {
      if (kind === 'id') setIsProcessingId(false);
      else setIsProcessingSelfie(false);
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
      if (err instanceof ElectionApiError) {
        setErrorMsg(err.message);
      } else if (err instanceof Error) {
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
    <div className="bg-white rounded-2xl border border-rose-200 shadow-sm overflow-hidden">
      <div className="bg-rose-600 text-white px-5 sm:px-6 py-4 flex items-start gap-3">
        <AlertTriangle className="w-6 h-6 shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-rose-100">
            Electoral Committee Notice
          </p>
          <h2 className="text-lg sm:text-xl font-heading font-bold text-white mt-0.5">
            Verification Photos Require Resubmission
          </h2>
        </div>
      </div>

      <div className="p-5 sm:p-6 space-y-5">
        <div className="rounded-xl bg-rose-50 border border-rose-200 p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-rose-700">
            Reason Provided by Electoral Committee
          </p>
          <p className="text-sm font-medium text-rose-950 mt-1 leading-relaxed">
            {delegateReason ||
              'The uploaded ID document or selfie could not be clearly verified. Please upload clearer photos.'}
          </p>
        </div>

        {!registrationOpen ? (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 text-sm text-slate-700 leading-relaxed">
            Accreditation registration is currently closed and the voter roll is locked. If you
            believe this is in error, please contact the SLA Electoral Committee directly.
          </div>
        ) : (
          <form onSubmit={handleResubmit} className="space-y-5" noValidate>
            {inAppBrowser && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 flex items-start gap-2.5 text-xs text-amber-950">
                <Smartphone className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                <p>
                  Opened inside {inAppBrowser}. For live camera verification, tap{' '}
                  <span className="font-bold">⋮</span> →{' '}
                  <span className="font-semibold">Open in Chrome or Safari</span>, or use Choose
                  from Gallery.
                </p>
              </div>
            )}

            {/* Replacement ID */}
            <div className="space-y-2">
              <label className="block text-sm font-semibold text-slate-900">
                1. New Government-Issued Photo ID <span className="text-rose-600">*</span>
              </label>
              <input
                ref={idCameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => handleSelectPhoto('id', e)}
                className="sr-only"
              />
              <input
                ref={idGalleryRef}
                type="file"
                accept="image/*"
                onChange={(e) => handleSelectPhoto('id', e)}
                className="sr-only"
              />

              {idPhoto ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-center gap-3.5">
                  <img
                    src={idPhoto.previewUrl}
                    alt="Replacement ID preview"
                    className="w-24 h-20 object-cover rounded-lg border border-slate-200 bg-white shrink-0"
                  />
                  <div className="flex-1 min-w-0 text-xs space-y-1.5">
                    <p className="font-semibold text-slate-900 truncate">{idPhoto.file.name}</p>
                    <p className="text-slate-600">
                      Ready · {formatBytes(idPhoto.compressedBytes)}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => idCameraRef.current?.click()}
                        className="px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700"
                      >
                        Retake
                      </button>
                      <button
                        type="button"
                        onClick={() => idGalleryRef.current?.click()}
                        className="px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700"
                      >
                        Choose File
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={isProcessingId}
                    onClick={() => idCameraRef.current?.click()}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border-2 border-dashed border-primary-300 bg-primary-50/50 hover:bg-primary-50 text-primary-700 text-sm font-semibold"
                  >
                    {isProcessingId ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Camera className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>{isProcessingId ? 'Compressing...' : 'Take Photo of ID'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isProcessingId}
                    onClick={() => idGalleryRef.current?.click()}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
                  >
                    <FileImage className="w-4 h-4" aria-hidden="true" />
                    <span>Choose from Gallery</span>
                  </button>
                </div>
              )}
            </div>

            {/* Replacement Selfie */}
            <div className="space-y-2">
              <label className="block text-sm font-semibold text-slate-900">
                2. New Live Selfie Photo <span className="text-rose-600">*</span>
              </label>
              <input
                ref={selfieCameraRef}
                type="file"
                accept="image/*"
                capture="user"
                onChange={(e) => handleSelectPhoto('selfie', e)}
                className="sr-only"
              />
              <input
                ref={selfieGalleryRef}
                type="file"
                accept="image/*"
                onChange={(e) => handleSelectPhoto('selfie', e)}
                className="sr-only"
              />

              {selfiePhoto ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-center gap-3.5">
                  <img
                    src={selfiePhoto.previewUrl}
                    alt="Replacement selfie preview"
                    className="w-20 h-20 object-cover rounded-lg border border-slate-200 bg-white shrink-0"
                  />
                  <div className="flex-1 min-w-0 text-xs space-y-1.5">
                    <p className="font-semibold text-slate-900 truncate">{selfiePhoto.file.name}</p>
                    <p className="text-slate-600">
                      Ready · {formatBytes(selfiePhoto.compressedBytes)}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => selfieCameraRef.current?.click()}
                        className="px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700"
                      >
                        Retake
                      </button>
                      <button
                        type="button"
                        onClick={() => selfieGalleryRef.current?.click()}
                        className="px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700"
                      >
                        Choose File
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={isProcessingSelfie}
                    onClick={() => selfieCameraRef.current?.click()}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border-2 border-dashed border-primary-300 bg-primary-50/50 hover:bg-primary-50 text-primary-700 text-sm font-semibold"
                  >
                    {isProcessingSelfie ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Camera className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>{isProcessingSelfie ? 'Compressing...' : 'Take Live Selfie'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isProcessingSelfie}
                    onClick={() => selfieGalleryRef.current?.click()}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
                  >
                    <Upload className="w-4 h-4" aria-hidden="true" />
                    <span>Choose from Gallery</span>
                  </button>
                </div>
              )}
            </div>

            {uploadStage && (
              <div className="rounded-xl bg-primary-50 border border-primary-200 px-4 py-3 flex items-center gap-2.5 text-xs sm:text-sm text-primary-900 font-medium">
                <Loader2 className="w-4 h-4 animate-spin text-primary-600 shrink-0" aria-hidden="true" />
                <span>
                  {uploadStage === 'urls' && 'Preparing secure upload links...'}
                  {uploadStage === 'id' && 'Uploading replacement Government ID (1 of 2)...'}
                  {uploadStage === 'selfie' && 'Uploading replacement Selfie (2 of 2)...'}
                  {uploadStage === 'submitting' && 'Submitting updated KYC package...'}
                </span>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 text-xs sm:text-sm text-rose-900 font-medium"
              >
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={!idPhoto || !selfiePhoto || isSubmitting}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Uploading Replacement Photos...</span>
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>Submit Replacement Verification Photos</span>
                </>
              )}
            </button>
          </form>
        )}
      </div>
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
          setSessionNotice('Your delegate session has expired. Please sign in again.');
          return;
        }
        setBallotError(err.message);
      } else {
        setBallotError('Unable to load the official ballot. Check your connection and retry.');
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
              setSessionNotice('Your previous delegate session expired. Please sign in again.');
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
          setPageError('Unable to reach the SLA Voting Portal. Please try again.');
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

  // Automatically load ballot when delegate is accredited, voting is open, and hasn't voted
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
  const observerHref = resolvedSlug ? `/vote/observer/${resolvedSlug}` : '/vote/observer';
  const resultsHref = resolvedSlug ? `/vote/results/${resolvedSlug}` : '/vote/results';

  const isAuthenticated = Boolean(voterStatus);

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
      onCountdownElapsed={() => {
        if (!viewingFreshReceipt) {
          void loadPortalState({ silent: true });
        }
      }}
    >
      {/* Initial Loading State */}
      {isInitialLoading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3 shadow-sm">
          <Loader2 className="w-8 h-8 animate-spin text-primary-600 mx-auto" aria-hidden="true" />
          <p className="text-sm font-medium text-slate-600">
            Loading Sierra Leone Aquatics Voting Portal...
          </p>
        </div>
      ) : pageError && !activeElection ? (
        /* Unrecoverable Load Error */
        <div className="bg-white rounded-2xl border border-rose-200 p-6 sm:p-8 text-center space-y-4 shadow-sm">
          <AlertTriangle className="w-10 h-10 text-rose-600 mx-auto" aria-hidden="true" />
          <div>
            <h2 className="text-lg font-heading font-bold text-slate-900">
              Connection Interrupted
            </h2>
            <p className="text-sm text-slate-600 mt-1">{pageError}</p>
          </div>
          <button
            type="button"
            onClick={() => loadPortalState()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      ) : !activeElection ? (
        /* No Election Configured */
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3 shadow-sm">
          <Vote className="w-10 h-10 text-slate-400 mx-auto" aria-hidden="true" />
          <h2 className="text-xl font-heading font-bold text-slate-900">
            No Active Election Found
          </h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            There is currently no active General Assembly election available at this address. Please
            check back once announced by the SLA Electoral Committee.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Non-blocking Session Notice or Error */}
          {sessionNotice && (
            <div
              role="status"
              className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs sm:text-sm text-amber-950 font-medium flex items-center gap-2.5"
            >
              <Clock className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
              <span>{sessionNotice}</span>
            </div>
          )}

          {pageError && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-xs sm:text-sm text-rose-900 font-medium flex items-center justify-between gap-3"
            >
              <span>{pageError}</span>
              <button
                type="button"
                onClick={() => loadPortalState({ silent: true })}
                className="shrink-0 text-xs font-bold underline"
              >
                Retry
              </button>
            </div>
          )}

          {/* ============================================================== */}
          {/* VIEW A: SIGNED OUT — ELECTION OVERVIEW + DELEGATE AUTH FLOW    */}
          {/* ============================================================== */}
          {!voterStatus && (
            <>
              {/* Official Results Published Banner */}
              {publicSummary && publicSummary.publishedRounds.length > 0 && (
                <div className="rounded-2xl bg-emerald-600 text-white p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 shadow-sm">
                  <div className="flex items-start gap-3">
                    <Award className="w-6 h-6 text-emerald-100 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-emerald-100">
                        Official Electoral Committee Release
                      </p>
                      <h2 className="text-base sm:text-lg font-heading font-bold text-white">
                        Certified Election Results Are Now Published
                      </h2>
                    </div>
                  </div>
                  <Link
                    to={resultsHref}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-white text-emerald-800 hover:bg-emerald-50 text-sm font-bold shrink-0 transition-colors"
                  >
                    <span>View Certified Results</span>
                  </Link>
                </div>
              )}

              {/* Election Overview Summary Card */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-primary-600">
                      Official Remote Voting Portal
                    </p>
                    <h2 className="text-xl sm:text-2xl font-heading font-bold text-slate-900 mt-0.5">
                      {activeElection.title}
                    </h2>
                    {activeElection.description && (
                      <p className="text-xs sm:text-sm text-slate-600 mt-1.5 leading-relaxed">
                        {activeElection.description}
                      </p>
                    )}
                  </div>
                </div>

                {publicSummary && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Eligible Members
                      </p>
                      <p className="text-xl font-heading font-bold text-slate-900 mt-0.5 tabular-nums">
                        {publicSummary.stats.total_eligible_count}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Accredited (2/2)
                      </p>
                      <p className="text-xl font-heading font-bold text-primary-700 mt-0.5 tabular-nums">
                        {publicSummary.stats.accredited_count}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Quorum ({activeElection.quorum_percentage}%)
                      </p>
                      <p className="text-xl font-heading font-bold text-slate-900 mt-0.5 tabular-nums">
                        {publicSummary.stats.quorum_required}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Positions
                      </p>
                      <p className="text-xl font-heading font-bold text-slate-900 mt-0.5 tabular-nums">
                        {publicSummary.races.length}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Auth Flow OR Draft Lock Card */}
              {activeElection.status === 'draft' ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 text-center space-y-3 shadow-sm">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-600 flex items-center justify-center mx-auto">
                    <Clock className="w-6 h-6" aria-hidden="true" />
                  </div>
                  <h3 className="text-lg font-heading font-bold text-slate-900">
                    Accreditation Has Not Opened Yet
                  </h3>
                  <p className="text-sm text-slate-600 max-w-md mx-auto leading-relaxed">
                    The Secretariat is finalizing nominations and the accredited delegate roster.
                    Delegate onboarding will unlock automatically once two Electoral Officers open
                    registration.
                  </p>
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

              {/* Collapsible Ballot Positions Preview */}
              {publicSummary && publicSummary.races.length > 0 && (
                <details className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden group">
                  <summary className="px-5 sm:px-6 py-4 cursor-pointer list-none flex items-center justify-between gap-3 hover:bg-slate-50 transition-colors">
                    <div className="flex items-center gap-2.5">
                      <Users className="w-4 h-4 text-primary-600" aria-hidden="true" />
                      <span className="text-sm font-heading font-bold text-slate-900">
                        View Official Positions &amp; Nominees ({publicSummary.races.length})
                      </span>
                    </div>
                    <ChevronDown
                      className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180"
                      aria-hidden="true"
                    />
                  </summary>
                  <div className="border-t border-slate-100 divide-y divide-slate-100">
                    {publicSummary.races.map((race, idx) => (
                      <div key={race.id} className="px-5 sm:px-6 py-3.5">
                        <p className="text-xs font-bold uppercase tracking-wider text-primary-700">
                          {idx + 1}. {race.position_title}
                        </p>
                        <div className="mt-1.5 space-y-1">
                          {race.candidates.filter((c) => c.is_active).map((cand) => (
                            <div key={cand.id} className="text-sm text-slate-800">
                              <span className="font-semibold">{cand.full_name}</span>
                              {(cand.nominated_by || cand.seconded_by) && (
                                <span className="text-xs text-slate-500 block sm:inline sm:ml-2">
                                  {cand.nominated_by && `Nominated by ${cand.nominated_by}`}
                                  {cand.nominated_by && cand.seconded_by && ' · '}
                                  {cand.seconded_by && `Seconded by ${cand.seconded_by}`}
                                </span>
                              )}
                            </div>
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
          {/* VIEW B: ONBOARDING OR PIN RESET SESSION                        */}
          {/* ============================================================== */}
          {voterStatus &&
            (voterStatus.sessionScope === 'onboarding' ||
              voterStatus.sessionScope === 'pin_reset') && (
              <DelegateAuthFlow
                election={voterStatus.election}
                slug={slug}
                initialSession={{
                  scope: voterStatus.sessionScope,
                  delegate: voterStatus.delegate,
                }}
                onAuthenticated={handleAuthenticated}
                onCancelSession={handleSignOut}
              />
            )}

          {/* ============================================================== */}
          {/* VIEW C: AUTHENTICATED VOTER SESSION                            */}
          {/* ============================================================== */}
          {voterStatus && voterStatus.sessionScope === 'voter' && (
            <>
              {/* C1: Active Ballot Wizard OR Fresh One-Time Receipt Screen */}
              {((voterStatus.delegate.kyc_status === 'approved' &&
                voterStatus.election.status === 'voting_open' &&
                !voterStatus.hasVotedCurrentRound) ||
                viewingFreshReceipt) && (
                <>
                  {isLoadingBallot && !ballotData ? (
                    <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3 shadow-sm">
                      <Loader2
                        className="w-8 h-8 animate-spin text-primary-600 mx-auto"
                        aria-hidden="true"
                      />
                      <p className="text-sm font-medium text-slate-600">
                        Loading your official Round {voterStatus.election.current_round} ballot...
                      </p>
                    </div>
                  ) : ballotError && !ballotData ? (
                    <div className="bg-white rounded-2xl border border-rose-200 p-6 text-center space-y-4 shadow-sm">
                      <AlertTriangle className="w-9 h-9 text-rose-600 mx-auto" aria-hidden="true" />
                      <div>
                        <h2 className="text-lg font-heading font-bold text-slate-900">
                          Unable to Load Ballot
                        </h2>
                        <p className="text-sm text-slate-600 mt-1">{ballotError}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => loadBallot()}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold"
                      >
                        <RefreshCw className="w-4 h-4" aria-hidden="true" />
                        <span>Retry Loading Ballot</span>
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

              {/* C2: KYC Pending Review (0/2 or 1/2 Approved — pre-freeze only) */}
              {!viewingFreshReceipt &&
                !voterStatus.hasVotedCurrentRound &&
                (voterStatus.election.status === 'draft' ||
                  voterStatus.election.status === 'registration_open') &&
                (voterStatus.delegate.kyc_status === 'submitted' ||
                  voterStatus.delegate.kyc_status === 'partially_approved') && (
                  <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                    <div className="bg-primary-600 text-white px-5 sm:px-6 py-5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wider text-primary-100">
                            Electoral Committee Review
                          </p>
                          <h2 className="text-xl font-heading font-bold text-white mt-0.5">
                            Accreditation Pending ({voterStatus.approvalsCount}/
                            {voterStatus.approvalsRequired})
                          </h2>
                        </div>
                        <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-bold bg-white/15 text-white border border-white/25 shrink-0">
                          {KYC_STATUS_LABELS[voterStatus.delegate.kyc_status]}
                        </span>
                      </div>
                    </div>

                    <div className="p-5 sm:p-6 space-y-6">
                      {/* Delegate Profile Strip */}
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4">
                        <p className="text-base font-bold text-slate-900">
                          {voterStatus.delegate.full_name}
                        </p>
                        <p className="text-sm font-medium text-slate-700">
                          {voterStatus.delegate.organization_name}
                        </p>
                        <p className="text-xs text-slate-500 mt-1">
                          {ORGANIZATION_CATEGORY_LABELS[voterStatus.delegate.organization_category]}{' '}
                          · {formatPhoneDisplay(voterStatus.delegate.phone_e164)}
                        </p>
                      </div>

                      {/* 2-Step Independent Electoral Officer Verification Visual */}
                      <div className="space-y-3">
                        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                          2-of-3 Independent Electoral Committee Checks
                        </p>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {[1, 2].map((stepNum) => {
                            const isApproved = voterStatus.approvalsCount >= stepNum;
                            return (
                              <div
                                key={stepNum}
                                className={`rounded-xl border p-4 flex items-center gap-3 ${
                                  isApproved
                                    ? 'bg-emerald-50/70 border-emerald-200'
                                    : 'bg-slate-50 border-slate-200'
                                }`}
                              >
                                <div
                                  className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                                    isApproved
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-white border border-slate-300 text-slate-400'
                                  }`}
                                >
                                  {isApproved ? (
                                    <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                                  ) : (
                                    <Clock className="w-4 h-4" aria-hidden="true" />
                                  )}
                                </div>
                                <div>
                                  <p className="text-sm font-bold text-slate-900">
                                    Officer Check {stepNum} of {voterStatus.approvalsRequired}
                                  </p>
                                  <p
                                    className={`text-xs font-medium ${
                                      isApproved ? 'text-emerald-700' : 'text-slate-500'
                                    }`}
                                  >
                                    {isApproved
                                      ? 'Identity verified ✓'
                                      : 'Awaiting independent review'}
                                  </p>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                        Your Government ID, live selfie, and personal 6-digit Voting PIN have been
                        received securely. Two independent Electoral Officers must approve your
                        documents before you can cast a ballot. You may close this page and sign
                        back in anytime using your phone number and 6-digit PIN.
                      </p>

                      <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                        <button
                          type="button"
                          onClick={() => loadPortalState({ silent: true })}
                          disabled={isRefreshing}
                          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                        >
                          <RefreshCw
                            className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          <span>{isRefreshing ? 'Checking...' : 'Refresh Accreditation Status'}</span>
                        </button>
                        <Link
                          to={observerHref}
                          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
                        >
                          <Eye className="w-4 h-4 text-primary-600" aria-hidden="true" />
                          <span>Observer Monitor</span>
                        </Link>
                      </div>
                    </div>
                  </div>
                )}

              {/* C3: KYC Rejected + Inline Resubmission (pre-freeze only) */}
              {!viewingFreshReceipt &&
                !voterStatus.hasVotedCurrentRound &&
                (voterStatus.election.status === 'draft' ||
                  voterStatus.election.status === 'registration_open') &&
                voterStatus.delegate.kyc_status === 'rejected' && (
                <KycResubmitCard
                  delegateReason={voterStatus.delegate.rejection_reason}
                  registrationOpen={voterStatus.election.status === 'registration_open'}
                  onResubmitted={async () => {
                    await loadPortalState({ silent: true });
                  }}
                />
              )}

              {/* C4: Accredited & Waiting (Registration Open or Roll Frozen before Voting Opens) */}
              {!viewingFreshReceipt &&
                !voterStatus.hasVotedCurrentRound &&
                voterStatus.delegate.kyc_status === 'approved' &&
                (voterStatus.election.status === 'draft' ||
                  voterStatus.election.status === 'registration_open' ||
                  voterStatus.election.status === 'roll_frozen') && (
                  <div className="bg-white rounded-2xl border border-emerald-200 shadow-sm overflow-hidden">
                    <div className="bg-emerald-600 text-white px-5 sm:px-6 py-5 flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <ShieldCheck className="w-7 h-7 text-white shrink-0 mt-0.5" aria-hidden="true" />
                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wider text-emerald-100">
                            Electoral Committee Verified
                          </p>
                          <h2 className="text-xl font-heading font-bold text-white mt-0.5">
                            Accredited &amp; Ready to Vote (2/2 Approved ✓)
                          </h2>
                        </div>
                      </div>
                    </div>

                    <div className="p-5 sm:p-6 space-y-5">
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div>
                          <p className="text-base font-bold text-slate-900">
                            {voterStatus.delegate.full_name}
                          </p>
                          <p className="text-sm font-medium text-slate-700">
                            {voterStatus.delegate.organization_name}
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {
                              ORGANIZATION_CATEGORY_LABELS[
                                voterStatus.delegate.organization_category
                              ]
                            }{' '}
                            · {formatPhoneDisplay(voterStatus.delegate.phone_e164)}
                          </p>
                        </div>
                        <span className="self-start sm:self-center inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          2/2 Approved
                        </span>
                      </div>

                      <div className="rounded-xl bg-primary-50/70 border border-primary-100 p-4 text-sm text-primary-950 space-y-1.5 leading-relaxed">
                        <p className="font-bold">
                          Current Phase: {ELECTION_STATUS_LABELS[voterStatus.election.status]}
                        </p>
                        <p className="text-primary-900 text-xs sm:text-sm">
                          {voterStatus.election.status === 'registration_open'
                            ? 'Your accreditation is complete. Once the Electoral Committee freezes the voter roll and opens the polls, your secret ballot will appear here automatically.'
                            : 'The accredited voter roll is now frozen and locked. Your secret ballot will unlock as soon as two Electoral Officers open voting.'}
                        </p>
                        {voterStatus.election.voting_opens_at && (
                          <p className="text-xs font-semibold text-primary-800 pt-1">
                            Scheduled opening: {formatTimestamp(voterStatus.election.voting_opens_at)}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                        <button
                          type="button"
                          onClick={() => loadPortalState({ silent: true })}
                          disabled={isRefreshing}
                          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors disabled:opacity-60"
                        >
                          <RefreshCw
                            className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          <span>{isRefreshing ? 'Checking...' : 'Check If Polls Are Open'}</span>
                        </button>
                        <Link
                          to={observerHref}
                          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
                        >
                          <Eye className="w-4 h-4 text-primary-600" aria-hidden="true" />
                          <span>Observer Monitor</span>
                        </Link>
                      </div>
                    </div>
                  </div>
                )}

              {/* C5: Ballot Recorded ✓ Screen (Already Voted in Current Round) */}
              {!viewingFreshReceipt && voterStatus.hasVotedCurrentRound && (
                <div className="bg-white rounded-2xl border border-emerald-200 shadow-sm overflow-hidden">
                  <div className="bg-emerald-600 text-white px-5 sm:px-6 py-5 flex items-start gap-3">
                    <CheckCircle2 className="w-7 h-7 text-white shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-emerald-100">
                        Round {voterStatus.election.current_round} Participation Confirmed
                      </p>
                      <h2 className="text-xl sm:text-2xl font-heading font-bold text-white mt-0.5">
                        Ballot Recorded ✓
                      </h2>
                    </div>
                  </div>

                  <div className="p-5 sm:p-6 space-y-5">
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-1">
                      <p className="text-base font-bold text-slate-900">
                        {voterStatus.delegate.full_name}
                      </p>
                      <p className="text-sm font-medium text-slate-700">
                        {voterStatus.delegate.organization_name}
                      </p>
                      {voterStatus.votedAt && (
                        <p className="text-xs text-emerald-700 font-semibold pt-1">
                          Participation recorded on {formatTimestamp(voterStatus.votedAt)}
                        </p>
                      )}
                    </div>

                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex items-start gap-3 text-xs sm:text-sm text-slate-600 leading-relaxed">
                      <Lock className="w-5 h-5 text-primary-600 shrink-0 mt-0.5" aria-hidden="true" />
                      <p>
                        Your anonymous ballot is sealed in the Round{' '}
                        {voterStatus.election.current_round} ballot box. No Electoral Officer,
                        administrator, or delegate can view how you voted. Once voting closes and
                        official results are published, you can verify your one-time receipt code on
                        the Official Results page.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                      {voterStatus.publishedResultsAvailable && (
                        <Link
                          to={resultsHref}
                          className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-sm"
                        >
                          <Award className="w-4 h-4" aria-hidden="true" />
                          <span>View Official Certified Results</span>
                        </Link>
                      )}
                      <Link
                        to={observerHref}
                        className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold"
                      >
                        <Eye className="w-4 h-4" aria-hidden="true" />
                        <span>Live Observer Monitor</span>
                      </Link>
                      {!voterStatus.publishedResultsAvailable && (
                        <Link
                          to={resultsHref}
                          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
                        >
                          <Award className="w-4 h-4 text-primary-600" aria-hidden="true" />
                          <span>Results Page</span>
                        </Link>
                      )}
                      <button
                        type="button"
                        onClick={() => loadPortalState({ silent: true })}
                        disabled={isRefreshing}
                        className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold disabled:opacity-60"
                      >
                        <RefreshCw
                          className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>Refresh</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* C6A: Voter Roll Frozen — Not Accredited (any post-freeze phase with kyc_status !== 'approved') */}
              {!viewingFreshReceipt &&
                !voterStatus.hasVotedCurrentRound &&
                (voterStatus.election.status === 'roll_frozen' ||
                  voterStatus.election.status === 'voting_open' ||
                  voterStatus.election.status === 'voting_closed' ||
                  voterStatus.election.status === 'certified') &&
                voterStatus.delegate.kyc_status !== 'approved' && (
                  <div className="bg-white rounded-2xl border border-amber-200 shadow-sm overflow-hidden">
                    <div className="bg-amber-600 text-white px-5 sm:px-6 py-5 flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <Lock className="w-6 h-6 text-white shrink-0 mt-0.5" aria-hidden="true" />
                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wider text-amber-100">
                            {ELECTION_STATUS_LABELS[voterStatus.election.status]} · Round{' '}
                            {voterStatus.election.current_round}
                          </p>
                          <h2 className="text-xl font-heading font-bold text-white mt-0.5">
                            Voter Roll Frozen — Not Accredited
                          </h2>
                        </div>
                      </div>
                      <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-bold bg-white/15 text-white border border-white/25 shrink-0">
                        {KYC_STATUS_LABELS[voterStatus.delegate.kyc_status]}
                      </span>
                    </div>

                    <div className="p-5 sm:p-6 space-y-5">
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-4">
                        <p className="text-base font-bold text-slate-900">
                          {voterStatus.delegate.full_name}
                        </p>
                        <p className="text-sm font-medium text-slate-700">
                          {voterStatus.delegate.organization_name}
                        </p>
                        <p className="text-xs text-slate-500 mt-1">
                          {ORGANIZATION_CATEGORY_LABELS[voterStatus.delegate.organization_category]}{' '}
                          · {formatPhoneDisplay(voterStatus.delegate.phone_e164)}
                        </p>
                      </div>

                      <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 space-y-2 text-xs sm:text-sm text-amber-950 leading-relaxed">
                        <p className="font-semibold">
                          The accredited voter roll has been frozen by the Electoral Committee
                          {voterStatus.election.roll_frozen_at
                            ? ` (${formatTimestamp(voterStatus.election.roll_frozen_at)})`
                            : ''}
                          .
                        </p>
                        <p className="text-amber-900">
                          {voterStatus.delegate.kyc_status === 'submitted' ||
                          voterStatus.delegate.kyc_status === 'partially_approved'
                            ? `Your KYC verification had ${voterStatus.approvalsCount} of ${voterStatus.approvalsRequired} Electoral Officer approvals when the voter roll was locked. Only delegates with 2/2 approval prior to roll freeze are eligible to cast a ballot.`
                            : voterStatus.delegate.kyc_status === 'rejected'
                            ? 'Your verification submission was not approved before the voter roll was locked, and resubmissions are now closed.'
                            : 'Accreditation was not completed before the voter roll was locked. Only delegates with 2/2 Electoral Officer approval prior to roll freeze may cast a ballot.'}
                        </p>
                      </div>

                      {voterStatus.delegate.kyc_status === 'rejected' &&
                        voterStatus.delegate.rejection_reason && (
                          <div className="rounded-xl bg-rose-50 border border-rose-200 p-4">
                            <p className="text-xs font-semibold uppercase tracking-wider text-rose-700">
                              Electoral Committee Rejection Reason
                            </p>
                            <p className="text-sm font-medium text-rose-950 mt-1 leading-relaxed">
                              {voterStatus.delegate.rejection_reason}
                            </p>
                          </div>
                        )}

                      <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                        {voterStatus.publishedResultsAvailable && (
                          <Link
                            to={resultsHref}
                            className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-sm"
                          >
                            <Award className="w-4 h-4" aria-hidden="true" />
                            <span>View Official Certified Results</span>
                          </Link>
                        )}
                        <Link
                          to={observerHref}
                          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold"
                        >
                          <Eye className="w-4 h-4" aria-hidden="true" />
                          <span>Live Observer Monitor</span>
                        </Link>
                        <button
                          type="button"
                          onClick={() => loadPortalState({ silent: true })}
                          disabled={isRefreshing}
                          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold disabled:opacity-60"
                        >
                          <RefreshCw
                            className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          <span>Refresh</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

              {/* C6B: Voting Closed / Certified (accredited delegate who did not cast a ballot) */}
              {!viewingFreshReceipt &&
                !voterStatus.hasVotedCurrentRound &&
                voterStatus.delegate.kyc_status === 'approved' &&
                (voterStatus.election.status === 'voting_closed' ||
                  voterStatus.election.status === 'certified') && (
                  <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5 shadow-sm">
                    <div className="flex items-start gap-3">
                      <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                        <Lock className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                          {ELECTION_STATUS_LABELS[voterStatus.election.status]} · Round{' '}
                          {voterStatus.election.current_round}
                        </p>
                        <h2 className="text-xl font-heading font-bold text-slate-900 mt-0.5">
                          {voterStatus.election.status === 'certified'
                            ? 'Election Round Certified'
                            : 'Voting Window Has Closed'}
                        </h2>
                        <p className="text-sm text-slate-600 mt-1 leading-relaxed">
                          {voterStatus.election.status === 'certified'
                            ? `The Electoral Committee has unsealed and certified the Round ${voterStatus.election.current_round} ballot box.`
                            : 'Voting is now closed. Two Electoral Officers are unsealing, reconciling, and certifying the ballot box.'}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
                      {voterStatus.publishedResultsAvailable && (
                        <Link
                          to={resultsHref}
                          className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-sm"
                        >
                          <Award className="w-4 h-4" aria-hidden="true" />
                          <span>View Official Certified Results</span>
                        </Link>
                      )}
                      <Link
                        to={observerHref}
                        className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
                      >
                        <Eye className="w-4 h-4 text-primary-600" aria-hidden="true" />
                        <span>Live Observer Monitor</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => loadPortalState({ silent: true })}
                        disabled={isRefreshing}
                        className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold disabled:opacity-60"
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
            </>
          )}
        </div>
      )}
    </VotingShell>
  );
};

export default VotingPortalPage;
