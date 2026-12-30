import { useEffect, useState } from 'react';
import { Download, ExternalLink, FileText, Lock, X } from 'lucide-react';
import { formatBytes } from '../utils/format';
import { UploadProgress } from './UploadProgress';

export interface PreviewDocumentTarget {
  fileName: string;
  contentType: string;
  size: number;
  category?: string;
}

interface DocumentPreviewModalProps {
  target: PreviewDocumentTarget;
  /** Null while generating short-lived signed URL */
  signedUrl: string | null;
  /** Expiry window returned by server (seconds) */
  expiresIn: number;
  /** Error message if signed URL generation or preview failed */
  error: string;
  onClose: () => void;
  onRetry?: () => void;
}

function isSafeViewerUrl(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('/api/applications/')) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function DocumentPreviewModal({
  target,
  signedUrl,
  expiresIn,
  error,
  onClose,
  onRetry,
}: DocumentPreviewModalProps) {
  const [contentLoaded, setContentLoaded] = useState(false);

  useEffect(() => {
    setContentLoaded(false);
  }, [signedUrl]);

  const isPdf = target.contentType === 'application/pdf';
  const isImage = target.contentType === 'image/jpeg' || target.contentType === 'image/png';
  const canEmbed = isPdf || isImage;
  const safeUrl = signedUrl && isSafeViewerUrl(signedUrl) ? signedUrl : null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-[#0F172A]/60 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="doc-preview-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[86vh] bg-white rounded-xl shadow-2xl border border-[#E2E8F0] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between gap-4 shrink-0 bg-white">
          <div className="min-w-0">
            <h3 id="doc-preview-title" className="text-[15px] font-bold text-[#0F172A] truncate">
              {target.fileName}
            </h3>
            <p className="text-[12px] text-[#64748B] flex items-center gap-1.5 mt-0.5">
              <Lock size={11} className="text-[#15803D] shrink-0" aria-hidden="true" />
              <span>
                {target.category ? `${target.category} · ` : ''}
                <span className="font-mono tabular-nums">{formatBytes(target.size)}</span>
                {safeUrl ? ` · Signed link expires in ${expiresIn}s` : ' · Requesting encrypted link'}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {safeUrl && (
              <>
                <a
                  href={safeUrl}
                  download={target.fileName}
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 text-[12px] font-semibold text-[#1D4ED8] border border-[#BFDBFE] hover:bg-[#EFF6FF] rounded-lg inline-flex items-center gap-1.5"
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Save</span>
                </a>
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 text-[12px] font-semibold text-[#334155] border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg inline-flex items-center gap-1.5"
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  <span>New tab</span>
                </a>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close document preview"
              className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-md cursor-pointer"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 bg-[#F1F5F9] relative flex flex-col min-h-0">
          {error ? (
            <div className="flex-1 flex items-center justify-center p-8">
              <div className="bg-white border border-[#FECACA] rounded-xl p-6 max-w-md text-center space-y-3">
                <p className="text-[14px] font-semibold text-[#991B1B]">Could not open document</p>
                <p className="text-[13px] text-[#475569]">{error}</p>
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="px-4 py-2 text-[12.5px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer"
                  >
                    Try again
                  </button>
                )}
              </div>
            </div>
          ) : !safeUrl ? (
            <div className="flex-1 flex items-center justify-center p-8">
              <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-3 shadow-sm">
                <UploadProgress
                  label="Generating secure signed link..."
                  detail="Verifying access permissions and issuing a 60-second link from private storage."
                  compact
                />
              </div>
            </div>
          ) : !canEmbed ? (
            <div className="flex-1 flex items-center justify-center p-8">
              <div className="bg-white border border-[#E2E8F0] rounded-xl p-7 max-w-md text-center space-y-3 shadow-sm">
                <FileText size={32} className="mx-auto text-[#1D4ED8]" aria-hidden="true" />
                <p className="text-[15px] font-semibold text-[#0F172A]">Secure link ready</p>
                <p className="text-[13px] text-[#475569]">
                  This Word document cannot be previewed directly inside the browser. Use the button below to download or open it safely.
                </p>
                <div className="pt-2 flex items-center justify-center gap-3">
                  <a
                    href={safeUrl}
                    download={target.fileName}
                    rel="noopener noreferrer"
                    className="px-4 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>Download File</span>
                  </a>
                </div>
              </div>
            </div>
          ) : (
            <>
              {!contentLoaded && (
                <div className="absolute inset-x-6 top-6 z-10 max-w-md mx-auto bg-white border border-[#E2E8F0] rounded-xl p-4 shadow-md">
                  <UploadProgress
                    label="Signed link ready — loading document..."
                    detail={`Fetching ${target.fileName} securely.`}
                    compact
                  />
                </div>
              )}
              {isImage ? (
                <div className="flex-1 overflow-auto flex items-center justify-center p-6">
                  <img
                    src={safeUrl}
                    alt={target.fileName}
                    referrerPolicy="no-referrer"
                    onLoad={() => setContentLoaded(true)}
                    className={`max-w-full max-h-full object-contain rounded-lg shadow-sm transition-opacity duration-200 ${
                      contentLoaded ? 'opacity-100' : 'opacity-0'
                    }`}
                  />
                </div>
              ) : (
                <iframe
                  title={target.fileName}
                  src={safeUrl}
                  referrerPolicy="no-referrer"
                  onLoad={() => setContentLoaded(true)}
                  className="w-full h-full border-0 bg-white"
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
