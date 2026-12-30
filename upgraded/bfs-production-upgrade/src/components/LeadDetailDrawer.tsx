import { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, Copy, Download, ExternalLink, FileText, Link2, Loader2, MessageCircle, PhoneCall, Trash2, Upload, X } from 'lucide-react';
import { bfsApi } from '../api/client';
import { createDefaultTeleverification } from '../data/demoSeed';
import { formatBytes, formatDateTime, formatINR } from '../utils/format';
import { StatusText } from './StatusText';
import { UploadProgress } from './UploadProgress';
import type {
  Lead,
  LoanTeleverificationRecord,
  SessionUser,
  StaffMember,
  VerificationQuestion,
} from '../types/bfs';

interface LeadDetailDrawerProps {
  lead: Lead;
  user: SessionUser;
  staffMembers: StaffMember[];
  questions: VerificationQuestion[];
  onClose: () => void;
  onLeadUpdated: (lead: Lead) => void;
  onToast: (msg: string) => void;
}

type DrawerTab = 'summary' | 'televerification' | 'documents' | 'calls' | 'activity';

const STATUSES = ['New', 'Contacted', 'Processing', 'Approved', 'Rejected'];
const DOC_CHECKLIST = [
  'PAN',
  'Aadhaar (masked)',
  'Passport',
  'Voter ID',
  'Address Proof',
  'Salary Slip',
  'Bank Statement',
  'ITR',
  'Property Documents',
  'Business Documents',
];
const LEAD_DOC_CATEGORIES = [
  'PAN Card',
  'Aadhaar Card',
  'Photograph',
  'Bank Statement',
  'Salary Slip',
  'ITR',
  'Address Proof',
  'Identity Proof',
  'Property Documents',
  'Business Documents',
  'Loan Application Form',
  'Other',
];
const ALLOWED_DOC_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
const ALLOWED_VISIT_TYPES = new Set(['image/jpeg', 'image/png']);
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export function LeadDetailDrawer({
  lead,
  user,
  staffMembers,
  questions,
  onClose,
  onLeadUpdated,
  onToast,
}: LeadDetailDrawerProps) {
  const isAdmin = user.role === 'admin';
  const canEdit = user.role === 'admin' || user.role === 'staff';
  const [tab, setTab] = useState<DrawerTab>('summary');
  const [internalNotes, setInternalNotes] = useState(lead.internalNotes || '');
  const [statusFeedback, setStatusFeedback] = useState<{ state: 'idle' | 'saving' | 'done'; value?: string }>({ state: 'idle' });
  const [staffFeedback, setStaffFeedback] = useState<{
    state: 'idle' | 'saving' | 'done';
    uid?: string;
    name?: string;
    action?: 'assign' | 'unassign';
  }>({ state: 'idle' });
  const [notesFeedback, setNotesFeedback] = useState<'idle' | 'saving' | 'done'>('idle');
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const anyPatchBusy =
    statusFeedback.state === 'saving' || staffFeedback.state === 'saving' || notesFeedback === 'saving';

  // Televerification form state
  const [tv, setTv] = useState<LoanTeleverificationRecord>(() => createDefaultTeleverification(lead));
  const [tvLoading, setTvLoading] = useState(false);
  const [tvSaving, setTvSaving] = useState(false);
  const [tvError, setTvError] = useState('');
  const [tvSaveFeedback, setTvSaveFeedback] = useState<'idle' | 'saving-draft' | 'saving-completed' | 'done-draft' | 'done-completed'>('idle');
  const [pdfBusy, setPdfBusy] = useState(false);

  // Document upload form (real private storage)
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [leadDocs, setLeadDocs] = useState(() => lead.documents || []);
  const [docsLoading, setDocsLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadCategory, setUploadCategory] = useState<string>('PAN Card');
  const [uploadDescription, setUploadDescription] = useState('');
  const [uploadKind, setUploadKind] = useState<'document' | 'visit-image'>('document');
  const [docUploadError, setDocUploadError] = useState('');
  const [docUploadProgress, setDocUploadProgress] = useState<{
    stage: 'reading' | 'uploading' | 'verifying' | 'done';
    percent: number;
    fileName: string;
  } | null>(null);
  const [docBusyId, setDocBusyId] = useState<string | null>(null);
  const [docActionError, setDocActionError] = useState('');
  const docUploading = docUploadProgress !== null && docUploadProgress.stage !== 'done';

  // Quick call verification form
  const [callOutcome, setCallOutcome] = useState('Connected & Confirmed');
  const [callNotes, setCallNotes] = useState('');
  const [callAnswers, setCallAnswers] = useState<Record<string, string>>({});

  // Direct UPI payment link creator
  const [showLinkForm, setShowLinkForm] = useState(false);
  const [linkAmount, setLinkAmount] = useState('1500');
  const [linkPurpose, setLinkPurpose] = useState('Loan Processing Fee');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  useEffect(() => {
    setInternalNotes(lead.internalNotes || '');
    setStatusFeedback({ state: 'idle' });
    setStaffFeedback({ state: 'idle' });
    setNotesFeedback('idle');
    setTvError('');
    setTvSaveFeedback('idle');
    setLeadDocs(lead.documents || []);
    setSelectedFile(null);
    setUploadDescription('');
    setDocUploadError('');
    setDocActionError('');
    setDocUploadProgress(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setDocsLoading(true);
    bfsApi
      .getLeadDocuments(lead.id)
      .then(res => {
        setLeadDocs(res.documents);
      })
      .catch(() => {
        // Keep existing lead.documents fallback in preview mode
      })
      .finally(() => setDocsLoading(false));
    if (isAdmin && !lead.internalNotes) {
      bfsApi
        .getLeadInternalNotes(lead.id)
        .then(res => {
          if (typeof res.internal === 'string') setInternalNotes(res.internal);
        })
        .catch(() => {});
    }
    if (canEdit) {
      setTvLoading(true);
      bfsApi
        .getTeleverification(lead.id)
        .then(res => setTv(res.record))
        .catch(() => setTv(createDefaultTeleverification(lead)))
        .finally(() => setTvLoading(false));
    }
  }, [lead.id, canEdit, isAdmin]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      Object.values(timers).forEach(clearTimeout);
    };
  }, []);

  function scheduleClear(key: string, fn: () => void, ms = 2200) {
    if (timersRef.current[key]) clearTimeout(timersRef.current[key]);
    timersRef.current[key] = setTimeout(() => {
      delete timersRef.current[key];
      fn();
    }, ms);
  }

  async function handleStatusChange(nextStatus: string) {
    if (anyPatchBusy || nextStatus === lead.status) return;
    setStatusFeedback({ state: 'saving', value: nextStatus });
    try {
      const res = await bfsApi.updateLead(lead.id, { status: nextStatus });
      onLeadUpdated(res.lead);
      setStatusFeedback({ state: 'done', value: nextStatus });
      onToast(`Status updated to ${nextStatus}.`);
      scheduleClear('status', () => setStatusFeedback(cur => (cur.state === 'done' ? { state: 'idle' } : cur)));
    } catch (err) {
      setStatusFeedback({ state: 'idle' });
      onToast(err instanceof Error ? err.message : 'Status update failed.');
    }
  }

  async function toggleAssignee(member: StaffMember) {
    if (anyPatchBusy) return;
    const exists = lead.assignedStaffUids.includes(member.uid);
    const action: 'assign' | 'unassign' = exists ? 'unassign' : 'assign';
    const next = exists
      ? lead.assignedStaffUids.filter(id => id !== member.uid)
      : [...lead.assignedStaffUids, member.uid];
    setStaffFeedback({ state: 'saving', uid: member.uid, name: member.displayName, action });
    try {
      const res = await bfsApi.updateLead(lead.id, { assignedStaffUids: next });
      onLeadUpdated(res.lead);
      setStaffFeedback({ state: 'done', uid: member.uid, name: member.displayName, action });
      onToast(exists ? `${member.displayName} removed from lead.` : `${member.displayName} assigned to lead.`);
      scheduleClear('staff', () => setStaffFeedback(cur => (cur.state === 'done' ? { state: 'idle' } : cur)));
    } catch (err) {
      setStaffFeedback({ state: 'idle' });
      onToast(err instanceof Error ? err.message : 'Staff assignment failed.');
    }
  }

  async function handleSavePrivateNotes() {
    if (anyPatchBusy) return;
    setNotesFeedback('saving');
    try {
      const res = await bfsApi.updateLead(lead.id, { internalNotes });
      onLeadUpdated(res.lead);
      setNotesFeedback('done');
      onToast('Private internal note saved.');
      scheduleClear('notes', () => setNotesFeedback(cur => (cur === 'done' ? 'idle' : cur)));
    } catch (err) {
      setNotesFeedback('idle');
      onToast(err instanceof Error ? err.message : 'Failed to save private note.');
    }
  }

  async function saveTeleverification(status: 'draft' | 'completed') {
    if (tvSaving) return;
    setTvSaving(true);
    setTvError('');
    setTvSaveFeedback(status === 'completed' ? 'saving-completed' : 'saving-draft');
    try {
      const res = await bfsApi.saveTeleverification(lead.id, { ...tv, status });
      setTv(res.record);
      onLeadUpdated({
        ...lead,
        televerificationStatus: res.record.status,
        televerificationOutcome: res.record.call.outcome,
      });
      setTvSaveFeedback(status === 'completed' ? 'done-completed' : 'done-draft');
      onToast(status === 'completed' ? 'Televerification marked completed.' : `Draft saved (rev ${res.record.revision}).`);
      scheduleClear('tv', () => setTvSaveFeedback(cur => (cur.startsWith('done-') ? 'idle' : cur)));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to save televerification.';
      setTvError(message);
      setTvSaveFeedback('idle');
      onToast(message);
    } finally {
      setTvSaving(false);
    }
  }

  async function downloadPdf() {
    setPdfBusy(true);
    try {
      await bfsApi.downloadTeleverificationPdf(lead.id);
      onToast('Generated Loan Application & Televerification PDF.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'PDF generation failed.');
    } finally {
      setPdfBusy(false);
    }
  }

  function handleLeadFilePicked(file: File | null) {
    setDocUploadError('');
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const allowed = uploadKind === 'visit-image' ? ALLOWED_VISIT_TYPES : ALLOWED_DOC_TYPES;
    if (!allowed.has(file.type)) {
      setSelectedFile(null);
      setDocUploadError(
        uploadKind === 'visit-image'
          ? 'Visit photos must be JPG or PNG.'
          : 'Allowed formats: PDF, JPG, PNG, DOC, and DOCX.',
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
      setSelectedFile(null);
      setDocUploadError('File must be smaller than 15 MB.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setSelectedFile(file);
  }

  async function handleUploadDoc(e: React.FormEvent) {
    e.preventDefault();
    if (docUploading) return;
    if (!selectedFile) {
      setDocUploadError('Choose a PDF, JPG, PNG, DOC, or DOCX file first.');
      return;
    }
    const file = selectedFile;
    setDocUploadError('');
    setDocUploadProgress({ stage: 'reading', percent: 5, fileName: file.name });
    try {
      const res = await bfsApi.uploadLeadDocumentFile(
        lead.id,
        file,
        uploadCategory,
        uploadKind,
        uploadDescription.trim(),
        progress => {
          setDocUploadProgress({ ...progress, fileName: file.name });
        },
      );
      const nextDocs = [res.document, ...leadDocs];
      setLeadDocs(nextDocs);
      onLeadUpdated({ ...lead, documents: nextDocs });
      setSelectedFile(null);
      setUploadDescription('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setDocUploadProgress({ stage: 'done', percent: 100, fileName: res.document.name });
      onToast(`Uploaded ${res.document.name} to lead vault.`);
      scheduleClear('docUpload', () =>
        setDocUploadProgress(current => (current?.stage === 'done' ? null : current)),
      );
    } catch (err) {
      setDocUploadProgress(null);
      const message = err instanceof Error ? err.message : 'Upload failed.';
      setDocUploadError(message);
      onToast(message);
    }
  }

  async function handleDownloadDoc(docId: string, kind: 'document' | 'visit-image' | 'generated') {
    if (docBusyId) return;
    setDocBusyId(`dl:${docId}`);
    setDocActionError('');
    try {
      const res = await bfsApi.getLeadDocumentDownloadUrl(lead.id, docId, kind, false);
      const a = document.createElement('a');
      a.href = res.downloadUrl;
      a.rel = 'noopener noreferrer';
      a.target = '_blank';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not create download link.';
      setDocActionError(message);
      onToast(message);
    } finally {
      setDocBusyId(null);
    }
  }

  async function handleDeleteDoc(docId: string, kind: 'document' | 'visit-image' | 'generated') {
    if (docBusyId) return;
    setDocBusyId(`del:${docId}`);
    setDocActionError('');
    try {
      await bfsApi.deleteDocument(lead.id, docId, kind);
      const nextDocs = leadDocs.filter(d => d.id !== docId);
      setLeadDocs(nextDocs);
      onLeadUpdated({ ...lead, documents: nextDocs });
      onToast('Document removed from vault.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Delete failed.';
      setDocActionError(message);
      onToast(message);
    } finally {
      setDocBusyId(null);
    }
  }

  async function handleSaveCall(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await bfsApi.addCallRecord(lead.id, {
        outcome: callOutcome,
        notes: callNotes,
        answers: callAnswers,
      });
      onLeadUpdated({ ...lead, callRecords: [res.callRecord, ...(lead.callRecords || [])] });
      setCallNotes('');
      setCallAnswers({});
      onToast('Call verification record saved.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save call.');
    }
  }

  const tabs: Array<{ id: DrawerTab; label: string }> = [
    { id: 'summary', label: 'Summary' },
    ...(canEdit ? [{ id: 'televerification' as const, label: 'Televerification' }] : []),
    { id: 'documents', label: `Documents (${leadDocs.length})` },
    ...(canEdit ? [{ id: 'calls' as const, label: 'Call Check' }] : []),
    { id: 'activity', label: 'Activity' },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex justify-end" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Lead details for ${lead.name}`}
        className="w-full max-w-2xl bg-white h-full border-l border-[#E2E8F0] shadow-2xl flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-6 py-5 border-b border-[#E2E8F0] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <p className="font-mono text-[12px] text-[#64748B]">
              {lead.id} · Submitted {formatDateTime(lead.date)}
            </p>
            <h2 className="mt-1 text-[22px] font-bold tracking-[-0.02em] text-[#0F172A] truncate">{lead.name}</h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[#475569]">
              <StatusText value={lead.status} />
              <span aria-hidden="true">·</span>
              <span>{lead.loan}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums font-semibold text-[#0F172A]">{formatINR(lead.amount)}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lead details"
            className="p-2 text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] rounded-lg cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>

        {/* Drawer Tabs */}
        <div role="tablist" aria-label="Lead detail sections" className="px-6 border-b border-[#E2E8F0] flex items-center gap-6 overflow-x-auto shrink-0 bg-[#F8FAFC]">
          {tabs.map(t => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`py-3 text-[13px] font-semibold border-b-2 whitespace-nowrap cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/40 rounded-t ${
                tab === t.id
                  ? 'border-[#1D4ED8] text-[#1D4ED8]'
                  : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {tab === 'summary' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-[13px]">
                <InfoRow label="Primary mobile" value={lead.mobile} mono />
                <InfoRow label="Alternate mobile" value={lead.alt || 'Not provided'} mono />
                <InfoRow label="Location" value={`${lead.city}, ${lead.state}`} />
                <InfoRow label="Employment & income" value={`${lead.employment} · ${formatINR(lead.income)}/mo`} />
                <InfoRow label="Uploaded by" value={`${lead.submittedBy} (${lead.ownerEmail})`} />
                <InfoRow label="Agent ID & programme" value={`${lead.agentId || 'Direct'} · ${lead.agentTypeLabel}`} mono />
              </div>

              <div className="pt-4 border-t border-[#E2E8F0]">
                <p className="text-[12px] font-semibold text-[#64748B] mb-1.5">Customer remarks</p>
                <p className="text-[14px] text-[#334155] leading-relaxed">{lead.remarks || 'No remarks provided.'}</p>
              </div>

              {(() => {
                const upiPay = lead.upiPayment || lead.externalPayment;
                const fullPayUrl = upiPay?.paymentUrl
                  ? upiPay.paymentUrl.startsWith('http')
                    ? upiPay.paymentUrl
                    : `${window.location.origin}${upiPay.paymentUrl}`
                  : '';
                const waShare = fullPayUrl
                  ? `https://wa.me/?text=${encodeURIComponent(`Hello ${lead.name}, please pay ${formatINR(upiPay?.expectedAmount || 0)} for Bharat Financial Services via Direct UPI:\n${fullPayUrl}`)}`
                  : '';
                return (
                  <div className="pt-4 border-t border-[#E2E8F0] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[12px] font-semibold text-[#64748B]">Direct UPI payment</p>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => setShowLinkForm(v => !v)}
                          className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                        >
                          <Link2 size={13} aria-hidden="true" />
                          <span>{upiPay ? 'New payment link' : 'Create payment link'}</span>
                        </button>
                      )}
                    </div>

                    {upiPay && (
                      <div className="p-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl space-y-3">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[13px]">
                          <InfoRow label="Link / Ref" value={upiPay.linkId} mono />
                          <InfoRow label="Status" value={upiPay.status} />
                          <InfoRow label="Received" value={formatINR(upiPay.amountPaid)} mono />
                          <InfoRow label="Expected" value={formatINR(upiPay.expectedAmount)} mono />
                        </div>
                        {upiPay.utr && (
                          <p className="font-mono text-[12px] text-[#475569]">Bank UTR: {upiPay.utr}</p>
                        )}
                        {fullPayUrl && (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(fullPayUrl).catch(() => {});
                                setLinkCopied(true);
                                onToast('Payment link copied.');
                                setTimeout(() => setLinkCopied(false), 2000);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-semibold bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] cursor-pointer"
                            >
                              {linkCopied ? <Check size={13} className="text-[#15803D]" /> : <Copy size={13} />}
                              <span>{linkCopied ? 'Copied' : 'Copy link'}</span>
                            </button>
                            <a
                              href={waShare}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-semibold text-[#15803D] bg-[#F0FDF4] border border-[#BBF7D0] rounded-md hover:bg-[#DCFCE7]"
                            >
                              <MessageCircle size={13} />
                              <span>WhatsApp</span>
                            </a>
                            <a
                              href={upiPay.paymentUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9]"
                            >
                              <ExternalLink size={13} />
                              <span>Open checkout</span>
                            </a>
                            {canEdit && upiPay.status === 'PENDING' && (
                              <button
                                type="button"
                                disabled={linkBusy}
                                onClick={async () => {
                                  setLinkBusy(true);
                                  try {
                                    await bfsApi.runUpiAction({ action: 'cancel_link', linkId: upiPay.linkId });
                                    onLeadUpdated({
                                      ...lead,
                                      upiPayment: { ...upiPay, status: 'CANCELLED' },
                                    });
                                    onToast('Payment link cancelled.');
                                  } catch (err) {
                                    onToast(err instanceof Error ? err.message : 'Cancel failed.');
                                  } finally {
                                    setLinkBusy(false);
                                  }
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-semibold text-[#B91C1C] bg-white border border-[#FECACA] rounded-md hover:bg-[#FEF2F2] cursor-pointer disabled:opacity-50"
                              >
                                Cancel link
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {canEdit && showLinkForm && (
                      <form
                        onSubmit={async e => {
                          e.preventDefault();
                          setLinkBusy(true);
                          try {
                            const res = await bfsApi.createUpiPaymentLink({
                              targetType: 'lead',
                              targetId: lead.id,
                              customerName: lead.name,
                              amount: Number(linkAmount),
                              purpose: linkPurpose.trim() || 'Loan Processing Fee',
                            });
                            onLeadUpdated({
                              ...lead,
                              upiPayment: {
                                linkId: res.link.linkId,
                                status: 'PENDING',
                                amountPaid: 0,
                                expectedAmount: res.link.amount,
                                amountComparison: 'PENDING',
                                paymentUrl: res.link.paymentUrl,
                                gateway: 'direct-upi',
                                syncedAt: Date.now(),
                              },
                            });
                            setShowLinkForm(false);
                            onToast(`Payment link ${res.link.linkId} created.`);
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Could not create link.');
                          } finally {
                            setLinkBusy(false);
                          }
                        }}
                        className="p-3.5 bg-[#F8FAFC] border border-[#CBD5E1] rounded-xl grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end"
                      >
                        <label className="block">
                          <span className="block text-[11px] font-medium text-[#64748B] mb-1">Amount (₹)</span>
                          <input
                            required
                            type="number"
                            min={1}
                            max={100000}
                            value={linkAmount}
                            onChange={e => setLinkAmount(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-[13px] font-mono bg-white border border-[#CBD5E1] rounded-lg"
                          />
                        </label>
                        <label className="block">
                          <span className="block text-[11px] font-medium text-[#64748B] mb-1">Purpose</span>
                          <input
                            required
                            value={linkPurpose}
                            onChange={e => setLinkPurpose(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-[13px] bg-white border border-[#CBD5E1] rounded-lg"
                          />
                        </label>
                        <button
                          type="submit"
                          disabled={linkBusy}
                          className="px-3 py-1.5 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60"
                        >
                          {linkBusy ? 'Creating…' : 'Generate link'}
                        </button>
                      </form>
                    )}
                  </div>
                );
              })()}

              {canEdit && (
                <div className="pt-4 border-t border-[#E2E8F0] space-y-5">
                  <div className="space-y-2">
                    <label htmlFor="lead-status-select" className="block text-[12px] font-semibold text-[#64748B]">
                      Update lead status
                    </label>
                    <div className="flex flex-wrap items-center gap-3">
                      <select
                        id="lead-status-select"
                        disabled={anyPatchBusy}
                        aria-busy={statusFeedback.state === 'saving'}
                        value={statusFeedback.state === 'saving' && statusFeedback.value ? statusFeedback.value : lead.status}
                        onChange={e => handleStatusChange(e.target.value)}
                        className="w-full sm:w-64 px-3 py-2 text-[14px] font-medium border border-[#CBD5E1] rounded-lg bg-white disabled:opacity-60 disabled:cursor-wait"
                      >
                        {STATUSES.map(s => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                      {statusFeedback.state === 'saving' && (
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#1D4ED8]">
                          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                          <span>Updating...</span>
                        </span>
                      )}
                      {statusFeedback.state === 'done' && (
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#15803D]">
                          <CheckCircle2 size={14} aria-hidden="true" />
                          <span>Updated</span>
                        </span>
                      )}
                    </div>
                    {statusFeedback.state !== 'idle' && (
                      <div className="max-w-sm">
                        <UploadProgress
                          compact
                          tone={statusFeedback.state === 'done' ? 'success' : 'primary'}
                          percent={statusFeedback.state === 'done' ? 100 : undefined}
                          label={
                            statusFeedback.state === 'done'
                              ? `Status updated to ${statusFeedback.value}`
                              : `Updating status to ${statusFeedback.value}...`
                          }
                        />
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[12px] font-semibold text-[#64748B]">Assign staff</p>
                      {staffFeedback.state === 'saving' && (
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#1D4ED8]">
                          <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                          <span>{staffFeedback.action === 'unassign' ? 'Removing...' : 'Assigning...'}</span>
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {staffMembers.map(member => {
                        const assigned = lead.assignedStaffUids.includes(member.uid);
                        const isTargetBusy = staffFeedback.state === 'saving' && staffFeedback.uid === member.uid;
                        const isTargetDone = staffFeedback.state === 'done' && staffFeedback.uid === member.uid;
                        return (
                          <button
                            key={member.uid}
                            type="button"
                            disabled={anyPatchBusy}
                            aria-busy={isTargetBusy}
                            onClick={() => toggleAssignee(member)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold rounded-lg border transition-colors ${
                              assigned
                                ? 'bg-[#0F172A] text-white border-[#0F172A]'
                                : 'bg-white text-[#475569] border-[#CBD5E1] hover:bg-[#F8FAFC]'
                            } ${isTargetBusy ? 'ring-2 ring-[#1D4ED8]/30 cursor-wait' : 'cursor-pointer'} disabled:opacity-60 disabled:cursor-not-allowed`}
                          >
                            {isTargetBusy && <Loader2 size={13} className="animate-spin shrink-0" aria-hidden="true" />}
                            {!isTargetBusy && isTargetDone && (
                              <CheckCircle2 size={13} className={assigned ? 'text-[#86EFAC] shrink-0' : 'text-[#15803D] shrink-0'} aria-hidden="true" />
                            )}
                            <span>
                              {isTargetBusy
                                ? `${staffFeedback.action === 'unassign' ? 'Removing' : 'Assigning'} ${member.displayName}...`
                                : `${member.displayName} (${member.agentTypeScope})`}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {staffFeedback.state !== 'idle' && (
                      <div className="max-w-sm">
                        <UploadProgress
                          compact
                          tone={staffFeedback.state === 'done' ? 'success' : 'primary'}
                          percent={staffFeedback.state === 'done' ? 100 : undefined}
                          label={
                            staffFeedback.state === 'done'
                              ? staffFeedback.action === 'unassign'
                                ? `${staffFeedback.name} removed from lead`
                                : `${staffFeedback.name} assigned to lead`
                              : staffFeedback.action === 'unassign'
                                ? `Removing ${staffFeedback.name}...`
                                : `Assigning ${staffFeedback.name}...`
                          }
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {isAdmin && (
                <div className="pt-4 border-t border-[#E2E8F0] space-y-2.5">
                  <label htmlFor="admin-private-notes" className="block text-[12px] font-semibold text-[#15803D]">
                    Private internal notes (System Owner only)
                  </label>
                  <textarea
                    id="admin-private-notes"
                    rows={3}
                    disabled={notesFeedback === 'saving'}
                    value={internalNotes}
                    onChange={e => {
                      setInternalNotes(e.target.value);
                      if (notesFeedback === 'done') setNotesFeedback('idle');
                    }}
                    placeholder="Notes hidden from agents and staff..."
                    className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#1D4ED8] disabled:opacity-60 disabled:bg-[#F8FAFC]"
                  />
                  {notesFeedback !== 'idle' && (
                    <UploadProgress
                      compact
                      tone={notesFeedback === 'done' ? 'success' : 'primary'}
                      percent={notesFeedback === 'done' ? 100 : undefined}
                      label={notesFeedback === 'done' ? 'Private note saved' : 'Saving private note...'}
                    />
                  )}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={anyPatchBusy}
                      aria-busy={notesFeedback === 'saving'}
                      onClick={handleSavePrivateNotes}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 text-[13px] font-semibold text-white bg-[#0F172A] rounded-lg hover:bg-[#1E293B] cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                    >
                      {notesFeedback === 'saving' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                      {notesFeedback === 'done' && <CheckCircle2 size={14} className="text-[#86EFAC]" aria-hidden="true" />}
                      <span>
                        {notesFeedback === 'saving'
                          ? 'Saving...'
                          : notesFeedback === 'done'
                            ? 'Saved'
                            : 'Save private note'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {tab === 'televerification' && canEdit && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E2E8F0]">
                <div>
                  <h3 className="text-[16px] font-semibold text-[#0F172A]">Loan Televerification Form</h3>
                  <p className="text-[12px] text-[#64748B]">
                    Revision <span className="font-mono">{tv.revision}</span> · Status: {tv.status} · Masked PAN/ID only
                  </p>
                </div>
                <button
                  type="button"
                  disabled={pdfBusy}
                  onClick={downloadPdf}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg cursor-pointer disabled:opacity-60"
                >
                  <Download size={15} aria-hidden="true" />
                  <span>{pdfBusy ? 'Generating...' : 'Download PDF'}</span>
                </button>
              </div>

              {pdfBusy && (
                <UploadProgress
                  label="Generating Loan Application & Televerification PDF..."
                  detail="Building masked multi-page dossier and preparing download."
                />
              )}

              {tvLoading ? (
                <UploadProgress
                  label="Loading saved televerification form..."
                  detail="Fetching latest revision from secure records."
                />
              ) : (
                <>
                  <SectionGrid title="Applicant & Contact">
                    <TextInput label="Applicant name" value={tv.applicant.name} onChange={v => setTv(p => ({ ...p, applicant: { ...p.applicant, name: v } }))} />
                    <TextInput label="Father / Spouse name" value={tv.applicant.fatherOrSpouseName} onChange={v => setTv(p => ({ ...p, applicant: { ...p.applicant, fatherOrSpouseName: v } }))} />
                    <TextInput label="Date of birth" type="date" value={tv.applicant.dateOfBirth} onChange={v => setTv(p => ({ ...p, applicant: { ...p.applicant, dateOfBirth: v } }))} />
                    <SelectInput
                      label="Gender"
                      value={tv.applicant.gender}
                      onChange={v => setTv(p => ({ ...p, applicant: { ...p.applicant, gender: v } }))}
                      options={[
                        { value: '', label: 'Select gender' },
                        { value: 'male', label: 'Male' },
                        { value: 'female', label: 'Female' },
                        { value: 'third_gender', label: 'Other / Third Gender' },
                        { value: 'prefer_not_to_say', label: 'Prefer not to say' },
                      ]}
                    />
                    <SelectInput
                      label="Marital status"
                      value={tv.applicant.maritalStatus}
                      onChange={v => setTv(p => ({ ...p, applicant: { ...p.applicant, maritalStatus: v } }))}
                      options={[
                        { value: '', label: 'Select status' },
                        { value: 'married', label: 'Married' },
                        { value: 'single', label: 'Single / Unmarried' },
                        { value: 'divorced', label: 'Divorced' },
                        { value: 'widowed', label: 'Widowed' },
                        { value: 'other', label: 'Other' },
                      ]}
                    />
                    <SelectInput
                      label="Residence type"
                      value={tv.applicant.residenceType}
                      onChange={v => setTv(p => ({ ...p, applicant: { ...p.applicant, residenceType: v } }))}
                      options={[
                        { value: '', label: 'Select residence type' },
                        { value: 'self_owned', label: 'Owned (Self)' },
                        { value: 'family_owned', label: 'Family Owned' },
                        { value: 'rented', label: 'Rented' },
                        { value: 'company_provided', label: 'Company Provided' },
                        { value: 'paying_guest', label: 'Paying Guest (PG)' },
                        { value: 'hostel', label: 'Hostel' },
                        { value: 'other', label: 'Other' },
                      ]}
                    />
                    <TextInput label="Email" value={tv.contact.email} onChange={v => setTv(p => ({ ...p, contact: { ...p.contact, email: v } }))} />
                    <TextInput label="Street address" value={tv.address.line1} onChange={v => setTv(p => ({ ...p, address: { ...p.address, line1: v } }))} />
                    <TextInput label="City" value={tv.address.city} onChange={v => setTv(p => ({ ...p, address: { ...p.address, city: v } }))} />
                    <TextInput label="State" value={tv.address.state} onChange={v => setTv(p => ({ ...p, address: { ...p.address, state: v } }))} />
                    <TextInput label="PIN code (optional)" value={tv.address.pinCode} onChange={v => setTv(p => ({ ...p, address: { ...p.address, pinCode: v.replace(/\D/g, '').slice(0, 6) } }))} />
                  </SectionGrid>

                  <SectionGrid title="Employment & Income">
                    <SelectInput
                      label="Employment type"
                      value={tv.employment.type}
                      onChange={v => setTv(p => ({ ...p, employment: { ...p.employment, type: v as LoanTeleverificationRecord['employment']['type'] } }))}
                      options={[
                        { value: 'salaried_private', label: 'Salaried (Private)' },
                        { value: 'salaried_government', label: 'Salaried (Government)' },
                        { value: 'self_employed', label: 'Self-Employed / Business' },
                      ]}
                    />
                    <TextInput label="Organisation / Business" value={tv.employment.organisation} onChange={v => setTv(p => ({ ...p, employment: { ...p.employment, organisation: v } }))} />
                    <TextInput label="Designation" value={tv.employment.designation} onChange={v => setTv(p => ({ ...p, employment: { ...p.employment, designation: v } }))} />
                    <TextInput label="Net monthly income (₹)" value={tv.employment.netMonthlyIncome} onChange={v => setTv(p => ({ ...p, employment: { ...p.employment, netMonthlyIncome: v } }))} />
                    <TextInput label="Last year ITR (₹)" value={tv.employment.lastYearItrAmount} onChange={v => setTv(p => ({ ...p, employment: { ...p.employment, lastYearItrAmount: v } }))} />
                  </SectionGrid>

                  <SectionGrid title="Loan Requirement & Offer">
                    <TextInput label="Requested amount (₹)" value={tv.loan.requestedAmount} onChange={v => setTv(p => ({ ...p, loan: { ...p.loan, requestedAmount: v } }))} />
                    <TextInput label="Requested tenure (months)" value={tv.loan.requestedTenureMonths} onChange={v => setTv(p => ({ ...p, loan: { ...p.loan, requestedTenureMonths: v } }))} />
                    <TextInput label="Offered amount (₹)" value={tv.loan.offeredAmount} onChange={v => setTv(p => ({ ...p, loan: { ...p.loan, offeredAmount: v } }))} />
                    <TextInput label="Estimated EMI (₹)" value={tv.loan.estimatedEmi} onChange={v => setTv(p => ({ ...p, loan: { ...p.loan, estimatedEmi: v } }))} />
                    <TextInput label="Loan purpose" value={tv.loan.purpose} onChange={v => setTv(p => ({ ...p, loan: { ...p.loan, purpose: v } }))} />
                    <SelectInput
                      label="Repayment mode"
                      value={tv.loan.repaymentMode}
                      onChange={v => setTv(p => ({ ...p, loan: { ...p.loan, repaymentMode: v } }))}
                      options={[
                        { value: '', label: 'Select mode' },
                        { value: 'NACH', label: 'NACH / Auto-Debit' },
                        { value: 'ECS', label: 'ECS' },
                        { value: 'UPI', label: 'UPI AutoPay' },
                        { value: 'Standing Instruction', label: 'Standing Instruction' },
                        { value: 'Other', label: 'Other' },
                      ]}
                    />
                  </SectionGrid>

                  <SectionGrid title="Bank & Masked KYC">
                    <TextInput label="Bank name" value={tv.bank.bankName} onChange={v => setTv(p => ({ ...p, bank: { ...p.bank, bankName: v } }))} />
                    <TextInput label="IFSC code" value={tv.bank.ifsc} onChange={v => setTv(p => ({ ...p, bank: { ...p.bank, ifsc: v.toUpperCase() } }))} />
                    <TextInput label="Account last 4 digits" value={tv.bank.accountLast4} onChange={v => setTv(p => ({ ...p, bank: { ...p.bank, accountLast4: v.slice(0, 4) } }))} />
                    <TextInput label="PAN last 4 chars" value={tv.kyc.panLast4} onChange={v => setTv(p => ({ ...p, kyc: { ...p.kyc, panLast4: v.toUpperCase().slice(0, 4) } }))} />
                  </SectionGrid>

                  <SectionGrid title="References & Nominee (Masked)">
                    <TextInput
                      label="Reference 1 name"
                      value={tv.references[0]?.name || ''}
                      onChange={v =>
                        setTv(p => {
                          const next = [...(p.references || [])];
                          next[0] = { name: v, relationship: next[0]?.relationship || '', contactLast4: next[0]?.contactLast4 || '' };
                          return { ...p, references: next };
                        })
                      }
                    />
                    <TextInput
                      label="Reference 1 contact (last 4)"
                      value={tv.references[0]?.contactLast4 || ''}
                      onChange={v =>
                        setTv(p => {
                          const next = [...(p.references || [])];
                          next[0] = { name: next[0]?.name || '', relationship: next[0]?.relationship || '', contactLast4: v.replace(/\D/g, '').slice(0, 4) };
                          return { ...p, references: next };
                        })
                      }
                    />
                    <TextInput label="Nominee name" value={tv.nominee.name} onChange={v => setTv(p => ({ ...p, nominee: { ...p.nominee, name: v } }))} />
                    <TextInput label="Nominee relationship" value={tv.nominee.relationship} onChange={v => setTv(p => ({ ...p, nominee: { ...p.nominee, relationship: v } }))} />
                  </SectionGrid>

                  <SectionGrid title="Manager & Post-Sanction">
                    <TextInput label="Assigned manager name" value={tv.manager.name} onChange={v => setTv(p => ({ ...p, manager: { ...p.manager, name: v } }))} />
                    <TextInput label="Manager code" value={tv.manager.code} onChange={v => setTv(p => ({ ...p, manager: { ...p.manager, code: v } }))} />
                    <TextInput label="Approved amount (₹)" value={tv.postSanction.approvedAmount} onChange={v => setTv(p => ({ ...p, postSanction: { ...p.postSanction, approvedAmount: v } }))} />
                    <TextInput label="Disbursed amount (₹)" value={tv.postSanction.disbursedAmount} onChange={v => setTv(p => ({ ...p, postSanction: { ...p.postSanction, disbursedAmount: v } }))} />
                    <TextInput label="Disbursement date" type="date" value={tv.postSanction.disbursementDate} onChange={v => setTv(p => ({ ...p, postSanction: { ...p.postSanction, disbursementDate: v } }))} />
                    <TextInput label="Lender loan acct (last 4)" value={tv.postSanction.lenderLoanAccountLast4} onChange={v => setTv(p => ({ ...p, postSanction: { ...p.postSanction, lenderLoanAccountLast4: v.slice(0, 4) } }))} />
                  </SectionGrid>

                  <div className="pt-4 border-t border-[#E2E8F0]">
                    <p className="text-[13px] font-semibold text-[#0F172A] mb-2">Documents checked on call</p>
                    <div className="flex flex-wrap gap-2">
                      {DOC_CHECKLIST.map(doc => {
                        const checked = tv.documentsProvided.includes(doc);
                        return (
                          <button
                            key={doc}
                            type="button"
                            onClick={() =>
                              setTv(p => ({
                                ...p,
                                documentsProvided: checked
                                  ? p.documentsProvided.filter(d => d !== doc)
                                  : [...p.documentsProvided, doc],
                              }))
                            }
                            className={`px-2.5 py-1 text-[12px] font-medium rounded-md border cursor-pointer ${
                              checked
                                ? 'bg-[#EFF6FF] border-[#1D4ED8] text-[#1D4ED8]'
                                : 'bg-white border-[#CBD5E1] text-[#475569]'
                            }`}
                          >
                            {doc}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <SectionGrid title="Call Outcome & Consent">
                    <label className="block">
                      <span className="block text-[12px] font-medium text-[#64748B] mb-1">Outcome</span>
                      <select
                        value={tv.call.outcome}
                        onChange={e => setTv(p => ({ ...p, call: { ...p.call, outcome: e.target.value as LoanTeleverificationRecord['call']['outcome'] } }))}
                        className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
                      >
                        <option value="connected">Connected</option>
                        <option value="callback_requested">Callback requested</option>
                        <option value="no_answer">No answer</option>
                        <option value="customer_unavailable">Unavailable</option>
                        <option value="wrong_number">Wrong number</option>
                        <option value="declined">Declined</option>
                      </select>
                    </label>
                    <div className="space-y-2 pt-2 sm:pt-5">
                      <label className="flex items-center gap-2 text-[13px] text-[#334155]">
                        <input
                          type="checkbox"
                          checked={tv.call.customerConsent}
                          onChange={e => setTv(p => ({ ...p, call: { ...p.call, customerConsent: e.target.checked } }))}
                        />
                        <span>Customer consent confirmed</span>
                      </label>
                      <label className="flex items-center gap-2 text-[13px] text-[#334155]">
                        <input
                          type="checkbox"
                          checked={tv.call.customerConfirmed}
                          onChange={e => setTv(p => ({ ...p, call: { ...p.call, customerConfirmed: e.target.checked } }))}
                        />
                        <span>Customer confirmed entered details</span>
                      </label>
                    </div>
                  </SectionGrid>

                  <label className="block">
                    <span className="block text-[12px] font-medium text-[#64748B] mb-1">Verifier remarks</span>
                    <textarea
                      rows={3}
                      value={tv.call.remarks}
                      onChange={e => setTv(p => ({ ...p, call: { ...p.call, remarks: e.target.value } }))}
                      className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg"
                    />
                  </label>

                  {tvError && (
                    <div role="alert" className="p-3 text-[13px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg">
                      {tvError}
                    </div>
                  )}

                  {tvSaveFeedback !== 'idle' && (
                    <UploadProgress
                      compact
                      tone={tvSaveFeedback.startsWith('done-') ? 'success' : 'primary'}
                      percent={tvSaveFeedback.startsWith('done-') ? 100 : undefined}
                      label={
                        tvSaveFeedback === 'saving-completed'
                          ? 'Completing televerification form...'
                          : tvSaveFeedback === 'saving-draft'
                            ? 'Saving draft...'
                            : tvSaveFeedback === 'done-completed'
                              ? 'Televerification marked completed'
                              : `Draft saved (rev ${tv.revision})`
                      }
                    />
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                    <button
                      type="button"
                      disabled={tvSaving}
                      onClick={() => saveTeleverification('draft')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                    >
                      {tvSaveFeedback === 'saving-draft' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                      <span>{tvSaveFeedback === 'saving-draft' ? 'Saving...' : 'Save draft'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={tvSaving}
                      onClick={() => saveTeleverification('completed')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                    >
                      {tvSaveFeedback === 'saving-completed' && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                      <span>{tvSaveFeedback === 'saving-completed' ? 'Saving...' : 'Mark completed'}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'documents' && (
            <div className="space-y-5">
              <form onSubmit={handleUploadDoc} className="p-4 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block">
                    <span className="block text-[12px] font-medium text-[#64748B] mb-1">Upload type</span>
                    <select
                      value={uploadKind}
                      disabled={docUploading}
                      onChange={e => {
                        const nextKind = e.target.value as 'document' | 'visit-image';
                        setUploadKind(nextKind);
                        setSelectedFile(null);
                        setDocUploadError('');
                        if (fileInputRef.current) fileInputRef.current.value = '';
                      }}
                      className="w-full px-3 py-2 text-[13px] bg-white border border-[#CBD5E1] rounded-lg disabled:opacity-60"
                    >
                      <option value="document">Supporting Doc</option>
                      {isAdmin && <option value="visit-image">Visit Photo (JPG/PNG)</option>}
                    </select>
                  </label>
                  {uploadKind === 'document' && (
                    <label className="block">
                      <span className="block text-[12px] font-medium text-[#64748B] mb-1">Category</span>
                      <select
                        value={uploadCategory}
                        disabled={docUploading}
                        onChange={e => setUploadCategory(e.target.value)}
                        className="w-full px-3 py-2 text-[13px] bg-white border border-[#CBD5E1] rounded-lg disabled:opacity-60"
                      >
                        {LEAD_DOC_CATEGORIES.map(cat => (
                          <option key={cat} value={cat}>{cat}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>

                <label className="block">
                  <span className="block text-[12px] font-medium text-[#64748B] mb-1">
                    {uploadKind === 'visit-image' ? 'Choose JPG or PNG photo (max 15 MB)' : 'Choose PDF, JPG, PNG, DOC, or DOCX (max 15 MB)'}
                  </span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    disabled={docUploading}
                    accept={
                      uploadKind === 'visit-image'
                        ? '.jpg,.jpeg,.png,image/jpeg,image/png'
                        : '.pdf,.jpg,.jpeg,.png,.doc,.docx,application/pdf,image/jpeg,image/png,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                    }
                    onChange={e => handleLeadFilePicked(e.target.files?.[0] || null)}
                    className="block w-full text-[13px] text-[#334155] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-[#CBD5E1] file:text-[12px] file:font-semibold file:bg-white file:text-[#0F172A] hover:file:bg-[#F1F5F9] file:cursor-pointer disabled:opacity-60"
                  />
                </label>

                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    value={uploadDescription}
                    disabled={docUploading}
                    onChange={e => setUploadDescription(e.target.value)}
                    placeholder="Optional note (e.g. Verified copy from customer)"
                    className="flex-1 px-3 py-2 text-[13px] bg-white border border-[#CBD5E1] rounded-lg disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={docUploading || !selectedFile}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {docUploading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Upload size={14} aria-hidden="true" />}
                    <span>{docUploading ? 'Uploading...' : 'Upload file'}</span>
                  </button>
                </div>

                {docUploadError && (
                  <div role="alert" className="p-2.5 text-[12.5px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg">
                    {docUploadError}
                  </div>
                )}

                {docUploadProgress && (
                  <UploadProgress
                    compact
                    tone={docUploadProgress.stage === 'done' ? 'success' : 'primary'}
                    percent={docUploadProgress.percent}
                    label={
                      docUploadProgress.stage === 'done'
                        ? `Uploaded ${docUploadProgress.fileName}`
                        : docUploadProgress.stage === 'verifying'
                          ? `Verifying & saving ${docUploadProgress.fileName}...`
                          : docUploadProgress.stage === 'reading'
                            ? `Reading ${docUploadProgress.fileName}...`
                            : `Uploading ${docUploadProgress.fileName}...`
                    }
                  />
                )}
              </form>

              {docActionError && (
                <div role="alert" className="p-2.5 text-[12.5px] text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg">
                  {docActionError}
                </div>
              )}

              {docsLoading ? (
                <UploadProgress
                  label="Loading lead documents..."
                  detail="Fetching uploaded files from the private vault."
                />
              ) : (
                <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-xl">
                  {leadDocs.map(doc => {
                    const isDownloading = docBusyId === `dl:${doc.id}`;
                    const isDeleting = docBusyId === `del:${doc.id}`;
                    return (
                      <div key={doc.id} className="p-4 flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3 min-w-0">
                          <FileText size={18} className="text-[#64748B] shrink-0" />
                          <div className="min-w-0">
                            <p className="text-[13px] font-semibold text-[#0F172A] truncate">{doc.name}</p>
                            <p className="text-[11px] text-[#64748B] font-mono">
                              {doc.category || doc.kind} · {formatBytes(doc.sizeBytes)}
                              {doc.sha256 ? ` · SHA ${doc.sha256}` : ''}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={Boolean(docBusyId)}
                            onClick={() => handleDownloadDoc(doc.id, doc.kind)}
                            aria-label={`Download ${doc.name}`}
                            className="p-2 text-[#475569] hover:text-[#1D4ED8] hover:bg-[#F1F5F9] rounded-lg cursor-pointer disabled:opacity-50"
                          >
                            {isDownloading ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              disabled={Boolean(docBusyId)}
                              onClick={() => handleDeleteDoc(doc.id, doc.kind)}
                              aria-label={`Delete ${doc.name}`}
                              className="p-2 text-[#64748B] hover:text-[#B91C1C] hover:bg-[#FEF2F2] rounded-lg cursor-pointer disabled:opacity-50"
                            >
                              {isDeleting ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {leadDocs.length === 0 && (
                    <p className="p-8 text-center text-[13px] text-[#64748B]">No files uploaded yet.</p>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'calls' && canEdit && (
            <div className="space-y-6">
              <form onSubmit={handleSaveCall} className="space-y-4 p-4 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl">
                <h3 className="text-[14px] font-semibold text-[#0F172A]">Log telephone verification check</h3>
                <select
                  value={callOutcome}
                  onChange={e => setCallOutcome(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] bg-white border border-[#CBD5E1] rounded-lg"
                >
                  <option>Connected & Confirmed</option>
                  <option>Callback Requested</option>
                  <option>No Answer</option>
                  <option>Not Eligible / Declined</option>
                </select>
                {questions.filter(q => q.active).map(q => (
                  <label key={q.id} className="block">
                    <span className="block text-[12px] font-medium text-[#334155] mb-1">{q.prompt}</span>
                    <select
                      value={callAnswers[q.id] || ''}
                      onChange={e => setCallAnswers(a => ({ ...a, [q.id]: e.target.value }))}
                      className="w-full px-3 py-2 text-[13px] bg-white border border-[#CBD5E1] rounded-lg"
                    >
                      <option value="">Select answer...</option>
                      {q.options.map(opt => (
                        <option key={opt} value={opt}>{opt}</option>
                      ))}
                    </select>
                  </label>
                ))}
                <textarea
                  rows={2}
                  value={callNotes}
                  onChange={e => setCallNotes(e.target.value)}
                  placeholder="Call summary notes..."
                  className="w-full px-3 py-2 text-[13px] bg-white border border-[#CBD5E1] rounded-lg"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 px-4 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] rounded-lg cursor-pointer"
                >
                  <PhoneCall size={14} />
                  <span>Save Call Log</span>
                </button>
              </form>

              <div className="space-y-3">
                {(lead.callRecords || []).map(rec => (
                  <div key={rec.id} className="p-4 border border-[#E2E8F0] rounded-xl text-[13px]">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#0F172A]">{rec.outcome}</span>
                      <span className="font-mono text-[11px] text-[#64748B]">{formatDateTime(rec.calledAt)}</span>
                    </div>
                    <p className="mt-1 text-[#475569]">{rec.notes}</p>
                    <p className="mt-1 text-[11px] text-[#64748B]">By {rec.calledBy}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'activity' && (
            <div className="divide-y divide-[#E2E8F0]">
              {(lead.activity || []).map(act => (
                <div key={act.id} className="py-3.5 text-[13px]">
                  <div className="flex items-center justify-between gap-4">
                    <span className="font-semibold text-[#0F172A]">{act.action}</span>
                    <span className="font-mono text-[11px] text-[#64748B] whitespace-nowrap">{formatDateTime(act.at)}</span>
                  </div>
                  <p className="mt-0.5 text-[#475569]">{act.detail}</p>
                  <p className="mt-0.5 text-[11px] text-[#64748B]">Actor: {act.actor}</p>
                </div>
              ))}
              {(lead.activity || []).length === 0 && (
                <p className="py-8 text-center text-[13px] text-[#64748B]">No recorded activity yet.</p>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

function InfoRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <p className="text-[11px] font-medium text-[#64748B]">{label}</p>
      <p className={`mt-0.5 text-[#0F172A] font-medium break-words ${mono ? 'font-mono tabular-nums text-[12.5px]' : ''}`}>
        {value}
      </p>
    </div>
  );
}

function SectionGrid({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="pt-4 border-t border-[#E2E8F0]">
      <h4 className="text-[13px] font-semibold text-[#0F172A] mb-3">{title}</h4>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{children}</div>
    </div>
  );
}

function TextInput({
  label,
  value,
  onChange,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
}) {
  return (
    <label className="block">
      <span className="block text-[12px] font-medium text-[#64748B] mb-1">{label}</span>
      <input
        type={type}
        value={value}
        onChange={e => onChange(e.target.value)}
        className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#1D4ED8]"
      />
    </label>
  );
}

function SelectInput({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  const hasCurrent = !value || options.some(opt => opt.value === value);
  return (
    <label className="block">
      <span className="block text-[12px] font-medium text-[#64748B] mb-1">{label}</span>
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
      >
        {options.map(opt => (
          <option key={opt.value || '__empty'} value={opt.value}>{opt.label}</option>
        ))}
        {!hasCurrent && <option value={value}>{value}</option>}
      </select>
    </label>
  );
}
