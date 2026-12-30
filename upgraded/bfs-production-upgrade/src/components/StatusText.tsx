import { AlertTriangle, CheckCircle2, Clock, PhoneCall, XCircle } from 'lucide-react';

const STATUS_MAP: Record<string, { color: string; icon: typeof CheckCircle2; label: string }> = {
  New: { color: 'text-[#1D4ED8]', icon: Clock, label: 'New' },
  Contacted: { color: 'text-[#0F766E]', icon: PhoneCall, label: 'Contacted' },
  Processing: { color: 'text-[#B45309]', icon: Clock, label: 'Processing' },
  Approved: { color: 'text-[#15803D]', icon: CheckCircle2, label: 'Approved' },
  Rejected: { color: 'text-[#B91C1C]', icon: XCircle, label: 'Rejected' },
  PAID: { color: 'text-[#15803D]', icon: CheckCircle2, label: 'Paid' },
  PAID_VERIFIED: { color: 'text-[#15803D]', icon: CheckCircle2, label: 'Paid & verified' },
  paid: { color: 'text-[#15803D]', icon: CheckCircle2, label: 'Paid' },
  ACTIVE: { color: 'text-[#1D4ED8]', icon: Clock, label: 'Active' },
  PENDING: { color: 'text-[#B45309]', icon: Clock, label: 'Pending' },
  pending: { color: 'text-[#B45309]', icon: Clock, label: 'Pending' },
  PARTIAL: { color: 'text-[#B91C1C]', icon: AlertTriangle, label: 'Underpaid' },
  UNDERPAID: { color: 'text-[#B91C1C]', icon: AlertTriangle, label: 'Underpaid' },
  DUPLICATE_PAID: { color: 'text-[#B91C1C]', icon: AlertTriangle, label: 'Duplicate paid' },
  AMOUNT_MISMATCH_REVIEW: { color: 'text-[#B91C1C]', icon: AlertTriangle, label: 'Mismatch review' },
  EXPIRED: { color: 'text-[#64748B]', icon: XCircle, label: 'Expired' },
  CANCELLED: { color: 'text-[#64748B]', icon: XCircle, label: 'Cancelled' },
  OPEN: { color: 'text-[#B45309]', icon: AlertTriangle, label: 'Needs review' },
  MATCHED: { color: 'text-[#15803D]', icon: CheckCircle2, label: 'Matched' },
  DISMISSED: { color: 'text-[#64748B]', icon: XCircle, label: 'Dismissed' },
  waived: { color: 'text-[#475569]', icon: CheckCircle2, label: 'No fee' },
  approved: { color: 'text-[#15803D]', icon: CheckCircle2, label: 'Approved' },
  rejected: { color: 'text-[#B91C1C]', icon: XCircle, label: 'Rejected' },
  manual_verification_pending: { color: 'text-[#1D4ED8]', icon: Clock, label: 'Ready for review' },
  additional_information_requested: { color: 'text-[#B45309]', icon: AlertTriangle, label: 'Info requested' },
  payment_pending: { color: 'text-[#64748B]', icon: Clock, label: 'Payment pending' },
  active: { color: 'text-[#15803D]', icon: CheckCircle2, label: 'Active' },
  suspended: { color: 'text-[#B91C1C]', icon: XCircle, label: 'Suspended' },
  completed: { color: 'text-[#15803D]', icon: CheckCircle2, label: 'Completed' },
  draft: { color: 'text-[#B45309]', icon: Clock, label: 'Draft' },
  Fixed: { color: 'text-[#15803D]', icon: CheckCircle2, label: 'Fixed' },
  Verified: { color: 'text-[#1D4ED8]', icon: CheckCircle2, label: 'Verified' },
  'Requires Setup': { color: 'text-[#B45309]', icon: AlertTriangle, label: 'Requires setup' },
};

export function StatusText({ value }: { value: string }) {
  const entry = STATUS_MAP[value] || { color: 'text-[#475569]', icon: Clock, label: value || '—' };
  const Icon = entry.icon;
  return (
    <span className={`inline-flex items-center gap-1.5 text-[13px] font-medium whitespace-nowrap ${entry.color}`}>
      <Icon size={14} className="shrink-0" aria-hidden="true" />
      <span>{entry.label}</span>
    </span>
  );
}
