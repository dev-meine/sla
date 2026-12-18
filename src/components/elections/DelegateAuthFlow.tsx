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
  UserCheck,
} from 'lucide-react';
import {
  ElectionApiError,
  completeDelegateActivation,
  completeDelegatePinReset,
  loginDelegateWithPin,
  requestKycUploadUrls,
  uploadKycFileToSignedUrl,
  verifyDelegateAccessCode,
} from '../../lib/electionVoterApi';
import { formatPhoneDisplay, normalizePhoneE164 } from '../../lib/phone';
import { optimizeImageFile } from '../../utils/imageOptimizer';
import {
  KYC_STATUS_LABELS,
  ORGANIZATION_CATEGORY_LABELS,
  type KycAllowedMimeType,
  type PublicElectionInfo,
  type VoterDelegateProfile,
} from '../../types/elections';

export interface DelegateAuthFlowProps {
  election: PublicElectionInfo;
  slug?: string;
  initialSession?: {
    scope: 'onboarding' | 'pin_reset';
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
const MAX_KYC_BYTES = 3 * 1024 * 1024; // 3 MB server bucket limit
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
  if (!pin) {
    return { valid: false, reason: null };
  }
  if (!/^\d{6}$/.test(pin)) {
    return { valid: false, reason: 'PIN must be exactly 6 numeric digits.' };
  }
  if (BLOCKED_WEAK_PINS.has(pin)) {
    return {
      valid: false,
      reason: 'Choose a less predictable PIN (avoid sequences like 123456 or repeated digits).',
    };
  }
  // Reject all-identical digits or repeating 2-digit / 3-digit patterns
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
    throw new Error(
      'Unsupported image format. Please capture a photo or choose a JPEG, PNG, or WebP image.'
    );
  }

