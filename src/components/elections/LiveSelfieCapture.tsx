import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Loader2, RotateCcw, X } from 'lucide-react';

export interface CapturedSelfiePreview {
  previewUrl: string;
  compressedBytes: number;
  fileName: string;
}

interface LiveSelfieCaptureProps {
  selfie: CapturedSelfiePreview | null;
  isProcessing: boolean;
  disabled?: boolean;
  onCaptureFile: (file: File) => Promise<void> | void;
  formatBytes: (bytes: number) => string;
}

function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
}

function getCameraErrorMessage(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera permission denied. Allow camera access in your browser settings and try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera found on this device. Use a phone or device with a front camera.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently in use by another app. Close it and try again.';
  }
  if (name === 'SecurityError') {
    return 'Camera access requires a secure browser. Open this link in Chrome or Safari.';
  }
  return 'Unable to start camera. Open this link in Chrome or Safari and try again.';
}

async function canvasToSelfieFile(canvas: HTMLCanvasElement): Promise<File> {
  const tryBlob = (type: string, quality: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), type, quality));

  let blob = await tryBlob('image/webp', 0.86);
  let ext = 'webp';

  // Safari/older WebKit may ignore image/webp and return image/png or null
  if (!blob || blob.type !== 'image/webp') {
    blob = await tryBlob('image/jpeg', 0.88);
    ext = 'jpg';
  }

  if (!blob) {
    throw new Error('Could not capture photo from camera. Please try again.');
  }

  const mimeType = blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
  return new File([blob], `live-selfie.${ext}`, {
    type: mimeType,
    lastModified: Date.now(),
  });
}

