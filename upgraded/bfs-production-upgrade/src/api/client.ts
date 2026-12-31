import type {
  AgentApplication,
  AgentProfile,
  ApplicationDocument,
  AuditItem,
  DashboardNotification,
  DirectUpiGatewayStatus,
  FeeSettings,
  Lead,
  LeadDocument,
  LoanTeleverificationRecord,
  PaymentRecord,
  PermissionCatalogItem,
  PublicCheckoutState,
  SessionUser,
  StaffMember,
  StaffRoleTemplate,
  TelephoneCallRecord,
  UnmatchedCredit,
  UpiPaymentLink,
  VerificationQuestion,
} from '../types/bfs';

let authToken: string | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };
  if (options.body && !headers['content-type']) {
    headers['content-type'] = 'application/json';
  }
  if (authToken) {
    headers.authorization = `Bearer ${authToken}`;
  }
  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export interface AuthConfigResponse {
  mode: 'live' | 'preview' | 'unconfigured';
  serverConfigured: boolean;
  firebaseWebConfigured: boolean;
  firebaseConfig: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
  } | null;
}

export const bfsApi = {
  getAuthConfig: () => apiFetch<AuthConfigResponse>('/api/auth/config'),
  getMe: () =>
    apiFetch<{
      ok: boolean;
      user?: SessionUser;
      needsBootstrap?: boolean;
      bootstrapStatus?: {
        configured: boolean;
        isBootstrapEmail: boolean;
        emailVerified?: boolean;
        disabled?: boolean;
        alreadyAdmin?: boolean;
        locked?: boolean;
        canBootstrap?: boolean;
        needsMarkerRepair?: boolean;
        message?: string;
      };
      error?: string;
    }>('/api/auth/me'),
  bootstrapAdmin: () =>
    apiFetch<{ success: boolean; email: string; role: string; message: string }>('/api/auth/bootstrap-admin', {
      method: 'POST',
    }),
  getLeadInternalNotes: (leadId: string) =>
    apiFetch<{ internal: string }>(`/api/leads/${encodeURIComponent(leadId)}/internal-notes`),
  getDemoAccounts: () => apiFetch<{ accounts: Array<SessionUser & { label: string; description: string }> }>('/api/auth/demo-accounts'),
  createSession: (uid: string) => apiFetch<{ ok: true; token: string; user: SessionUser }>('/api/auth/session', { method: 'POST', body: JSON.stringify({ uid }) }),
  logout: () => apiFetch<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  getFees: () => apiFetch<{ cscFee: number; salesFee: number; currency: string }>('/api/public/registration-fee'),
  submitApplication: (payload: Record<string, unknown>) =>
    apiFetch<{ ok: true; application: AgentApplication }>('/api/public/applications', { method: 'POST', body: JSON.stringify(payload) }),
  getSummary: () =>
    apiFetch<{
      totalLeads: number;
      statusCounts: Record<string, number>;
      totalPipeline: number;
      approvedVolume: number;
      cscCount: number;
      salesCount: number;
      totalAgents: number;
      pendingApplications: number;
      totalCollected: number;
      paymentIssuesCount: number;
      storageUsedMb: number;
      storageQuotaMb: number;
      environment: string;
      fees: FeeSettings;
      unreadNotifications: number;
    }>('/api/dashboard/summary'),
  getLeads: (q = '') => apiFetch<{ ok: true; leads: Lead[]; totalVisible: number }>(`/api/leads${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  createLead: (payload: Partial<Lead>) => apiFetch<{ ok: true; lead: Lead }>('/api/leads', { method: 'POST', body: JSON.stringify(payload) }),
  updateLead: (leadId: string, patch: { status?: string; internalNotes?: string; assignedStaffUids?: string[] }) =>
    apiFetch<{ ok: true; lead: Lead }>(`/api/leads/${encodeURIComponent(leadId)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  getTeleverification: (leadId: string) =>
    apiFetch<{ ok: true; record: LoanTeleverificationRecord }>(`/api/leads/${encodeURIComponent(leadId)}/televerification`),
  saveTeleverification: (leadId: string, record: LoanTeleverificationRecord) =>
    apiFetch<{ ok: true; record: LoanTeleverificationRecord }>(`/api/leads/${encodeURIComponent(leadId)}/televerification`, {
      method: 'PUT',
      body: JSON.stringify(record),
    }),
  downloadTeleverificationPdf: async (leadId: string) => {
    const res = await fetch(`/api/leads/${encodeURIComponent(leadId)}/televerification/pdf`, {
      headers: authToken ? { authorization: `Bearer ${authToken}` } : {},
    });
    if (!res.ok) throw new Error('Could not generate PDF dossier.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `BFS_Loan_Application_${leadId}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },
  getLeadDocuments: (leadId: string) =>
    apiFetch<{ ok: true; documents: LeadDocument[] }>(`/api/leads/${encodeURIComponent(leadId)}/documents`),
  uploadLeadDocumentFile: async (
    leadId: string,
    file: File,
    category: string,
    kind: 'document' | 'visit-image' = 'document',
    description = '',
    onProgress?: (state: { stage: 'reading' | 'uploading' | 'verifying' | 'done'; percent: number }) => void,
  ): Promise<{ ok: true; document: LeadDocument }> => {
    onProgress?.({ stage: 'reading', percent: 5 });
    const contentBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onprogress = evt => {
        if (evt.lengthComputable && evt.total > 0) {
          onProgress?.({ stage: 'reading', percent: 5 + Math.round((evt.loaded / evt.total) * 15) });
        }
      };
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsDataURL(file);
    });

    const payload = JSON.stringify({
      fileName: file.name,
      contentType: file.type || (kind === 'visit-image' ? 'image/jpeg' : 'application/pdf'),
      size: file.size,
      category: kind === 'visit-image' ? 'Visit Image' : category,
      kind,
      description,
      contentBase64,
    });

    return new Promise<{ ok: true; document: LeadDocument }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/leads/${encodeURIComponent(leadId)}/documents/upload`);
      xhr.setRequestHeader('content-type', 'application/json');
      if (authToken) xhr.setRequestHeader('authorization', `Bearer ${authToken}`);

      xhr.upload.onprogress = evt => {
        if (evt.lengthComputable && evt.total > 0) {
          const uploadPct = 20 + Math.round((evt.loaded / evt.total) * 65);
          if (evt.loaded >= evt.total) {
            onProgress?.({ stage: 'verifying', percent: 90 });
          } else {
            onProgress?.({ stage: 'uploading', percent: Math.min(85, uploadPct) });
          }
        }
      };

      xhr.upload.onload = () => {
        onProgress?.({ stage: 'verifying', percent: 92 });
      };

      xhr.onload = () => {
        let parsed: any = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {
          parsed = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.({ stage: 'done', percent: 100 });
          resolve(parsed as { ok: true; document: LeadDocument });
        } else {
          reject(new Error(parsed.error || `Request failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading document. Check your connection and retry.'));
      xhr.onabort = () => reject(new Error('Upload cancelled.'));

      onProgress?.({ stage: 'uploading', percent: 20 });
      xhr.send(payload);
    });
  },
  getLeadDocumentDownloadUrl: (leadId: string, fileId: string, kind: 'document' | 'visit-image' | 'generated' = 'document', preview = false) =>
    apiFetch<{ ok: true; downloadUrl: string; expiresIn: number }>(
      `/api/leads/${encodeURIComponent(leadId)}/documents/${encodeURIComponent(fileId)}/download-url?kind=${encodeURIComponent(kind)}${preview ? '&preview=1' : ''}`,
    ),
  uploadDocument: (leadId: string, payload: { name: string; kind: string; sizeBytes: number; mimeType: string }) =>
    apiFetch<{ ok: true; document: LeadDocument }>(`/api/leads/${encodeURIComponent(leadId)}/documents`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteDocument: (leadId: string, docId: string, kind: 'document' | 'visit-image' | 'generated' = 'document') =>
    apiFetch<{ ok: true }>(
      `/api/leads/${encodeURIComponent(leadId)}/documents/${encodeURIComponent(docId)}?kind=${encodeURIComponent(kind)}`,
      { method: 'DELETE' },
    ),
  addCallRecord: (leadId: string, payload: { outcome: string; notes: string; answers: Record<string, string> }) =>
    apiFetch<{ ok: true; callRecord: TelephoneCallRecord }>(`/api/leads/${encodeURIComponent(leadId)}/calls`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getApplications: () => apiFetch<{ ok: true; applications: AgentApplication[] }>('/api/applications'),
  reviewApplication: (id: string, decision: 'approve' | 'reject' | 'request_info', reason?: string) =>
    apiFetch<{ ok: true; application: AgentApplication }>(`/api/applications/${encodeURIComponent(id)}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ decision, reason }),
    }),
  getApplicationDocuments: (id: string) =>
    apiFetch<{ ok: true; documents: ApplicationDocument[] }>(`/api/applications/${encodeURIComponent(id)}/documents`),
  uploadApplicationDocument: async (
    id: string,
    file: File,
    category: string,
    description = '',
    onProgress?: (state: { stage: 'reading' | 'uploading' | 'verifying' | 'done'; percent: number }) => void,
  ): Promise<{ ok: true; document: ApplicationDocument }> => {
    onProgress?.({ stage: 'reading', percent: 5 });
    const contentBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onprogress = evt => {
        if (evt.lengthComputable && evt.total > 0) {
          onProgress?.({ stage: 'reading', percent: 5 + Math.round((evt.loaded / evt.total) * 15) });
        }
      };
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsDataURL(file);
    });

    const payload = JSON.stringify({
      fileName: file.name,
      contentType: file.type || 'application/pdf',
      size: file.size,
      category,
      description,
      contentBase64,
    });

    return new Promise<{ ok: true; document: ApplicationDocument }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/applications/${encodeURIComponent(id)}/documents/upload`);
      xhr.setRequestHeader('content-type', 'application/json');
      if (authToken) xhr.setRequestHeader('authorization', `Bearer ${authToken}`);

      xhr.upload.onprogress = evt => {
        if (evt.lengthComputable && evt.total > 0) {
          const uploadPct = 20 + Math.round((evt.loaded / evt.total) * 65);
          if (evt.loaded >= evt.total) {
            onProgress?.({ stage: 'verifying', percent: 90 });
          } else {
            onProgress?.({ stage: 'uploading', percent: Math.min(85, uploadPct) });
          }
        }
      };

      xhr.upload.onload = () => {
        onProgress?.({ stage: 'verifying', percent: 92 });
      };

      xhr.onload = () => {
        let parsed: any = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {
          parsed = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.({ stage: 'done', percent: 100 });
          resolve(parsed as { ok: true; document: ApplicationDocument });
        } else {
          reject(new Error(parsed.error || `Request failed (${xhr.status})`));
        }
      };

      xhr.onerror = () => reject(new Error('Network error while uploading document. Check your connection and retry.'));
      xhr.onabort = () => reject(new Error('Upload cancelled.'));

      onProgress?.({ stage: 'uploading', percent: 20 });
      xhr.send(payload);
    });
  },
  getApplicationDocumentDownloadUrl: (id: string, fileId: string, preview = false) =>
    apiFetch<{ ok: true; downloadUrl: string; expiresIn: number }>(
      `/api/applications/${encodeURIComponent(id)}/documents/${encodeURIComponent(fileId)}/download-url${preview ? '?preview=1' : ''}`,
    ),
  getAgents: () => apiFetch<{ ok: true; agents: AgentProfile[] }>('/api/agents'),
  setAgentStatus: (uid: string, status: 'active' | 'suspended', reason: string) =>
    apiFetch<{ ok: true; agent: AgentProfile }>(`/api/agents/${encodeURIComponent(uid)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reason }),
    }),
  getPayments: () =>
    apiFetch<{
      ok: true;
      mode: 'test' | 'live';
      payments: PaymentRecord[];
      links: UpiPaymentLink[];
      unmatchedCredits: UnmatchedCredit[];
      gateway: DirectUpiGatewayStatus;
      fees: FeeSettings;
    }>('/api/payments'),
  updateFees: (fees: FeeSettings) =>
    apiFetch<{ ok: true; fees: FeeSettings }>('/api/payments/fees', {
      method: 'PUT',
      body: JSON.stringify(fees),
    }),
  createUpiOrder: (payload: {
    targetType: 'application' | 'lead' | 'standalone';
    targetId?: string;
    amount?: number;
    customerName?: string;
    label?: string;
  }) =>
    apiFetch<{
      ok: true;
      order: {
        orderId: string;
        gatewayOrderId: string;
        mode: 'test' | 'live';
        targetType: 'application' | 'lead' | 'standalone';
        targetId: string;
        targetName: string;
        label: string;
        baseAmountPaise: number;
        payableAmountPaise: number;
        payableAmount: number;
        upiUri: string;
        status: string;
        expiresAtMs: number;
      };
    }>('/api/payments/upi/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createUpiPaymentLink: (payload: {
    targetType: 'lead' | 'application' | 'standalone';
    targetId?: string;
    customerName?: string;
    amount: number;
    purpose: string;
    expiresInHours?: number;
  }) =>
    apiFetch<{ ok: true; link: UpiPaymentLink }>('/api/payments/upi/links', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  runUpiAction: (payload: {
    action: 'cancel_link' | 'dismiss_credit' | 'match_credit' | 'manual_mark_paid';
    linkId?: string;
    eventId?: string;
    orderId?: string;
    utr?: string;
    amount?: number;
    bankCode?: string;
  }) =>
    apiFetch<{ ok: true; status?: string; matched?: boolean }>('/api/payments/upi/action', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getPublicCheckout: (token: string) =>
    apiFetch<{ ok: true; checkout: PublicCheckoutState }>(
      `/api/public/checkout/${encodeURIComponent(token)}`,
    ),
  submitCheckoutUtr: (token: string, utr: string) =>
    apiFetch<{ ok: true; submittedUtr: string }>(
      `/api/public/checkout/${encodeURIComponent(token)}/utr`,
      {
        method: 'POST',
        body: JSON.stringify({ utr }),
      },
    ),
  createPublicApplicationPayment: (applicationId: string) =>
    apiFetch<{
      ok: true;
      order: {
        orderId: string;
        mode: 'test' | 'live';
        payableAmount: number;
        payableAmountPaise: number;
        baseAmountPaise: number;
        upiUri: string;
        status: string;
        expiresAtMs: number;
      };
    }>(`/api/public/applications/${encodeURIComponent(applicationId)}/pay`, {
      method: 'POST',
    }),
  getPublicApplicationPaymentStatus: (applicationId: string) =>
    apiFetch<{
      ok: true;
      status: 'PENDING' | 'PAID_VERIFIED' | 'EXPIRED' | 'CANCELLED';
      utrMasked?: string;
      amountPaid?: number;
    }>(`/api/public/applications/${encodeURIComponent(applicationId)}/pay`),
  getStaff: () =>
    apiFetch<{
      ok: true;
      roles: StaffRoleTemplate[];
      members: StaffMember[];
      permissionCatalog?: PermissionCatalogItem[];
      canManageStaff?: boolean;
      canManageRoles?: boolean;
    }>('/api/staff'),
  createRole: (payload: {
    id: string;
    name: string;
    description: string;
    agentTypeScope: 'all' | 'csc' | 'sales';
    leadScope: 'all' | 'assigned';
    permissions: Record<string, boolean>;
  }) =>
    apiFetch<{ ok: true; role: StaffRoleTemplate }>('/api/staff/roles', { method: 'POST', body: JSON.stringify(payload) }),
  updateRole: (
    roleId: string,
    payload: {
      name: string;
      description: string;
      agentTypeScope: 'all' | 'csc' | 'sales';
      leadScope: 'all' | 'assigned';
      permissions: Record<string, boolean>;
    },
  ) =>
    apiFetch<{ ok: true; role: StaffRoleTemplate }>(`/api/staff/roles/${encodeURIComponent(roleId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  inviteStaff: (payload: { displayName: string; email: string; roleId: string }) =>
    apiFetch<{ ok: true; member: StaffMember }>('/api/staff/members', { method: 'POST', body: JSON.stringify(payload) }),
  toggleStaffMember: (uid: string, action: 'toggle' | 'suspend' | 'resume' | 'revoke' = 'toggle') =>
    apiFetch<{ ok: true; status?: string; message?: string; member: Partial<StaffMember> & { uid: string; active: boolean } }>(
      `/api/staff/members/${encodeURIComponent(uid)}/toggle`,
      { method: 'PATCH', body: JSON.stringify({ action }) },
    ),
  getQuestions: () => apiFetch<{ ok: true; questions: VerificationQuestion[] }>('/api/verification-questions'),
  addQuestion: (payload: { prompt: string; options: string[] }) =>
    apiFetch<{ ok: true; question: VerificationQuestion }>('/api/verification-questions', { method: 'POST', body: JSON.stringify(payload) }),
  toggleQuestion: (id: string) =>
    apiFetch<{ ok: true; question: VerificationQuestion }>(`/api/verification-questions/${encodeURIComponent(id)}/toggle`, { method: 'PATCH' }),
  getNotifications: () => apiFetch<{ ok: true; notifications: DashboardNotification[] }>('/api/notifications'),
  markNotificationsRead: () => apiFetch<{ ok: true }>('/api/notifications/mark-read', { method: 'POST' }),
  getAudit: () => apiFetch<{ ok: true; items: AuditItem[]; envStatus: Array<{ key: string; configured: boolean; scope: string }> }>('/api/audit'),
};
