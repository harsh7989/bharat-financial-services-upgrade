import { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, FileText, Upload, X } from 'lucide-react';
import { bfsApi } from '../api/client';
import { formatBytes, formatDate, formatDateTime, formatINR } from '../utils/format';
import { DocumentPreviewModal } from './DocumentPreviewModal';
import { StatusText } from './StatusText';
import { UploadProgress } from './UploadProgress';
import type { AgentApplication, ApplicationDocument, SessionUser } from '../types/bfs';

const DOCUMENT_CATEGORIES = [
  'PAN Card',
  'Aadhaar Card',
  'Photograph',
  'Address Proof',
  'Identity Proof',
  'Business Documents',
  'Bank Statement',
  'Salary Slip',
  'ITR',
  'Property Documents',
  'Other',
];

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const MAX_BYTES = 15 * 1024 * 1024;
const DEFAULT_INFO_REQUEST =
  'Please upload a clear PDF or photo of your PAN card, Aadhaar card, and shop/address proof — or send them over WhatsApp to the BFS team.';

interface ApplicationDetailDrawerProps {
  application: AgentApplication;
  user: SessionUser;
  onClose: () => void;
  onUpdated: (app: AgentApplication) => void;
  onToast: (msg: string) => void;
}

interface UploadProgressState {
  stage: 'reading' | 'uploading' | 'verifying' | 'done';
  percent: number;
  fileName: string;
}

interface PreviewState {
  doc: ApplicationDocument;
  signedUrl: string | null;
  expiresIn: number;
  error: string;
}

