import type { Lead } from '../types/bfs';

/**
 * Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) before RFC 4180 quoting.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildLeadsCsv(leads: Lead[], includeInternalNotes = false): string {
  const headers = [
    'Lead ID',
    'Customer Name',
    'Mobile',
    'Alternate Mobile',
    'Loan Type',
    'Amount (INR)',
    'City',
    'State',
    'Employment',
    'Monthly Income (INR)',
    'Status',
    'Programme',
    'Agent ID',
    'Uploaded By',
    'Uploader Email',
    'Creator Role',
    'Assigned Staff',
    'Payment Link ID',
    'Payment Status',
    'Televerification',
    'Created Date',
    'Remarks',
    ...(includeInternalNotes ? ['Internal Notes'] : []),
  ];

  const rows = leads.map(lead => [
    lead.id,
    lead.name,
    lead.mobile,
    lead.alt || '',
    lead.loan,
    lead.amount,
    lead.city,
    lead.state,
    lead.employment,
    lead.income || 0,
    lead.status,
    lead.agentType === 'sales' ? 'Freelance Sales Rep' : 'Freelance Agent',
    lead.agentId || '',
    lead.submittedBy,
    lead.ownerEmail || '',
    lead.submittedByRole,
    (lead.assignedStaffNames || []).join('; '),
    lead.externalPayment?.linkId || '',
    lead.externalPayment?.status || '',
    lead.televerificationStatus || 'none',
    lead.date ? new Date(lead.date).toISOString().slice(0, 10) : '',
    lead.remarks || '',
    ...(includeInternalNotes ? [lead.internalNotes || ''] : []),
  ]);

  return [headers, ...rows].map(row => row.map(escapeCsvCell).join(',')).join('\r\n');
}

export function downloadCsvFile(filename: string, csvContent: string): void {
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
