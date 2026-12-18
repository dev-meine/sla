import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  FileImage,
  KeyRound,
  Loader2,
  Lock,
  Phone,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Upload,
} from 'lucide-react';
import {
  ElectionApiError,
  loginDelegateWithPin,
  requestKycUploadUrls,
  setDelegateVotingPin,
  submitDelegateKyc,
  uploadKycFileToSignedUrl,
  verifyDelegateAccessCode,
} from '../../lib/electionVoterApi';
import { formatPhoneDisplay, normalizePhoneE164 } from '../../lib/phone';
import { optimizeImageFile } from '../../utils/imageOptimizer';
import type {
  KycAllowedMimeType,
  PublicElectionInfo,
  VoterDelegateProfile,
} from '../../types/elections';

export interface DelegateAuthFlowProps {
  election: PublicElectionInfo;
  slug?: string;
  initialSession?: {
    mode: 'kyc_upload' | 'pin_setup';
    isReset?: boolean;
    delegate: VoterDelegateProfile;
  } | null;
  onAuthenticated: (result: {
    delegate: VoterDelegateProfile;
    election: PublicElectionInfo;
    hasVotedCurrentRound?: boolean;
  }) => void;
  onCancelSession?: () => void;
}

type AuthTab = 'activation' | 'pin';

interface SelectedKycPhoto {
  file: File;
  mimeType: KycAllowedMimeType;
  previewUrl: string;
  originalBytes: number;
  compressedBytes: number;
}

const ALLOWED_KYC_MIMES: readonly KycAllowedMimeType[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
];
const MAX_KYC_BYTES = 3 * 1024 * 1024;
const CROCKFORD_ACCESS_CODE_REGEX = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;

const BLOCKED_WEAK_PINS = new Set([
  '000000',
  '111111',
  '222222',
  '333333',
  '444444',
  '555555',
  '666666',
  '777777',
  '888888',
  '999999',
  '012345',
  '123456',
  '234567',
  '345678',
  '456789',
  '567890',
  '987654',
  '876543',
  '765432',
  '654321',
  '543210',
  '121212',
  '212121',
  '010101',
  '101010',
  '112233',
  '123123',
  '696969',
  '232232',
]);

function validateVotingPin(pin: string): { valid: boolean; reason: string | null } {
  if (!pin) return { valid: false, reason: null };
  if (!/^\d{6}$/.test(pin)) {
    return { valid: false, reason: 'PIN must be exactly 6 digits.' };
  }
  if (BLOCKED_WEAK_PINS.has(pin)) {
    return {
      valid: false,
      reason: 'Choose a stronger PIN (avoid sequences like 123456 or repeated digits).',
    };
  }
  if (/^(\d)\1{5}$/.test(pin) || /^(\d{2})\1{2}$/.test(pin) || /^(\d{3})\1$/.test(pin)) {
    return {
      valid: false,
      reason: 'Avoid repeating digit patterns such as 121212 or 123123.',
    };
  }
  return { valid: true, reason: null };
}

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