export function ApplicationDetailDrawer({
  application,
  user,
  onClose,
  onUpdated,
  onToast,
}: ApplicationDetailDrawerProps) {
  const isAdmin = user.role === 'admin';
  const canUpload = isAdmin || user.permissions.includes('files.upload');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [documents, setDocuments] = useState<ApplicationDocument[]>([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docsError, setDocsError] = useState('');

  // Admin/staff upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [category, setCategory] = useState<string>('PAN Card');
  const [description, setDescription] = useState('');
  const [autoUpload, setAutoUpload] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [uploadError, setUploadError] = useState('');

  // Download & preview progress tracking
  const [dlState, setDlState] = useState<{ fileId: string; status: 'loading' | 'ready' } | null>(null);
  const [previewState, setPreviewState] = useState<PreviewState | null>(null);

  // Review action state
  const [infoMessage, setInfoMessage] = useState(
    application.additionalInformationRequest || DEFAULT_INFO_REQUEST,
  );
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectReason, setRejectReason] = useState(
    'KYC / programme verification did not meet onboarding criteria.',
  );
  const [reviewBusy, setReviewBusy] = useState<'approve' | 'request_info' | 'reject' | null>(null);
  const [reviewError, setReviewError] = useState('');

  useEffect(() => {
    setDocsLoading(true);
    setDocsError('');
    setPreviewState(null);
    setDlState(null);
    setUploadProgress(null);
    setInfoMessage(application.additionalInformationRequest || DEFAULT_INFO_REQUEST);
    bfsApi
      .getApplicationDocuments(application.applicationId)
      .then(res => setDocuments(res.documents))
      .catch(err => setDocsError(err instanceof Error ? err.message : 'Could not load documents.'))
      .finally(() => setDocsLoading(false));
  }, [application.applicationId, application.additionalInformationRequest]);

  async function performUpload(file: File) {
    setUploading(true);
    setUploadError('');
    setUploadProgress({ stage: 'reading', percent: 5, fileName: file.name });
    try {
      const res = await bfsApi.uploadApplicationDocument(
        application.applicationId,
        file,
        category,
        description.trim(),
        progress => {
          setUploadProgress({
            stage: progress.stage,
            percent: progress.percent,
            fileName: file.name,
          });
        },
      );
      setDocuments(prev => {
        const nextDocs = [res.document, ...prev];
        onUpdated({
          ...application,
          documentsCount: nextDocs.length,
          documentsUploaded: true,
        });
        return nextDocs;
      });
      setSelectedFile(null);
      setDescription('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setUploadProgress({ stage: 'done', percent: 100, fileName: res.document.fileName });
      onToast(`Uploaded ${res.document.fileName} to ${application.applicationId}.`);
      setTimeout(() => {
        setUploadProgress(current => (current?.stage === 'done' ? null : current));
      }, 2400);
    } catch (err) {
      setUploadProgress(null);
      setUploadError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  }

  function handleFilePicked(file: File | null) {
    setUploadError('');
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      setSelectedFile(null);
      setUploadError('Allowed formats: PDF, JPG, PNG, DOC, and DOCX.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (file.size <= 0 || file.size > MAX_BYTES) {
      setSelectedFile(null);
      setUploadError('File must be smaller than 15 MB.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setSelectedFile(file);
    if (autoUpload && !uploading) {
      void performUpload(file);
    }
  }

  function handleManualUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFile) {
      setUploadError('Choose a PDF, image, or document file first.');
      return;
    }
    void performUpload(selectedFile);
  }

  async function openPreview(doc: ApplicationDocument) {
    // Open viewer immediately so the user sees live progress while signed URL generates
    setPreviewState({ doc, signedUrl: null, expiresIn: 60, error: '' });
    try {
      const res = await bfsApi.getApplicationDocumentDownloadUrl(
        application.applicationId,
        doc.fileId,
        true,
      );
      setPreviewState(current =>
        current && current.doc.fileId === doc.fileId
          ? { doc, signedUrl: res.downloadUrl, expiresIn: res.expiresIn || 60, error: '' }
          : current,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not create signed preview link.';
      setPreviewState(current =>
        current && current.doc.fileId === doc.fileId
          ? { doc, signedUrl: null, expiresIn: 60, error: message }
          : current,
      );
    }
  }

  async function handleSave(doc: ApplicationDocument) {
    setDlState({ fileId: doc.fileId, status: 'loading' });
    try {
      const res = await bfsApi.getApplicationDocumentDownloadUrl(
        application.applicationId,
        doc.fileId,
        false,
      );
      const a = document.createElement('a');
      a.href = res.downloadUrl;
      a.download = doc.fileName;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setDlState({ fileId: doc.fileId, status: 'ready' });
      setTimeout(() => {
        setDlState(current => (current?.fileId === doc.fileId && current.status === 'ready' ? null : current));
      }, 2000);
    } catch (err) {
      setDlState(null);
      onToast(err instanceof Error ? err.message : 'Could not fetch download link.');
    }
  }

  async function handleDecision(decision: 'approve' | 'request_info' | 'reject') {
    setReviewError('');
    if (decision === 'request_info' && !infoMessage.trim()) {
      setReviewError('Enter the message describing which documents or details are needed.');
      return;
    }
    if (decision === 'reject' && !rejectReason.trim()) {
      setReviewError('Enter a rejection reason.');
      return;
    }
    setReviewBusy(decision);
    try {
      const reason =
        decision === 'request_info'
          ? infoMessage.trim()
          : decision === 'reject'
            ? rejectReason.trim()
            : undefined;
      const res = await bfsApi.reviewApplication(application.applicationId, decision, reason);
      if (res.application) {
        onUpdated(res.application);
      } else {
        onUpdated({
          ...application,
          status:
            decision === 'approve'
              ? 'approved'
              : decision === 'reject'
                ? 'rejected'
                : 'additional_information_requested',
          additionalInformationRequest: decision === 'request_info' ? reason : application.additionalInformationRequest,
          rejectionReason: decision === 'reject' ? reason : application.rejectionReason,
        });
      }
      onToast(
        decision === 'approve'
          ? `Approved${res.application?.agentId ? ` — Agent ID ${res.application.agentId}` : ''}`
          : decision === 'reject'
            ? 'Application rejected.'
            : 'Requested documents/info from applicant.',
      );
      if (decision === 'reject') setShowRejectBox(false);
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : 'Action could not be completed.');
    } finally {
      setReviewBusy(null);
    }
  }

  const uploadStageLabel = uploadProgress
    ? uploadProgress.stage === 'reading'
      ? 'Preparing document...'
      : uploadProgress.stage === 'uploading'
        ? 'Uploading document...'
        : uploadProgress.stage === 'verifying'
          ? 'Verifying file & saving to vault...'
          : 'Uploaded to document vault'
    : '';

  const isClosed = application.status === 'approved' || application.status === 'rejected';
  const docCount = Math.max(documents.length, docsLoading ? application.documentsCount : 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0F172A]/45 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-drawer-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[600px] h-full bg-white shadow-2xl flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="app-drawer-title" className="text-[19px] font-bold tracking-[-0.015em] text-[#0F172A] truncate">
              {application.fullName}
            </h2>
            <p className="mt-0.5 text-[12.5px] font-mono text-[#64748B]">
              {application.applicationId} · {application.agentType === 'csc' ? 'CSC VLE Partner' : 'Banking Sales Rep'}
            </p>
            <div className="mt-1.5 flex items-center gap-3 text-[12.5px]">
              <StatusText value={application.status} />
              {application.approvedWithoutDocuments && (
                <span className="text-[#92400E] font-medium">Approved without documents</span>
              )}
              {application.agentId && (
                <span className="font-mono font-semibold text-[#15803D]">ID: {application.agentId}</span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close application drawer"
            className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-md cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Summary */}
          <section className="grid grid-cols-2 gap-x-6 gap-y-3 pb-5 border-b border-[#E2E8F0] text-[13px]">
            <div>
              <p className="text-[11.5px] font-medium text-[#64748B]">Mobile & Email</p>
              <p className="font-mono text-[#0F172A]">{application.mobile || '—'}</p>
              <p className="text-[#475569] truncate">{application.email || '—'}</p>
            </div>
            <div>
              <p className="text-[11.5px] font-medium text-[#64748B]">Location</p>
              <p className="text-[#0F172A]">
                {[application.city, application.state].filter(Boolean).join(', ') || '—'}
              </p>
              <p className="font-mono text-[#64748B]">{application.pinCode || '—'}</p>
            </div>
            <div>
              <p className="text-[11.5px] font-medium text-[#64748B]">
                {application.agentType === 'csc' ? 'Kendra / CSC ID' : 'Bank / Territory'}
              </p>
              <p className="text-[#0F172A]">
                {application.agentType === 'csc'
                  ? application.shopName || '—'
                  : application.bankName || '—'}
              </p>
              <p className="font-mono text-[12px] text-[#64748B]">
                {application.agentType === 'csc'
                  ? application.cscId || '—'
                  : application.preferredTerritory || application.salesExperience || '—'}
              </p>
            </div>
            <div>
              <p className="text-[11.5px] font-medium text-[#64748B]">Fee & Submission</p>
              <p className="font-mono tabular-nums font-semibold text-[#0F172A]">
                {formatINR(application.registrationFee)} · <StatusText value={application.paymentStatus} />
              </p>
              <p className="text-[12px] text-[#64748B]">Applied {formatDate(application.createdAt)}</p>
            </div>
          </section>

          {application.accountClaimed === false && (
            <p className="text-[12.5px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-3.5 py-2.5">
              This applicant has not yet verified their email and claimed this application. You can still attach WhatsApp documents or send a document request below.
            </p>
          )}

          {/* Documents List */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-bold text-[#0F172A]">
                Supporting documents ({docCount})
              </h3>
              <span className="text-[12px] text-[#64748B]">
                {docCount === 0 ? 'Optional for admin' : 'Stored in private vault'}
              </span>
            </div>

            {docsLoading ? (
              <UploadProgress
                label="Loading attached documents..."
                detail="Fetching verified file metadata from the vault."
              />
            ) : docsError ? (
              <p className="text-[13px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">
                {docsError}
              </p>
            ) : documents.length === 0 ? (
              <div className="border border-dashed border-[#CBD5E1] rounded-lg px-4 py-5 text-center">
                <FileText size={22} className="mx-auto text-[#94A3B8]" aria-hidden="true" />
                <p className="mt-2 text-[13px] font-medium text-[#334155]">No documents uploaded yet</p>
                <p className="mt-1 text-[12px] text-[#64748B] max-w-sm mx-auto">
                  Applicants are prompted to upload KYC documents by default. If they shared PDFs on WhatsApp, attach them below — or approve directly as admin.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg overflow-hidden">
                {documents.map(doc => {
                  const rowDl = dlState?.fileId === doc.fileId ? dlState : null;
                  const rowPreviewBusy = previewState?.doc.fileId === doc.fileId && !previewState.signedUrl && !previewState.error;
                  return (
                    <li key={doc.fileId} className="px-4 py-3 space-y-2.5 hover:bg-[#F8FAFC]">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[13px] font-semibold text-[#0F172A] truncate">{doc.fileName}</p>
                          <p className="text-[12px] text-[#64748B]">
                            {doc.category} · <span className="font-mono tabular-nums">{formatBytes(doc.size)}</span> · {formatDateTime(doc.uploadedAt)}
                          </p>
                          {doc.description && (
                            <p className="mt-0.5 text-[12px] text-[#475569]">{doc.description}</p>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={rowPreviewBusy}
                            onClick={() => void openPreview(doc)}
                            className="px-2.5 py-1.5 text-[12px] font-medium text-[#334155] border border-[#CBD5E1] hover:bg-white rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                          >
                            <ExternalLink size={13} aria-hidden="true" />
                            <span>{rowPreviewBusy ? 'Opening...' : 'View'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={rowDl?.status === 'loading'}
                            onClick={() => void handleSave(doc)}
                            className="px-2.5 py-1.5 text-[12px] font-medium text-[#1D4ED8] border border-[#BFDBFE] hover:bg-[#EFF6FF] rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                          >
                            <Download size={13} aria-hidden="true" />
                            <span>{rowDl?.status === 'loading' ? 'Saving...' : 'Save'}</span>
                          </button>
                        </div>
                      </div>
                      {rowDl && (
                        <UploadProgress
                          compact
                          tone={rowDl.status === 'ready' ? 'success' : 'primary'}
                          percent={rowDl.status === 'ready' ? 100 : undefined}
                          label={
                            rowDl.status === 'ready'
                              ? 'Download started — signed link ready'
                              : 'Generating secure 60-second download link...'
                          }
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Upload Form (WhatsApp / Offline KYC) */}
          {canUpload && (
            <section className="pt-5 border-t border-[#E2E8F0]">
              <h3 className="text-[14px] font-bold text-[#0F172A]">Upload document on behalf of applicant</h3>
              <p className="mt-0.5 text-[12.5px] text-[#64748B]">
                Optional for admin — choose a category and pick a file (PDF, JPG, PNG, DOC, DOCX, up to 15 MB).
              </p>

              <form onSubmit={handleManualUpload} className="mt-3 space-y-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block">
                    <span className="block text-[12px] font-medium text-[#334155] mb-1">Category</span>
                    <select
                      value={category}
                      disabled={uploading}
                      onChange={e => setCategory(e.target.value)}
                      className="w-full px-3 py-2 text-[13px] bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8] disabled:opacity-60"
                    >
                      {DOCUMENT_CATEGORIES.map(cat => (
                        <option key={cat} value={cat}>{cat}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="block text-[12px] font-medium text-[#334155] mb-1">Note (optional)</span>
                    <input
                      value={description}
                      disabled={uploading}
                      onChange={e => setDescription(e.target.value)}
                      placeholder="e.g. Received via WhatsApp"
                      className="w-full px-3 py-2 text-[13px] bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8] disabled:opacity-60"
                    />
                  </label>
                </div>

                <label className="block">
                  <span className="block text-[12px] font-medium text-[#334155] mb-1">File (PDF / image / doc)</span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    disabled={uploading}
                    accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,application/pdf,image/jpeg,image/png,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    onChange={e => handleFilePicked(e.target.files?.[0] || null)}
                    className="w-full text-[12.5px] text-[#334155] disabled:opacity-60 file:mr-2.5 file:py-1.5 file:px-3 file:rounded-md file:border file:border-[#CBD5E1] file:bg-white file:text-[12px] file:font-semibold file:text-[#0F172A] file:cursor-pointer"
                  />
                </label>

                <label className="inline-flex items-center gap-2 text-[12px] text-[#475569] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoUpload}
                    disabled={uploading}
                    onChange={e => setAutoUpload(e.target.checked)}
                    className="rounded border-[#CBD5E1] text-[#1D4ED8]"
                  />
                  <span>Upload immediately after selecting a file</span>
                </label>

                {uploadProgress && (
                  <UploadProgress
                    label={uploadStageLabel}
                    detail={uploadProgress.fileName}
                    percent={uploadProgress.percent}
                    tone={uploadProgress.stage === 'done' ? 'success' : 'primary'}
                  />
                )}

                {!uploadProgress && selectedFile && (
                  <p className="text-[12px] text-[#334155] font-mono">
                    Selected: {selectedFile.name} ({formatBytes(selectedFile.size)})
                  </p>
                )}

                {uploadError && (
                  <p className="text-[12.5px] font-medium text-[#B91C1C]">{uploadError}</p>
                )}

                {(!autoUpload || (selectedFile && !uploading)) && (
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={uploading || !selectedFile}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-[12.5px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-50 cursor-pointer"
                    >
                      <Upload size={14} aria-hidden="true" />
                      <span>{uploading ? 'Uploading...' : 'Upload Document'}</span>
                    </button>
                  </div>
                )}
              </form>
            </section>
          )}

          {/* Review & Override Controls */}
          {!isClosed && (
            <section className="pt-5 border-t border-[#E2E8F0] space-y-4">
              <div>
                <h3 className="text-[14px] font-bold text-[#0F172A]">Request documents or information</h3>
                <p className="mt-0.5 text-[12.5px] text-[#64748B]">
                  Send a prompt to the applicant&apos;s page anytime{isAdmin ? ' — unlocked for System Owner even if files exist or payment is pending.' : '.'}
                </p>
                <textarea
                  rows={2}
                  value={infoMessage}
                  onChange={e => setInfoMessage(e.target.value)}
                  className="mt-2 w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                />
                <div className="mt-2 flex justify-end">
                  <button
                    type="button"
                    disabled={reviewBusy !== null}
                    onClick={() => handleDecision('request_info')}
                    className="px-3.5 py-1.5 text-[12.5px] font-semibold text-[#334155] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg disabled:opacity-60 cursor-pointer"
                  >
                    {reviewBusy === 'request_info' ? 'Sending...' : 'Request Documents / Info'}
                  </button>
                </div>
              </div>

              {showRejectBox && (
                <div className="bg-[#FEF2F2] border border-[#FECACA] rounded-lg p-3.5 space-y-2.5">
                  <label className="block">
                    <span className="block text-[12px] font-semibold text-[#991B1B] mb-1">Rejection reason</span>
                    <textarea
                      rows={2}
                      value={rejectReason}
                      onChange={e => setRejectReason(e.target.value)}
                      className="w-full px-3 py-2 text-[13px] bg-white border border-[#FCA5A5] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/30"
                    />
                  </label>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowRejectBox(false)}
                      className="px-3 py-1.5 text-[12px] font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={reviewBusy !== null}
                      onClick={() => handleDecision('reject')}
                      className="px-3.5 py-1.5 text-[12px] font-semibold text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-lg disabled:opacity-60 cursor-pointer"
                    >
                      {reviewBusy === 'reject' ? 'Rejecting...' : 'Confirm Reject'}
                    </button>
                  </div>
                </div>
              )}

              {reviewError && (
                <p className="text-[12.5px] font-medium text-[#B91C1C]">{reviewError}</p>
              )}
            </section>
          )}

          {application.status === 'rejected' && application.rejectionReason && (
            <p className="text-[13px] text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3.5 py-2.5">
              <strong>Rejection reason:</strong> {application.rejectionReason}
            </p>
          )}
        </div>

        {/* Sticky Footer */}
        {!isClosed && (
          <div className="px-6 py-4 border-t border-[#E2E8F0] bg-[#F8FAFC] space-y-2.5">
            {docCount === 0 && (
              <p className="text-[12px] text-[#92400E]">
                {isAdmin
                  ? 'No documents uploaded yet — as System Owner you can still approve directly or upload WhatsApp copies above.'
                  : 'At least one supporting document is required before staff approval.'}
              </p>
            )}
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={reviewBusy !== null}
                onClick={() => setShowRejectBox(prev => !prev)}
                className="px-3.5 py-2 text-[13px] font-semibold text-[#B91C1C] border border-[#FECACA] bg-white hover:bg-[#FEF2F2] rounded-lg disabled:opacity-60 cursor-pointer"
              >
                Reject
              </button>
              <button
                type="button"
                disabled={reviewBusy !== null || (!isAdmin && docCount === 0)}
                onClick={() => handleDecision('approve')}
                className="px-5 py-2 text-[13px] font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg disabled:opacity-50 cursor-pointer"
              >
                {reviewBusy === 'approve'
                  ? 'Approving...'
                  : docCount === 0 && isAdmin
                    ? 'Approve Without Docs'
                    : 'Approve Application'}
              </button>
            </div>
          </div>
        )}
      </div>

      {previewState && (
        <DocumentPreviewModal
          target={{
            fileName: previewState.doc.fileName,
            contentType: previewState.doc.contentType,
            size: previewState.doc.size,
            category: previewState.doc.category,
          }}
          signedUrl={previewState.signedUrl}
          expiresIn={previewState.expiresIn}
          error={previewState.error}
          onClose={() => setPreviewState(null)}
          onRetry={() => void openPreview(previewState.doc)}
        />
      )}
    </div>
  );
}