const LiveSelfieCapture: React.FC<LiveSelfieCaptureProps> = ({
  selfie,
  isProcessing,
  disabled = false,
  onCaptureFile,
  formatBytes,
}) => {
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isStartingCamera, setIsStartingCamera] = useState(false);
  const [isVideoReady, setIsVideoReady] = useState(false);
  const [isCapturingFrame, setIsCapturingFrame] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mobileCameraFallbackRef = useRef<HTMLInputElement | null>(null);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsVideoReady(false);
    setIsCameraOpen(false);
    setIsStartingCamera(false);
  }, []);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, []);

  // Attach active MediaStream once the <video> element mounts
  useEffect(() => {
    if (!isCameraOpen || !streamRef.current || !videoRef.current) return;
    const videoEl = videoRef.current;
    videoEl.srcObject = streamRef.current;
    const playPromise = videoEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        // Autoplay handled on loadedmetadata
      });
    }
  }, [isCameraOpen]);

  const handleOpenCamera = async () => {
    if (disabled || isProcessing || isStartingCamera) return;
    setCameraError(null);

    const hasMediaDevices =
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');

    if (!hasMediaDevices) {
      if (isMobileDevice() && mobileCameraFallbackRef.current) {
        mobileCameraFallbackRef.current.click();
        return;
      }
      setCameraError(
        'Live camera is unavailable in this browser. Open this link in Chrome or Safari.'
      );
      return;
    }

    setIsStartingCamera(true);
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'user' },
            width: { ideal: 960 },
            height: { ideal: 960 },
          },
          audio: false,
        });
      } catch {
        // Fallback if device rejects facingMode constraint (e.g. single USB webcam)
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      streamRef.current = stream;
      setIsVideoReady(false);
      setIsCameraOpen(true);
    } catch (err) {
      stopCameraStream();
      setCameraError(getCameraErrorMessage(err));
    } finally {
      setIsStartingCamera(false);
    }
  };

  const handleSnapPhoto = async () => {
    const videoEl = videoRef.current;
    if (!videoEl || videoEl.videoWidth === 0 || videoEl.videoHeight === 0 || isCapturingFrame) {
      return;
    }

    setIsCapturingFrame(true);
    setCameraError(null);
    try {
      const maxDim = 1080;
      const srcW = videoEl.videoWidth;
      const srcH = videoEl.videoHeight;
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      const targetW = Math.max(1, Math.round(srcW * scale));
      const targetH = Math.max(1, Math.round(srcH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Unable to capture image frame.');
      }

      ctx.drawImage(videoEl, 0, 0, targetW, targetH);
      const capturedFile = await canvasToSelfieFile(canvas);
      stopCameraStream();
      await onCaptureFile(capturedFile);
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Unable to capture selfie.');
    } finally {
      setIsCapturingFrame(false);
    }
  };

  const handleMobileCameraFallbackChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setCameraError(null);
    await onCaptureFile(file);
  };

  return (
    <div className="space-y-2 pt-2 border-t border-slate-100">
      <div className="flex items-center justify-between gap-2">
        <label className="text-sm font-medium text-slate-900">2. Live Selfie</label>
        {selfie && !isCameraOpen && (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
            Ready ({formatBytes(selfie.compressedBytes)})
          </span>
        )}
      </div>

      {/* Mobile-only camera-enforced fallback if getUserMedia is absent (never shown as gallery) */}
      <input
        ref={mobileCameraFallbackRef}
        type="file"
        accept="image/*"
        capture="user"
        onChange={handleMobileCameraFallbackChange}
        className="sr-only"
        aria-label="Take live selfie with front camera"
      />

      {isCameraOpen ? (
        <div className="rounded-xl border border-slate-200 bg-slate-950 overflow-hidden">
          <div className="relative aspect-[4/3] sm:aspect-square max-h-80 w-full bg-slate-950 flex items-center justify-center overflow-hidden">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              onLoadedMetadata={() => setIsVideoReady(true)}
              className="w-full h-full object-cover scale-x-[-1]"
            />
            {!isVideoReady && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70">
                <Loader2 className="w-6 h-6 animate-spin text-white" aria-hidden="true" />
              </div>
            )}
            {/* Subtle face framing guide */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <div className="w-40 h-52 sm:w-44 sm:h-56 rounded-full border-2 border-white/60 shadow-[0_0_0_9999px_rgba(15,23,42,0.35)]" />
            </div>
          </div>

          <div className="p-3 bg-slate-900 flex items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={stopCameraStream}
              disabled={isCapturingFrame}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 transition-colors disabled:opacity-50"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Cancel</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSnapPhoto()}
              disabled={!isVideoReady || isCapturingFrame}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold text-white bg-primary-600 hover:bg-primary-700 transition-colors disabled:opacity-50"
            >
              {isCapturingFrame ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Capturing...</span>
                </>
              ) : (
                <>
                  <Camera className="w-4 h-4" aria-hidden="true" />
                  <span>Capture Selfie</span>
                </>
              )}
            </button>
          </div>
        </div>
      ) : selfie ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex items-center gap-3.5">
          <img
            src={selfie.previewUrl}
            alt="Live selfie preview"
            className="w-20 h-20 object-cover rounded-lg border border-slate-200 bg-white shrink-0"
          />
          <div className="flex-1 min-w-0 space-y-2">
            <p className="text-xs font-medium text-slate-700 truncate">{selfie.fileName}</p>
            <button
              type="button"
              disabled={disabled || isProcessing || isStartingCamera}
              onClick={() => void handleOpenCamera()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Retake Selfie</span>
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled || isProcessing || isStartingCamera}
          onClick={() => void handleOpenCamera()}
          className="w-full min-h-[48px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 hover:bg-slate-100/80 text-slate-800 text-xs sm:text-sm font-medium transition-colors disabled:opacity-50"
        >
          {isProcessing || isStartingCamera ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <Camera className="w-4 h-4 text-primary-600" aria-hidden="true" />
          )}
          <span>
            {isStartingCamera
              ? 'Opening camera...'
              : isProcessing
                ? 'Preparing...'
                : 'Take Live Selfie'}
          </span>
        </button>
      )}

      {cameraError && (
        <div
          role="alert"
          className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2.5 flex items-start gap-2 text-xs text-rose-900"
        >
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{cameraError}</span>
        </div>
      )}
    </div>
  );
};

export default LiveSelfieCapture;