function formatAccessCodeInput(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (clean.length > 4) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

function formatCooldown(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

async function prepareKycImage(file: File): Promise<SelectedKycPhoto> {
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
    throw new Error('Please upload a JPEG, PNG, or WebP image.');
  }

  if (optimized.size > MAX_KYC_BYTES) {
    throw new Error(`Photo is too large (${formatBytes(optimized.size)}). Maximum size is 3 MB.`);
  }

  return {
    file: optimized,
    mimeType,
    previewUrl: URL.createObjectURL(optimized),
    originalBytes: file.size,
    compressedBytes: optimized.size,
  };
}

const DelegateAuthFlow: React.FC<DelegateAuthFlowProps> = ({
  election,
  slug,
  initialSession = null,
  onAuthenticated,
  onCancelSession,
}) => {
  const defaultTab: AuthTab =
    election.status === 'registration_open' ? 'activation' : 'pin';

  const [activeTab, setActiveTab] = useState<AuthTab>(defaultTab);
  const [phoneInput, setPhoneInput] = useState('');
  const [accessCodeInput, setAccessCodeInput] = useState('');
  const [loginPinInput, setLoginPinInput] = useState('');
  const [showLoginPin, setShowLoginPin] = useState(false);

  const [activeStep, setActiveStep] = useState<'signin' | 'kyc_upload' | 'pin_setup'>(
    initialSession ? initialSession.mode : 'signin'
  );
  const [isResetMode, setIsResetMode] = useState<boolean>(Boolean(initialSession?.isReset));
  const [activeDelegate, setActiveDelegate] = useState<VoterDelegateProfile | null>(
    initialSession ? initialSession.delegate : null
  );
  const [activeElection, setActiveElection] = useState<PublicElectionInfo>(election);

  // KYC uploads (unverified delegates ONLY — no PIN fields here)
  const [idPhoto, setIdPhoto] = useState<SelectedKycPhoto | null>(null);
  const [selfiePhoto, setSelfiePhoto] = useState<SelectedKycPhoto | null>(null);
  const [isProcessingId, setIsProcessingId] = useState(false);
  const [isProcessingSelfie, setIsProcessingSelfie] = useState(false);
  const [uploadStage, setUploadStage] = useState<
    null | 'requesting_urls' | 'uploading_id' | 'uploading_selfie' | 'saving'
  >(null);
  const [uploadedPaths, setUploadedPaths] = useState<{
    idPath: string | null;
    selfiePath: string | null;
    idFileRef: File | null;
    selfieFileRef: File | null;
  }>({
    idPath: null,
    selfiePath: null,
    idFileRef: null,
    selfieFileRef: null,
  });

  // 6-digit PIN setup (ONLY after 2/2 Electoral Committee approval!)
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showNewPin, setShowNewPin] = useState(false);
  const [showConfirmPin, setShowConfirmPin] = useState(false);

  // Request & error state
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isPermanentlyLocked, setIsPermanentlyLocked] = useState(false);
  const [canRetryUpload, setCanRetryUpload] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  const idCameraRef = useRef<HTMLInputElement>(null);
  const idGalleryRef = useRef<HTMLInputElement>(null);
  const selfieCameraRef = useRef<HTMLInputElement>(null);
  const selfieGalleryRef = useRef<HTMLInputElement>(null);

  const inAppBrowser = useMemo(() => detectInAppBrowser(), []);

  useEffect(() => {
    setActiveElection(election);
  }, [election]);

  useEffect(() => {
    if (initialSession) {
      setActiveStep(initialSession.mode);
      setIsResetMode(Boolean(initialSession.isReset));
      setActiveDelegate(initialSession.delegate);
    }
  }, [initialSession]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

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

  const normalizedPhone = useMemo(() => normalizePhoneE164(phoneInput), [phoneInput]);
  const pinValidation = useMemo(() => validateVotingPin(newPin), [newPin]);
  const pinsMatch = newPin.length === 6 && newPin === confirmPin;

  const handleApiError = (err: unknown, fallbackMessage: string) => {
    if (err instanceof ElectionApiError) {
      setErrorMsg(err.message);
      if (err.code === 'ACCOUNT_LOCKED') {
        setCooldownSeconds(0);
        setIsPermanentlyLocked(true);
        return;
      }
      setIsPermanentlyLocked(false);
      if (err.status === 429 && err.retryAfterSeconds && err.retryAfterSeconds > 0) {
        setCooldownSeconds(Math.ceil(err.retryAfterSeconds));
      } else if (err.status === 429) {
        setCooldownSeconds(60);
      }
      return;
    }
    setIsPermanentlyLocked(false);
    if (err instanceof Error && err.message) {
      setErrorMsg(err.message);
      return;
    }
    setErrorMsg(fallbackMessage);
  };

  const handleAccessCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownSeconds > 0) return;
    setErrorMsg(null);
    setIsPermanentlyLocked(false);

    if (!normalizedPhone) {
      setErrorMsg('Enter a valid phone number (e.g. 076 100 246).');
      return;
    }

    const compactCode = accessCodeInput.trim().toUpperCase().replace(/-/g, '');
    if (compactCode.length !== 8 || !CROCKFORD_ACCESS_CODE_REGEX.test(compactCode)) {
      setErrorMsg('Enter a valid 8-character Access Code (XXXX-XXXX).');
      return;
    }
    const cleanCode = `${compactCode.slice(0, 4)}-${compactCode.slice(4)}`;

    setIsSubmitting(true);
    try {
      const response = await verifyDelegateAccessCode({
        slug: slug || election.slug,
        phone: normalizedPhone,
        accessCode: cleanCode,
      });

      // Route based on delegate's live verification state
      if (response.delegate.kyc_status === 'not_started') {
        setActiveDelegate(response.delegate);
        setActiveElection(response.election);
        setActiveStep('kyc_upload');
        setErrorMsg(null);
        return;
      }

      if (response.delegate.kyc_status === 'approved') {
        setActiveDelegate(response.delegate);
        setActiveElection(response.election);
        setIsResetMode(response.sessionScope === 'pin_reset');
        setActiveStep('pin_setup');
        setNewPin('');
        setConfirmPin('');
        setErrorMsg(null);
        return;
      }

      // submitted, partially_approved, or rejected -> let VotingPortalPage render minimal status / resubmit view
      onAuthenticated({
        delegate: response.delegate,
        election: response.election,
      });
    } catch (err) {
      handleApiError(err, 'Invalid phone number or access code.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePinLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownSeconds > 0) return;
    setErrorMsg(null);
    setIsPermanentlyLocked(false);

    if (!normalizedPhone) {
      setErrorMsg('Enter your registered phone number.');
      return;
    }

    if (!/^\d{6}$/.test(loginPinInput)) {
      setErrorMsg('Enter your 6-digit Voting PIN.');
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await loginDelegateWithPin({
        slug: slug || election.slug,
        phone: normalizedPhone,
        pin: loginPinInput,
      });
      onAuthenticated({
        delegate: response.delegate,
        election: response.election,
        hasVotedCurrentRound: response.hasVotedCurrentRound,
      });
    } catch (err) {
      handleApiError(err, 'Invalid phone number or Voting PIN.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePhotoSelection = async (
    kind: 'id' | 'selfie',
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const selectedFile = event.target.files?.[0];
    event.target.value = '';
    if (!selectedFile) return;

    setErrorMsg(null);
    setCanRetryUpload(false);

    if (kind === 'id') setIsProcessingId(true);
    else setIsProcessingSelfie(true);

    try {
      const prepared = await prepareKycImage(selectedFile);
      if (kind === 'id') {
        setIdPhoto(prepared);
        setUploadedPaths((prev) => ({ ...prev, idPath: null, idFileRef: null }));
      } else {
        setSelfiePhoto(prepared);
        setUploadedPaths((prev) => ({ ...prev, selfiePath: null, selfieFileRef: null }));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to process selected photo.');
    } finally {
      if (kind === 'id') setIsProcessingId(false);
      else setIsProcessingSelfie(false);
    }
  };

  const handleSubmitKycOnly = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg(null);
    setCanRetryUpload(false);

    if (!idPhoto) {
      setErrorMsg('Upload a photo of your Government ID.');
      return;
    }
    if (!selfiePhoto) {
      setErrorMsg('Take or upload a live selfie.');
      return;
    }

    setIsSubmitting(true);
    try {
      let idPath = uploadedPaths.idFileRef === idPhoto.file ? uploadedPaths.idPath : null;
      let selfiePath =
        uploadedPaths.selfieFileRef === selfiePhoto.file ? uploadedPaths.selfiePath : null;

      if (!idPath || !selfiePath) {
        setUploadStage('requesting_urls');
        const uploadTargets = await requestKycUploadUrls({
          idMimeType: idPhoto.mimeType,
          selfieMimeType: selfiePhoto.mimeType,
        });

        if (!idPath) {
          setUploadStage('uploading_id');
          await uploadKycFileToSignedUrl(
            uploadTargets.idUpload.signedUrl,
            idPhoto.file,
            idPhoto.mimeType
          );
          idPath = uploadTargets.idUpload.path;
          setUploadedPaths((prev) => ({
            ...prev,
            idPath,
            idFileRef: idPhoto.file,
          }));
        }

        if (!selfiePath) {
          setUploadStage('uploading_selfie');
          await uploadKycFileToSignedUrl(
            uploadTargets.selfieUpload.signedUrl,
            selfiePhoto.file,
            selfiePhoto.mimeType
          );
          selfiePath = uploadTargets.selfieUpload.path;
          setUploadedPaths((prev) => ({
            ...prev,
            selfiePath,
            selfieFileRef: selfiePhoto.file,
          }));
        }
      }

      setUploadStage('saving');
      const result = await submitDelegateKyc({
        idDocumentPath: idPath,
        selfiePath,
      });

      onAuthenticated({
        delegate: result.delegate,
        election: activeElection,
        hasVotedCurrentRound: false,
      });
    } catch (err) {
      setCanRetryUpload(true);
      handleApiError(
        err,
        'Upload failed due to a connection issue. Tap Retry to try again.'
      );
    } finally {
      setUploadStage(null);
      setIsSubmitting(false);
    }
  };

  const handleSaveVotingPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!pinValidation.valid) {
      setErrorMsg(pinValidation.reason || 'Choose a valid 6-digit Voting PIN.');
      return;
    }
    if (!pinsMatch) {
      setErrorMsg('PINs do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await setDelegateVotingPin({ pin: newPin });
      onAuthenticated({
        delegate: result.delegate,
        election: activeElection,
      });
    } catch (err) {
      handleApiError(err, 'Unable to save your Voting PIN. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // ============================================================================
  // STEP B: Identity Verification Upload (ID + Selfie ONLY — NO PIN yet)
  // ============================================================================
  if (activeStep === 'kyc_upload' && activeDelegate) {
    const stageText: Record<NonNullable<typeof uploadStage>, string> = {
      requesting_urls: 'Preparing upload...',
      uploading_id: 'Uploading ID (1 of 2)...',
      uploading_selfie: 'Uploading selfie (2 of 2)...',
      saving: 'Submitting for review...',
    };

    return (
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 sm:p-7 space-y-6">
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-lg font-heading font-bold text-slate-900">
              Verify Your Identity
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {activeDelegate.full_name} · {activeDelegate.organization_name}
            </p>
          </div>
          {onCancelSession && (
            <button
              type="button"
              onClick={onCancelSession}
              className="text-xs font-medium text-slate-400 hover:text-slate-700 shrink-0"
            >
              Sign out
            </button>
          )}
        </div>

        <form onSubmit={handleSubmitKycOnly} className="space-y-5" noValidate>
          {inAppBrowser && (
            <div
              role="note"
              className="rounded-xl bg-amber-50 border border-amber-200 p-3 flex items-start gap-2.5 text-xs text-amber-950"
            >
              <Smartphone className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
              <p>
                Opened in {inAppBrowser}. For camera access, open in Chrome/Safari or use{' '}
                <span className="font-semibold">Gallery</span>.
              </p>
            </div>
          )}

          {/* 1. Government ID */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-medium text-slate-900">
                1. Government ID
              </label>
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
              onChange={(e) => handlePhotoSelection('id', e)}
              className="sr-only"
              aria-label="Capture Government ID with camera"
            />
            <input
              ref={idGalleryRef}
              type="file"
              accept="image/*"
              onChange={(e) => handlePhotoSelection('id', e)}
              className="sr-only"
              aria-label="Choose Government ID from photo gallery"
            />

            {idPhoto ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex items-center gap-3.5">
                <img
                  src={idPhoto.previewUrl}
                  alt="Government ID preview"
                  className="w-24 h-18 object-cover rounded-lg border border-slate-200 bg-white shrink-0"
                />
                <div className="flex-1 min-w-0 space-y-2">
                  <p className="text-xs font-medium text-slate-700 truncate">{idPhoto.file.name}</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => idCameraRef.current?.click()}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
                    >
                      Retake
                    </button>
                    <button
                      type="button"
                      onClick={() => idGalleryRef.current?.click()}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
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
                  className="min-h-[48px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 hover:bg-slate-100/80 text-slate-800 text-xs sm:text-sm font-medium transition-colors disabled:opacity-50"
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
                  className="min-h-[48px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-medium transition-colors disabled:opacity-50"
                >
                  <FileImage className="w-4 h-4 text-slate-500" aria-hidden="true" />
                  <span>Gallery</span>
                </button>
              </div>
            )}
          </div>

          {/* 2. Live Selfie */}
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-medium text-slate-900">
                2. Live Selfie
              </label>
              {selfiePhoto && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Ready ({formatBytes(selfiePhoto.compressedBytes)})
                </span>
              )}
            </div>

            <input
              ref={selfieCameraRef}
              type="file"
              accept="image/*"
              capture="user"
              onChange={(e) => handlePhotoSelection('selfie', e)}
              className="sr-only"
              aria-label="Take live selfie with front camera"
            />
            <input
              ref={selfieGalleryRef}
              type="file"
              accept="image/*"
              onChange={(e) => handlePhotoSelection('selfie', e)}
              className="sr-only"
              aria-label="Choose selfie from photo gallery"
            />

            {selfiePhoto ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex items-center gap-3.5">
                <img
                  src={selfiePhoto.previewUrl}
                  alt="Live selfie preview"
                  className="w-20 h-20 object-cover rounded-lg border border-slate-200 bg-white shrink-0"
                />
                <div className="flex-1 min-w-0 space-y-2">
                  <p className="text-xs font-medium text-slate-700 truncate">{selfiePhoto.file.name}</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => selfieCameraRef.current?.click()}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
                    >
                      Retake
                    </button>
                    <button
                      type="button"
                      onClick={() => selfieGalleryRef.current?.click()}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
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
                  disabled={isProcessingSelfie}
                  onClick={() => selfieCameraRef.current?.click()}
                  className="min-h-[48px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 hover:bg-slate-100/80 text-slate-800 text-xs sm:text-sm font-medium transition-colors disabled:opacity-50"
                >
                  {isProcessingSelfie ? (
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Camera className="w-4 h-4 text-primary-600" aria-hidden="true" />
                  )}
                  <span>{isProcessingSelfie ? 'Preparing...' : 'Take Selfie'}</span>
                </button>
                <button
                  type="button"
                  disabled={isProcessingSelfie}
                  onClick={() => selfieGalleryRef.current?.click()}
                  className="min-h-[48px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-medium transition-colors disabled:opacity-50"
                >
                  <Upload className="w-4 h-4 text-slate-500" aria-hidden="true" />
                  <span>Gallery</span>
                </button>
              </div>
            )}
          </div>

          <p className="text-xs text-slate-500">
            You will create your 6-digit Voting PIN after two Electoral Officers verify your ID.
          </p>

          {uploadStage && (
            <div className="rounded-xl bg-primary-50 border border-primary-100 px-3.5 py-2.5 flex items-center gap-2.5 text-xs text-primary-900 font-medium">
              <Loader2 className="w-4 h-4 animate-spin text-primary-600 shrink-0" aria-hidden="true" />
              <span>{stageText[uploadStage]}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 flex items-start gap-2.5 text-rose-900 text-xs"
            >
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="flex-1 space-y-2">
                <p className="font-medium">{errorMsg}</p>
                {canRetryUpload && !isSubmitting && (
                  <button
                    type="button"
                    onClick={() => handleSubmitKycOnly()}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    Retry Upload
                  </button>
                )}
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={
              isSubmitting ||
              isProcessingId ||
              isProcessingSelfie ||
              !idPhoto ||
              !selfiePhoto
            }
            className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white font-semibold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Submitting...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>Submit for Verification</span>
              </>
            )}
          </button>
        </form>
      </div>
    );
  }

  // ============================================================================
  // STEP C: Create / Reset 6-Digit Voting PIN (ONLY after 2/2 KYC Approval!)
  // ============================================================================
  if (activeStep === 'pin_setup' && activeDelegate) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 sm:p-7 space-y-5">
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 mb-1">
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              Identity Verified (2/2)
            </span>
            <h2 className="text-lg font-heading font-bold text-slate-900">
              {isResetMode ? 'Set a New 6-Digit Voting PIN' : 'Create Your 6-Digit Voting PIN'}
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {activeDelegate.full_name} · {activeDelegate.organization_name}
            </p>
          </div>
          {onCancelSession && (
            <button
              type="button"
              onClick={onCancelSession}
              className="text-xs font-medium text-slate-400 hover:text-slate-700 shrink-0"
            >
              Sign out
            </button>
          )}
        </div>

        <form onSubmit={handleSaveVotingPin} className="space-y-4" noValidate>
          <p className="text-xs text-slate-600 leading-relaxed">
            Choose a private 6-digit PIN to sign in and cast your ballot. Your one-time access code
            will expire once your PIN is saved.
          </p>

          <div className="space-y-3.5">
            <div>
              <label
                htmlFor="setup-new-pin"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                6-Digit Voting PIN
              </label>
              <div className="relative">
                <input
                  id="setup-new-pin"
                  type={showNewPin ? 'text' : 'password'}
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={6}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="••••••"
                  className="w-full min-h-[46px] pl-3.5 pr-11 py-2.5 rounded-xl border border-slate-300 text-base font-mono tracking-[0.28em] text-slate-900 placeholder:tracking-normal placeholder:font-sans focus:outline-none focus:border-primary-600 focus:ring-4 focus:ring-primary-50"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPin((prev) => !prev)}
                  aria-label={showNewPin ? 'Hide PIN' : 'Show PIN'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                >
                  {showNewPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="setup-confirm-pin"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Confirm 6-Digit PIN
              </label>
              <div className="relative">
                <input
                  id="setup-confirm-pin"
                  type={showConfirmPin ? 'text' : 'password'}
                  inputMode="numeric"
                  autoComplete="new-password"
                  maxLength={6}
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="••••••"
                  className="w-full min-h-[46px] pl-3.5 pr-11 py-2.5 rounded-xl border border-slate-300 text-base font-mono tracking-[0.28em] text-slate-900 placeholder:tracking-normal placeholder:font-sans focus:outline-none focus:border-primary-600 focus:ring-4 focus:ring-primary-50"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPin((prev) => !prev)}
                  aria-label={showConfirmPin ? 'Hide confirmation PIN' : 'Show confirmation PIN'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                >
                  {showConfirmPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs min-h-[18px]">
            {newPin.length > 0 && !pinValidation.valid && pinValidation.reason && (
              <span className="text-rose-600 font-medium">{pinValidation.reason}</span>
            )}
            {pinValidation.valid && (
              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                Strong PIN
              </span>
            )}
            {confirmPin.length > 0 && !pinsMatch && (
              <span className="text-rose-600 font-medium">PINs do not match.</span>
            )}
            {pinsMatch && pinValidation.valid && (
              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                PINs match
              </span>
            )}
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 flex items-start gap-2.5 text-rose-900 text-xs"
            >
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="font-medium">{errorMsg}</p>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting || !pinValidation.valid || !pinsMatch}
            className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white font-semibold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Saving PIN...</span>
              </>
            ) : (
              <>
                <Lock className="w-4 h-4" aria-hidden="true" />
                <span>Save Voting PIN &amp; Continue</span>
              </>
            )}
          </button>
        </form>
      </div>
    );
  }

  // ============================================================================
  // STEP A: Minimal Sign-In Card (Access Code vs Voting PIN)
  // ============================================================================
  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 sm:p-7 space-y-5">
      {/* Compact Segmented Control */}
      <div
        role="tablist"
        aria-label="Sign-in method"
        className="grid grid-cols-2 rounded-xl bg-slate-100 p-1 gap-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'activation'}
          onClick={() => {
            setActiveTab('activation');
            setErrorMsg(null);
            setIsPermanentlyLocked(false);
          }}
          className={`min-h-[40px] px-3 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all flex items-center justify-center gap-1.5 ${
            activeTab === 'activation'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-500 hover:text-slate-900'
          }`}
        >
          <KeyRound className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Access Code</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'pin'}
          onClick={() => {
            setActiveTab('pin');
            setErrorMsg(null);
            setIsPermanentlyLocked(false);
          }}
          className={`min-h-[40px] px-3 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all flex items-center justify-center gap-1.5 ${
            activeTab === 'pin'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-500 hover:text-slate-900'
          }`}
        >
          <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Voting PIN</span>
        </button>
      </div>

      <form
        onSubmit={activeTab === 'activation' ? handleAccessCodeSubmit : handlePinLoginSubmit}
        className="space-y-4"
        noValidate
      >
        <div>
          <label
            htmlFor="delegate-phone"
            className="block text-xs font-semibold text-slate-700 mb-1.5"
          >
            Phone Number
          </label>
          <div className="relative">
            <Phone
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="delegate-phone"
              type="tel"
              autoComplete="tel"
              value={phoneInput}
              onChange={(e) => {
                setPhoneInput(e.target.value);
                if (isPermanentlyLocked) setIsPermanentlyLocked(false);
              }}
              placeholder="076 100 246"
              className="w-full min-h-[46px] pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-300 text-sm sm:text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary-600 focus:ring-4 focus:ring-primary-50"
            />
          </div>
          {normalizedPhone && (
            <p className="mt-1 text-[11px] text-emerald-700 font-medium">
              {formatPhoneDisplay(normalizedPhone)}
            </p>
          )}
        </div>

        {activeTab === 'activation' ? (
          <div>
            <label
              htmlFor="delegate-access-code"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              Access Code
            </label>
            <input
              id="delegate-access-code"
              type="text"
              autoComplete="one-time-code"
              spellCheck={false}
              autoCapitalize="characters"
              maxLength={9}
              value={accessCodeInput}
              onChange={(e) => setAccessCodeInput(formatAccessCodeInput(e.target.value))}
              placeholder="XXXX-XXXX"
              className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-base font-mono uppercase tracking-[0.2em] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary-600 focus:ring-4 focus:ring-primary-50"
            />
          </div>
        ) : (
          <div>
            <label
              htmlFor="delegate-pin"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              6-Digit Voting PIN
            </label>
            <div className="relative">
              <input
                id="delegate-pin"
                type={showLoginPin ? 'text' : 'password'}
                inputMode="numeric"
                autoComplete="current-password"
                maxLength={6}
                value={loginPinInput}
                onChange={(e) => setLoginPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••••"
                className="w-full min-h-[46px] pl-3.5 pr-11 py-2.5 rounded-xl border border-slate-300 text-base font-mono tracking-[0.28em] text-slate-900 placeholder:tracking-normal placeholder:font-sans focus:outline-none focus:border-primary-600 focus:ring-4 focus:ring-primary-50"
              />
              <button
                type="button"
                onClick={() => setShowLoginPin((prev) => !prev)}
                aria-label={showLoginPin ? 'Hide Voting PIN' : 'Show Voting PIN'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                {showLoginPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <p className="mt-1.5 text-[11px] text-slate-400">
              Setting your PIN after approval or forgot it? Use the Access Code tab.
            </p>
          </div>
        )}

        {(errorMsg || cooldownSeconds > 0 || isPermanentlyLocked) && (
          <div
            role="alert"
            className="rounded-xl bg-rose-50 border border-rose-200 p-3 flex items-start gap-2.5 text-rose-900 text-xs"
          >
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              {errorMsg && <p className="font-medium">{errorMsg}</p>}
              {isPermanentlyLocked && (
                <p className="font-semibold text-rose-800">
                  Account locked. Contact the Secretariat for a reset code.
                </p>
              )}
              {!isPermanentlyLocked && cooldownSeconds > 0 && (
                <p className="font-semibold text-rose-700 tabular-nums">
                  Try again in {formatCooldown(cooldownSeconds)}.
                </p>
              )}
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={isSubmitting || cooldownSeconds > 0}
          className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white font-semibold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              <span>Verifying...</span>
            </>
          ) : cooldownSeconds > 0 ? (
            <span>Wait {formatCooldown(cooldownSeconds)}</span>
          ) : (
            <span>Continue</span>
          )}
        </button>
      </form>
    </div>
  );
};

export default DelegateAuthFlow;