  if (optimized.size > MAX_KYC_BYTES) {
    throw new Error(
      `Photo is still too large (${formatBytes(optimized.size)}). Maximum allowed size is 3 MB.`
    );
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

  // Active post-code session (onboarding or pin_reset)
  const [activeStep, setActiveStep] = useState<'signin' | 'onboarding' | 'pin_reset'>(
    initialSession ? initialSession.scope : 'signin'
  );
  const [activeDelegate, setActiveDelegate] = useState<VoterDelegateProfile | null>(
    initialSession ? initialSession.delegate : null
  );
  const [activeElection, setActiveElection] = useState<PublicElectionInfo>(election);

  // Onboarding KYC uploads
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

  // New PIN creation (shared between onboarding & pin_reset)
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
      setActiveStep(initialSession.scope);
      setActiveDelegate(initialSession.delegate);
    }
  }, [initialSession]);

  // Live cooldown countdown on 429 lockout
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  // Revoke object URLs on replacement/unmount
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
      setErrorMsg(
        'Enter a valid Sierra Leone phone number (e.g. 076 100 246) or international number with country code.'
      );
      return;
    }

    const compactCode = accessCodeInput.trim().toUpperCase().replace(/-/g, '');
    if (compactCode.length !== 8 || !CROCKFORD_ACCESS_CODE_REGEX.test(compactCode)) {
      setErrorMsg(
        'Enter a valid 8-character Access Code in XXXX-XXXX format (letters I/O and digits 0/1 are never used).'
      );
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
      setActiveDelegate(response.delegate);
      setActiveElection(response.election);
      setActiveStep(response.sessionScope);
      setNewPin('');
      setConfirmPin('');
      setErrorMsg(null);
    } catch (err) {
      handleApiError(err, 'Unable to verify access code. Please check your details and try again.');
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
      setErrorMsg(
        'Enter your registered phone number (e.g. 076 100 246 or +232 76 100 246).'
      );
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
      handleApiError(err, 'Sign-in failed. Please verify your phone number and 6-digit PIN.');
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

    if (kind === 'id') {
      setIsProcessingId(true);
    } else {
      setIsProcessingSelfie(true);
    }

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
      if (kind === 'id') {
        setIsProcessingId(false);
      } else {
        setIsProcessingSelfie(false);
      }
    }
  };

  const handleCompleteOnboarding = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg(null);
    setCanRetryUpload(false);

    if (!idPhoto) {
      setErrorMsg('Please upload a clear photo of your Government-issued ID card.');
      return;
    }
    if (!selfiePhoto) {
      setErrorMsg('Please capture or upload a live selfie photo for identity verification.');
      return;
    }
    if (!pinValidation.valid) {
      setErrorMsg(pinValidation.reason || 'Create a valid 6-digit Voting PIN.');
      return;
    }
    if (!pinsMatch) {
      setErrorMsg('Your 6-digit PIN confirmation does not match.');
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
      const result = await completeDelegateActivation({
        pin: newPin,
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
        'Upload or activation failed due to a connection issue. Tap Retry to continue without losing your photos.'
      );
    } finally {
      setUploadStage(null);
      setIsSubmitting(false);
    }
  };

  const handleCompletePinReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!pinValidation.valid) {
      setErrorMsg(pinValidation.reason || 'Create a valid 6-digit Voting PIN.');
      return;
    }
    if (!pinsMatch) {
      setErrorMsg('Your 6-digit PIN confirmation does not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await completeDelegatePinReset({ pin: newPin });
      onAuthenticated({
        delegate: result.delegate,
        election: activeElection,
      });
    } catch (err) {
      handleApiError(err, 'Unable to update your Voting PIN. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // ============================================================================
  // STEP B: Onboarding KYC Upload + 6-Digit PIN Creation
  // ============================================================================
  if (activeStep === 'onboarding' && activeDelegate) {
    const uploadStageText: Record<NonNullable<typeof uploadStage>, string> = {
      requesting_urls: 'Preparing encrypted upload channels...',
      uploading_id: 'Uploading compressed Government ID (1 of 2)...',
      uploading_selfie: 'Uploading compressed Live Selfie (2 of 2)...',
      saving: 'Securing your Voting PIN & submitting accreditation...',
    };

    return (
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="bg-primary-600 text-white px-5 sm:px-6 py-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-primary-100">
                Delegate Onboarding · Step 1 of 1
              </p>
              <h2 className="text-lg sm:text-xl font-heading font-bold text-white mt-0.5">
                Identity Verification &amp; Voting PIN Setup
              </h2>
            </div>
            <UserCheck className="w-6 h-6 text-primary-100 shrink-0 mt-0.5" aria-hidden="true" />
          </div>
        </div>

        <form onSubmit={handleCompleteOnboarding} className="p-5 sm:p-6 space-y-6" noValidate>
          {/* Verified Delegate Identity Banner */}
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Verified Accredited Delegate
              </p>
              <p className="text-base font-bold text-slate-900 mt-0.5">{activeDelegate.full_name}</p>
              <p className="text-sm text-slate-700 font-medium">{activeDelegate.organization_name}</p>
              <p className="text-xs text-slate-500 mt-0.5">
                {ORGANIZATION_CATEGORY_LABELS[activeDelegate.organization_category]} ·{' '}
                {formatPhoneDisplay(activeDelegate.phone_e164)}
              </p>
            </div>
            {onCancelSession && (
              <button
                type="button"
                onClick={onCancelSession}
                className="self-start sm:self-center text-xs font-semibold text-slate-500 hover:text-slate-800 underline underline-offset-2"
              >
                Not you? Sign out
              </button>
            )}
          </div>

          {/* WhatsApp / Facebook / Instagram In-App Browser Guidance */}
          {inAppBrowser && (
            <div
              role="note"
              className="rounded-xl bg-amber-50 border border-amber-200 p-4 flex items-start gap-3 text-amber-950"
            >
              <Smartphone className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="text-xs sm:text-sm leading-relaxed">
                <p className="font-semibold">
                  Opened inside {inAppBrowser} browser
                </p>
                <p className="mt-0.5 text-amber-900">
                  For live camera verification, tap <span className="font-bold">⋮</span> →{' '}
                  <span className="font-semibold">Open in Chrome or Safari</span>. You can also use
                  the <span className="font-semibold">Choose from Gallery</span> option below.
                </p>
              </div>
            </div>
          )}

          {/* Photo 1: Government ID */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-semibold text-slate-900">
                1. Government-Issued Photo ID <span className="text-rose-600">*</span>
              </label>
              {idPhoto && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Ready ({formatBytes(idPhoto.compressedBytes)})
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600">
              National ID Card, Passport, Voter ID, or Driver&apos;s Licence. Photos are compressed
              automatically for fast upload and encrypted privately for Electoral Officers only.
            </p>

            {/* Hidden camera & gallery inputs */}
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
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-col sm:flex-row items-center gap-4">
                <img
                  src={idPhoto.previewUrl}
                  alt="Government ID preview"
                  className="w-full sm:w-36 h-28 object-cover rounded-lg border border-slate-200 bg-white"
                />
                <div className="flex-1 w-full text-xs text-slate-600 space-y-1">
                  <p className="font-semibold text-slate-900 truncate">{idPhoto.file.name}</p>
                  <p>
                    Optimized size: <span className="font-semibold">{formatBytes(idPhoto.compressedBytes)}</span>
                    {idPhoto.originalBytes > idPhoto.compressedBytes && (
                      <span className="text-slate-400">
                        {' '}
                        (down from {formatBytes(idPhoto.originalBytes)})
                      </span>
                    )}
                  </p>
                  {uploadedPaths.idPath && uploadedPaths.idFileRef === idPhoto.file && (
                    <p className="text-emerald-700 font-medium">Uploaded securely ✓</p>
                  )}
                  <div className="pt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => idCameraRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold transition-colors"
                    >
                      <Camera className="w-3.5 h-3.5" aria-hidden="true" />
                      Retake Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => idGalleryRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold transition-colors"
                    >
                      <FileImage className="w-3.5 h-3.5" aria-hidden="true" />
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
                  className="min-h-[52px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl border-2 border-dashed border-primary-300 bg-primary-50/50 hover:bg-primary-50 text-primary-700 text-sm font-semibold transition-colors disabled:opacity-60"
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
                  className="min-h-[52px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold transition-colors disabled:opacity-60"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>Choose from Gallery</span>
                </button>
              </div>
            )}
          </div>

          {/* Photo 2: Live Selfie */}
          <div className="space-y-2.5 pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-semibold text-slate-900">
                2. Live Selfie Photo <span className="text-rose-600">*</span>
              </label>
              {selfiePhoto && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Ready ({formatBytes(selfiePhoto.compressedBytes)})
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600">
              Take a well-lit front-facing selfie so the Electoral Committee can confirm your identity
              against your ID card.
            </p>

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
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-col sm:flex-row items-center gap-4">
                <img
                  src={selfiePhoto.previewUrl}
                  alt="Live selfie preview"
                  className="w-28 h-28 object-cover rounded-xl border border-slate-200 bg-white"
                />
                <div className="flex-1 w-full text-xs text-slate-600 space-y-1">
                  <p className="font-semibold text-slate-900 truncate">{selfiePhoto.file.name}</p>
                  <p>
                    Optimized size:{' '}
                    <span className="font-semibold">{formatBytes(selfiePhoto.compressedBytes)}</span>
                    {selfiePhoto.originalBytes > selfiePhoto.compressedBytes && (
                      <span className="text-slate-400">
                        {' '}
                        (down from {formatBytes(selfiePhoto.originalBytes)})
                      </span>
                    )}
                  </p>
                  {uploadedPaths.selfiePath && uploadedPaths.selfieFileRef === selfiePhoto.file && (
                    <p className="text-emerald-700 font-medium">Uploaded securely ✓</p>
                  )}
                  <div className="pt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => selfieCameraRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold transition-colors"
                    >
                      <Camera className="w-3.5 h-3.5" aria-hidden="true" />
                      Retake Selfie
                    </button>
                    <button
                      type="button"
                      onClick={() => selfieGalleryRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold transition-colors"
                    >
                      <FileImage className="w-3.5 h-3.5" aria-hidden="true" />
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
                  className="min-h-[52px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl border-2 border-dashed border-primary-300 bg-primary-50/50 hover:bg-primary-50 text-primary-700 text-sm font-semibold transition-colors disabled:opacity-60"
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
                  className="min-h-[52px] flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold transition-colors disabled:opacity-60"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>Choose from Gallery</span>
                </button>
              </div>
            )}
          </div>

          {/* Step 3: Create 6-Digit Voting PIN */}
          <div className="space-y-3 pt-3 border-t border-slate-100">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                3. Create Your Personal 6-Digit Voting PIN <span className="text-rose-600">*</span>
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                You will use this private PIN (with your phone number) to sign back in on Election
                Day. Your one-time access code will be permanently retired after this step.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label
                  htmlFor="onboarding-new-pin"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  New 6-Digit PIN
                </label>
                <div className="relative">
                  <input
                    id="onboarding-new-pin"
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
                    aria-label={showNewPin ? 'Hide new PIN' : 'Show new PIN'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                  >
                    {showNewPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="onboarding-confirm-pin"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Confirm 6-Digit PIN
                </label>
                <div className="relative">
                  <input
                    id="onboarding-confirm-pin"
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

            {/* Live PIN Feedback */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {newPin.length > 0 && !pinValidation.valid && pinValidation.reason && (
                <span className="text-rose-600 font-medium">{pinValidation.reason}</span>
              )}
              {pinValidation.valid && (
                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  PIN strength valid
                </span>
              )}
              {confirmPin.length > 0 && !pinsMatch && (
                <span className="text-rose-600 font-medium">PINs do not match yet.</span>
              )}
              {pinsMatch && pinValidation.valid && (
                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  PINs match
                </span>
              )}
            </div>
          </div>

          {/* Progress Indicator */}
          {uploadStage && (
            <div className="rounded-xl bg-primary-50 border border-primary-200 px-4 py-3 flex items-center gap-3 text-sm text-primary-900">
              <Loader2 className="w-4 h-4 animate-spin text-primary-600 shrink-0" aria-hidden="true" />
              <span className="font-medium">{uploadStageText[uploadStage]}</span>
            </div>
          )}

          {/* Alert Error Banner */}
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 p-4 flex items-start gap-3 text-rose-900 text-sm"
            >
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="flex-1 space-y-2">
                <p className="font-medium">{errorMsg}</p>
                {canRetryUpload && !isSubmitting && (
                  <button
                    type="button"
                    onClick={() => handleCompleteOnboarding()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    Retry Upload &amp; Activation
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
              !selfiePhoto ||
              !pinValidation.valid ||
              !pinsMatch
            }
            className="w-full min-h-[50px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-primary-600 hover:bg-primary-700 text-white font-semibold text-sm sm:text-base transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Submitting Verification...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>Complete Activation &amp; Submit KYC</span>
              </>
            )}
          </button>
        </form>
      </div>
    );
  }

  // ============================================================================
  // STEP C: PIN Reset Only (Preserves Existing KYC Status & Approval!)
  // ============================================================================
  if (activeStep === 'pin_reset' && activeDelegate) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="bg-primary-600 text-white px-5 sm:px-6 py-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-primary-100">
            Account Recovery
          </p>
          <h2 className="text-lg sm:text-xl font-heading font-bold text-white mt-0.5">
            Set a New 6-Digit Voting PIN
          </h2>
        </div>

        <form onSubmit={handleCompletePinReset} className="p-5 sm:p-6 space-y-5" noValidate>
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="text-xs sm:text-sm text-emerald-950">
              <p className="font-bold">{activeDelegate.full_name}</p>
              <p className="text-emerald-900">{activeDelegate.organization_name}</p>
              <p className="mt-1 text-emerald-800">
                Your existing KYC verification status (
                <span className="font-semibold">
                  {KYC_STATUS_LABELS[activeDelegate.kyc_status]}
                </span>
                ) is preserved. You do not need to re-upload your ID or selfie.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label
                htmlFor="reset-new-pin"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                New 6-Digit PIN
              </label>
              <div className="relative">
                <input
                  id="reset-new-pin"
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
                  aria-label={showNewPin ? 'Hide new PIN' : 'Show new PIN'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
                >
                  {showNewPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="reset-confirm-pin"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Confirm New 6-Digit PIN
              </label>
              <div className="relative">
                <input
                  id="reset-confirm-pin"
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

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            {newPin.length > 0 && !pinValidation.valid && pinValidation.reason && (
              <span className="text-rose-600 font-medium">{pinValidation.reason}</span>
            )}
            {pinValidation.valid && (
              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                PIN strength valid
              </span>
            )}
            {confirmPin.length > 0 && !pinsMatch && (
              <span className="text-rose-600 font-medium">PINs do not match yet.</span>
            )}
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 p-4 flex items-start gap-3 text-rose-900 text-sm"
            >
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="font-medium">{errorMsg}</p>
            </div>
          )}

          <div className="flex flex-col sm:flex-row items-center gap-3">
            <button
              type="submit"
              disabled={isSubmitting || !pinValidation.valid || !pinsMatch}
              className="w-full sm:flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-primary-600 hover:bg-primary-700 text-white font-semibold text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Saving New PIN...</span>
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4" aria-hidden="true" />
                  <span>Save New PIN &amp; Continue</span>
                </>
              )}
            </button>
            {onCancelSession && (
              <button
                type="button"
                onClick={onCancelSession}
                className="w-full sm:w-auto px-4 py-3 text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </div>
    );
  }

  // ============================================================================
  // STEP A: 2-Tab Sign-In (First-Time Activation / PIN Reset vs Returning PIN)
  // ============================================================================
  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      {/* 2-Tab Selector */}
      <div
        role="tablist"
        aria-label="Delegate sign-in method"
        className="grid grid-cols-2 border-b border-slate-200 bg-slate-50 p-1.5 gap-1.5"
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
          className={`min-h-[46px] px-3 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center justify-center gap-1.5 ${
            activeTab === 'activation'
              ? 'bg-white text-primary-700 shadow-sm border border-slate-200'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <KeyRound className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>First-Time / PIN Reset</span>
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
          className={`min-h-[46px] px-3 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center justify-center gap-1.5 ${
            activeTab === 'pin'
              ? 'bg-white text-primary-700 shadow-sm border border-slate-200'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Returning Delegate PIN</span>
        </button>
      </div>

      <div className="p-5 sm:p-6">
        <div className="mb-5">
          <h2 className="text-lg font-heading font-bold text-slate-900">
            {activeTab === 'activation'
              ? 'Activate Account or Reset PIN'
              : 'Returning Delegate Sign In'}
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            {activeTab === 'activation'
              ? 'Enter your registered phone number and the one-time Access Code issued to you.'
              : 'Enter your registered phone number and the 6-digit Voting PIN you created.'}
          </p>
        </div>

        <form
          onSubmit={activeTab === 'activation' ? handleAccessCodeSubmit : handlePinLoginSubmit}
          className="space-y-4"
          noValidate
        >
          {/* Shared Phone Number Field */}
          <div>
            <label
              htmlFor="delegate-phone"
              className="block text-xs font-semibold text-slate-700 mb-1.5"
            >
              Registered Phone Number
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
                placeholder="e.g. 076 100 246 or +232 76 100 246"
                className="w-full min-h-[48px] pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-300 text-sm sm:text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary-600 focus:ring-4 focus:ring-primary-50"
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-xs min-h-[18px]">
              {normalizedPhone ? (
                <span className="text-emerald-700 font-medium">
                  Recognized: {formatPhoneDisplay(normalizedPhone)}
                </span>
              ) : phoneInput.trim().length > 0 ? (
                <span className="text-amber-700">
                  Enter an 8/9-digit Sierra Leone number or full +country code
                </span>
              ) : (
                <span className="text-slate-400">
                  Sierra Leone local numbers automatically format to +232
                </span>
              )}
            </div>
          </div>

          {activeTab === 'activation' ? (
            <div>
              <label
                htmlFor="delegate-access-code"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                One-Time Access Code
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
                className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-base font-mono uppercase tracking-[0.2em] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-primary-600 focus:ring-4 focus:ring-primary-50"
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
                  className="w-full min-h-[48px] pl-3.5 pr-11 py-2.5 rounded-xl border border-slate-300 text-base font-mono tracking-[0.28em] text-slate-900 placeholder:tracking-normal placeholder:font-sans focus:outline-none focus:border-primary-600 focus:ring-4 focus:ring-primary-50"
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
              <p className="mt-1.5 text-xs text-slate-500">
                Forgot your PIN? Contact the SLA Secretariat to request a one-time PIN reset code,
                then use the <span className="font-semibold">First-Time / PIN Reset</span> tab.
              </p>
            </div>
          )}

          {/* Error, Permanent Account Lock & 429 Cooldown Alert */}
          {(errorMsg || cooldownSeconds > 0 || isPermanentlyLocked) && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 flex items-start gap-2.5 text-rose-900 text-xs sm:text-sm"
            >
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                {errorMsg && <p className="font-medium">{errorMsg}</p>}
                {isPermanentlyLocked && (
                  <p className="font-semibold text-rose-800">
                    This delegate account is locked after repeated failed attempts. Please contact
                    the Sole Code Issuer (SLA Secretariat) to request a one-time PIN reset code,
                    then use the First-Time / PIN Reset tab.
                  </p>
                )}
                {!isPermanentlyLocked && cooldownSeconds > 0 && (
                  <p className="font-semibold text-rose-700 tabular-nums">
                    Security cooldown active — please wait {formatCooldown(cooldownSeconds)} before
                    trying again.
                  </p>
                )}
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting || cooldownSeconds > 0}
            className="w-full min-h-[50px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-primary-600 hover:bg-primary-700 text-white font-semibold text-sm sm:text-base transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-sm"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Verifying...</span>
              </>
            ) : cooldownSeconds > 0 ? (
              <span>Locked ({formatCooldown(cooldownSeconds)})</span>
            ) : activeTab === 'activation' ? (
              <span>Verify Access Code &amp; Continue</span>
            ) : (
              <span>Sign In to Voting Portal</span>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};

export default DelegateAuthFlow;
