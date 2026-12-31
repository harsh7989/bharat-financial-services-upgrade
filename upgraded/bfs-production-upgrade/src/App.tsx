import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CreditCard,
  FileSearch,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { bfsApi, setAuthToken, type AuthConfigResponse } from './api/client';
import { getBundledFirebaseConfig, signOutFirebase, subscribeFirebaseAuth, type FirebaseWebConfig } from './lib/firebaseAuth';
import { PublicSite } from './components/PublicSite';
import { PartnerApplicationPage } from './components/PartnerApplicationPage';
import { PublicCheckoutPage } from './components/PublicCheckoutPage';
import { LoginModal } from './components/LoginModal';
import { OverviewPanel } from './components/OverviewPanel';
import { LeadsDesk } from './components/LeadsDesk';
import { LeadDetailDrawer } from './components/LeadDetailDrawer';
import { NewLeadModal } from './components/NewLeadModal';
import { AgentsPanel, ApplicationsPanel } from './components/ApplicationsAndAgents';
import { PaymentsPanel } from './components/PaymentsPanel';
import { QuestionsPanel, StaffPanel } from './components/StaffAndQuestions';
import { AuditReadinessPanel } from './components/AuditReadinessPanel';
import type {
  AgentApplication,
  AgentProfile,
  AuditItem,
  DashboardNotification,
  DirectUpiGatewayStatus,
  FeeSettings,
  Lead,
  PaymentRecord,
  PermissionCatalogItem,
  SessionUser,
  StaffMember,
  StaffRoleTemplate,
  UnmatchedCredit,
  UpiPaymentLink,
  VerificationQuestion,
} from './types/bfs';

type AppRoute = 'public' | 'apply' | 'workspace' | 'checkout';
type WorkspaceView = 'overview' | 'leads' | 'applications' | 'agents' | 'payments' | 'staff' | 'questions' | 'audit';

const SESSION_HINT_KEY = 'bfs_had_session';
const LAST_VIEW_KEY = 'bfs_last_view';
const CACHED_SHELL_KEY = 'bfs_user_shell';
const CACHED_FB_CONFIG_KEY = 'bfs_fb_public_cfg';
const VALID_VIEWS = new Set<WorkspaceView>(['overview', 'leads', 'applications', 'agents', 'payments', 'staff', 'questions', 'audit']);

function readInitialCheckoutToken(): string {
  const m = window.location.pathname.match(/^\/pay\/([A-Za-z0-9_-]+)\/?$/);
  return m ? m[1] : '';
}

function getInitialCheckoutToken(): string {
  return readInitialCheckoutToken();
}

function readDashboardViewFromUrl(): WorkspaceView | null {
  const m = window.location.pathname.match(/^\/dashboard(?:\/([a-z-]+))?\/?$/i);
  if (!m) return null;
  const candidate = (m[1] || 'overview').toLowerCase() as WorkspaceView;
  return VALID_VIEWS.has(candidate) ? candidate : 'overview';
}

function hasSessionHint(): boolean {
  try {
    return window.localStorage.getItem(SESSION_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

function setSessionHint(active: boolean) {
  try {
    if (active) window.localStorage.setItem(SESSION_HINT_KEY, '1');
    else window.localStorage.removeItem(SESSION_HINT_KEY);
  } catch {
    // ignore storage errors
  }
}

function readCachedUserShell(): SessionUser | null {
  try {
    const raw = window.localStorage.getItem(CACHED_SHELL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionUser>;
    if (!parsed?.uid || !parsed?.role || parsed.role === 'applicant') return null;
    return {
      uid: String(parsed.uid),
      email: String(parsed.email || ''),
      displayName: String(parsed.displayName || 'BFS User'),
      role: parsed.role,
      staffRoleName: parsed.staffRoleName,
      agentTypeScope: parsed.agentTypeScope,
      agentId: parsed.agentId,
      permissions: Array.isArray(parsed.permissions) ? parsed.permissions : [],
    };
  } catch {
    return null;
  }
}

function saveCachedUserShell(nextUser: SessionUser | null) {
  try {
    if (!nextUser || nextUser.role === 'applicant') {
      window.localStorage.removeItem(CACHED_SHELL_KEY);
      return;
    }
    // Non-sensitive UI shell fields only — NO tokens, NO leads, NO payments, NO documents.
    window.localStorage.setItem(
      CACHED_SHELL_KEY,
      JSON.stringify({
        uid: nextUser.uid,
        email: nextUser.email,
        displayName: nextUser.displayName,
        role: nextUser.role,
        staffRoleName: nextUser.staffRoleName,
        agentTypeScope: nextUser.agentTypeScope,
        agentId: nextUser.agentId,
        permissions: nextUser.permissions,
      }),
    );
  } catch {
    // ignore storage errors
  }
}

function readSavedView(): WorkspaceView {
  const fromUrl = readDashboardViewFromUrl();
  if (fromUrl) return fromUrl;
  try {
    const saved = window.localStorage.getItem(LAST_VIEW_KEY) as WorkspaceView | null;
    if (saved && VALID_VIEWS.has(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return 'overview';
}

function saveView(nextView: WorkspaceView) {
  try {
    window.localStorage.setItem(LAST_VIEW_KEY, nextView);
  } catch {
    // ignore storage errors
  }
}

function syncDashboardUrl(nextView: WorkspaceView) {
  try {
    const target = `/dashboard/${nextView}`;
    if (window.location.pathname !== target) {
      window.history.replaceState({}, '', target);
    }
  } catch {
    // ignore history errors
  }
}

function readCachedFirebaseConfig(): FirebaseWebConfig | null {
  try {
    const raw = window.localStorage.getItem(CACHED_FB_CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<FirebaseWebConfig>;
    if (!parsed?.apiKey || !parsed?.authDomain || !parsed?.projectId || !parsed?.appId) return null;
    return {
      apiKey: String(parsed.apiKey),
      authDomain: String(parsed.authDomain),
      projectId: String(parsed.projectId),
      storageBucket: String(parsed.storageBucket || ''),
      messagingSenderId: String(parsed.messagingSenderId || ''),
      appId: String(parsed.appId),
    };
  } catch {
    return null;
  }
}

function saveCachedFirebaseConfig(cfg: FirebaseWebConfig | null) {
  try {
    if (!cfg) window.localStorage.removeItem(CACHED_FB_CONFIG_KEY);
    else window.localStorage.setItem(CACHED_FB_CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

export default function App() {
  const initialCheckout = getInitialCheckoutToken();
  const initialShell = !initialCheckout && (hasSessionHint() || Boolean(readDashboardViewFromUrl())) ? readCachedUserShell() : null;
  const [checkoutToken] = useState<string>(() => initialCheckout);
  const [route, setRoute] = useState<AppRoute>(() =>
    initialCheckout ? 'checkout' : initialShell ? 'workspace' : 'public',
  );
  const routeRef = useRef<AppRoute>(route);
  useEffect(() => {
    routeRef.current = route;
  }, [route]);
  const [applyDefaultType, setApplyDefaultType] = useState<'csc' | 'sales'>('csc');
  const [showLogin, setShowLogin] = useState(false);
  const [user, setUser] = useState<SessionUser | null>(() => initialShell);
  const [authConfig, setAuthConfig] = useState<AuthConfigResponse | null>(null);
  const [authMode, setAuthMode] = useState<'live' | 'preview' | 'unconfigured'>(() =>
    getBundledFirebaseConfig() || readCachedFirebaseConfig() ? 'live' : 'preview',
  );
  const [restoringSession, setRestoringSession] = useState<boolean>(
    () => !initialCheckout && !initialShell && (hasSessionHint() || Boolean(readDashboardViewFromUrl())),
  );
  const [view, setView] = useState<WorkspaceView>(() => readSavedView());
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [toast, setToast] = useState('');

  // Data state
  const [fees, setFees] = useState<FeeSettings>({ cscFee: 499, salesFee: 0 });
  const [leads, setLeads] = useState<Lead[]>([]);
  const [leadsPresetStatus, setLeadsPresetStatus] = useState<string>('all');
  const [leadsPresetQuery, setLeadsPresetQuery] = useState<string>('');
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [showNewLead, setShowNewLead] = useState(false);
  const [summary, setSummary] = useState({
    totalLeads: 0,
    statusCounts: { New: 0, Contacted: 0, Processing: 0, Approved: 0, Rejected: 0 } as Record<string, number>,
    totalPipeline: 0,
    approvedVolume: 0,
    cscCount: 0,
    salesCount: 0,
    totalAgents: 0,
    pendingApplications: 0,
    totalCollected: 0,
    paymentIssuesCount: 0,
    storageUsedMb: 0,
    storageQuotaMb: 5120,
    environment: 'sandbox',
  });
  const [notifications, setNotifications] = useState<DashboardNotification[]>([]);
  const [applications, setApplications] = useState<AgentApplication[]>([]);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [upiLinks, setUpiLinks] = useState<UpiPaymentLink[]>([]);
  const [unmatchedCredits, setUnmatchedCredits] = useState<UnmatchedCredit[]>([]);
  const [gatewayStatus, setGatewayStatus] = useState<DirectUpiGatewayStatus>({
    configured: false,
    reachable: false,
    mode: 'test',
    merchantVpa: '',
    merchantName: 'Bharat Financial Services',
    bankFilterMode: 'all',
    imapEnabled: false,
    imapConnected: false,
    activeOrders: 0,
    unmatchedCredits: 0,
    pendingWebhooks: 0,
    lastImapSyncAtMs: null,
  });
  const [staffRoles, setStaffRoles] = useState<StaffRoleTemplate[]>([]);
  const [staffMembers, setStaffMembers] = useState<StaffMember[]>([]);
  const [permissionCatalog, setPermissionCatalog] = useState<PermissionCatalogItem[]>([]);
  const [canManageRoles, setCanManageRoles] = useState(false);
  const [questions, setQuestions] = useState<VerificationQuestion[]>([]);
  const [auditItems, setAuditItems] = useState<AuditItem[]>([]);
  const [envStatus, setEnvStatus] = useState<Array<{ key: string; configured: boolean; scope: string }>>([]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast(current => (current === msg ? '' : current));
    }, 3600);
  }, []);

  useEffect(() => {
    bfsApi
      .getFees()
      .then(res => setFees({ cscFee: res.cscFee, salesFee: res.salesFee }))
      .catch(() => {});
  }, []);

  const loadWorkspaceData = useCallback(async (currentUser: SessionUser) => {
    const [sumRes, leadsRes, notifRes] = await Promise.allSettled([
      bfsApi.getSummary(),
      bfsApi.getLeads(),
      bfsApi.getNotifications(),
    ]);
    if (sumRes.status === 'fulfilled') {
      setSummary(sumRes.value);
      setFees(sumRes.value.fees);
    }
    if (leadsRes.status === 'fulfilled') setLeads(leadsRes.value.leads);
    else setLeads([]);
    if (notifRes.status === 'fulfilled') setNotifications(notifRes.value.notifications);
    else setNotifications([]);

    if (currentUser.role === 'admin' || currentUser.role === 'staff') {
      const [appRes, agentRes, payRes, staffRes, qRes, audRes] = await Promise.allSettled([
        bfsApi.getApplications(),
        currentUser.role === 'admin' ? bfsApi.getAgents() : Promise.resolve({ ok: true as const, agents: [] }),
        bfsApi.getPayments(),
        bfsApi.getStaff(),
        bfsApi.getQuestions(),
        bfsApi.getAudit(),
      ]);
      if (appRes.status === 'fulfilled') setApplications(appRes.value.applications);
      else setApplications([]);
      if (agentRes.status === 'fulfilled') setAgents(agentRes.value.agents);
      else setAgents([]);
      if (payRes.status === 'fulfilled') {
        setPayments(payRes.value.payments);
        setUpiLinks(payRes.value.links || []);
        setUnmatchedCredits(payRes.value.unmatchedCredits || []);
        setGatewayStatus(payRes.value.gateway);
      } else {
        setPayments([]);
        setUpiLinks([]);
        setUnmatchedCredits([]);
      }
      if (staffRes.status === 'fulfilled') {
        setStaffRoles(staffRes.value.roles);
        setStaffMembers(staffRes.value.members);
        setPermissionCatalog(staffRes.value.permissionCatalog || []);
        setCanManageRoles(Boolean(staffRes.value.canManageRoles));
      } else {
        setStaffRoles([]);
        setStaffMembers([]);
        setPermissionCatalog([]);
        setCanManageRoles(false);
      }
      if (qRes.status === 'fulfilled') setQuestions(qRes.value.questions);
      else setQuestions([]);
      if (audRes.status === 'fulfilled') {
        setAuditItems(audRes.value.items);
        setEnvStatus(audRes.value.envStatus);
      } else {
        setAuditItems([]);
        setEnvStatus([]);
      }
    }
  }, []);

  useEffect(() => {
    if (user && route === 'workspace') {
      saveView(view);
      syncDashboardUrl(view);
    }
  }, [user, route, view]);

  useEffect(() => {
    let unsubscribe = () => {};
    let cancelled = false;
    let startedFirebaseSub = false;
    let dataLoadedForUid = '';

    const clearToPublic = () => {
      const onApplyPage = routeRef.current === 'apply';
      setSessionHint(false);
      saveCachedUserShell(null);
      if (!onApplyPage) setAuthToken(null);
      setUser(null);
      setRestoringSession(false);
      if (!getInitialCheckoutToken() && !onApplyPage) {
        setRoute('public');
        if (window.location.pathname.startsWith('/dashboard')) {
          try {
            window.history.replaceState({}, '', '/');
          } catch {
            // ignore
          }
        }
      }
    };

    const startFirebaseListener = (fbCfg: Parameters<typeof subscribeFirebaseAuth>[0]) => {
      if (startedFirebaseSub || cancelled) return;
      startedFirebaseSub = true;
      unsubscribe = subscribeFirebaseAuth(fbCfg, async (fbUser, idToken, isSettled) => {
        if (cancelled) return;
        if (!fbUser) {
          if (isSettled) clearToPublic();
          return;
        }
        if (!idToken) {
          // Transient token refresh failure during rapid reload — do not drop session.
          return;
        }
        setAuthToken(idToken);
        if (routeRef.current === 'apply') {
          // Let the Partner Onboarding flow manage applicant/unassigned accounts without ejecting them.
          setRestoringSession(false);
          return;
        }
        try {
          const me = await bfsApi.getMe();
          if (cancelled) return;
          if (me.ok && me.user && me.user.role !== 'applicant') {
            setSessionHint(true);
            saveCachedUserShell(me.user);
            setShowLogin(false);
            setUser(me.user);
            setRestoringSession(false);
            if (!getInitialCheckoutToken()) {
              const saved = readSavedView();
              const allowed = me.user.role === 'agent' && saved !== 'overview' && saved !== 'leads' ? 'overview' : saved;
              setView(allowed);
              setRoute('workspace');
              syncDashboardUrl(allowed);
            }
            if (dataLoadedForUid !== me.user.uid) {
              dataLoadedForUid = me.user.uid;
              loadWorkspaceData(me.user).catch(() => {});
            }
          } else {
            clearToPublic();
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          // Only drop session on explicit auth denial (401/403), never on transient reload aborts.
          if (/401|403|sign in|authentication|expired|invalid|suspended/i.test(msg)) {
            clearToPublic();
          } else if (!cancelled) {
            setRestoringSession(false);
          }
        }
      });
    };

    // Fast path: wake Firebase directly from bundled VITE_FIREBASE_* config or cached public config
    // on frame 0 instead of waiting seconds for a cold /api/auth/config serverless call.
    const fastFbConfig = getBundledFirebaseConfig() || readCachedFirebaseConfig();
    if (fastFbConfig) {
      startFirebaseListener(fastFbConfig);
    }

    const safetyTimer = window.setTimeout(() => {
      if (!cancelled) {
        setRestoringSession(false);
      }
    }, 8000);

    bfsApi
      .getAuthConfig()
      .then(cfg => {
        if (cancelled) return;
        setAuthConfig(cfg);
        setAuthMode(cfg.mode);
        if (cfg.mode !== 'live') {
          saveCachedFirebaseConfig(null);
          if (!fastFbConfig) clearToPublic();
          return;
        }
        saveCachedFirebaseConfig(cfg.firebaseConfig);
        startFirebaseListener(cfg.firebaseConfig);
      })
      .catch(() => {
        if (!cancelled && !fastFbConfig) {
          setRestoringSession(false);
        }
      });

    return () => {
      cancelled = true;
      window.clearTimeout(safetyTimer);
      unsubscribe();
    };
  }, [loadWorkspaceData]);

  async function handleAuthenticated(token: string, nextUser: SessionUser, mode: 'live' | 'preview' = 'preview') {
    setAuthToken(token);
    setAuthMode(mode);
    if (mode === 'live') {
      setSessionHint(true);
      saveCachedUserShell(nextUser);
    }
    setRestoringSession(false);
    setUser(nextUser);
    setShowLogin(false);
    setRoute('workspace');
    setView('overview');
    syncDashboardUrl('overview');
    setLeadsPresetStatus('all');
    setLeadsPresetQuery('');
    setSelectedLead(null);
    await loadWorkspaceData(nextUser);
    showToast(`Signed in as ${nextUser.displayName} (${nextUser.role}).`);
  }

  async function handleLogout() {
    setSessionHint(false);
    saveCachedUserShell(null);
    try {
      window.localStorage.removeItem(LAST_VIEW_KEY);
      window.history.replaceState({}, '', '/');
    } catch {
      // ignore storage errors
    }
    setRestoringSession(false);
    if (authMode === 'live') {
      await signOutFirebase().catch(() => {});
    } else {
      await bfsApi.logout().catch(() => {});
    }
    setAuthToken(null);
    setUser(null);
    setLeads([]);
    setSelectedLead(null);
    setRoute('public');
  }

  function handleLeadUpdated(updated: Lead) {
    setLeads(prev => prev.map(l => (l.id === updated.id ? updated : l)));
    setSelectedLead(prev => (prev?.id === updated.id ? updated : prev));
    if (user) bfsApi.getSummary().then(setSummary).catch(() => {});
  }

  function handleLeadCreated(created: Lead) {
    setLeads(prev => [created, ...prev]);
    setShowNewLead(false);
    showToast(`Lead ${created.id} submitted.`);
    if (user) bfsApi.getSummary().then(setSummary).catch(() => {});
  }

  if (route === 'checkout' && checkoutToken) {
    return <PublicCheckoutPage token={checkoutToken} />;
  }

  if (restoringSession && !user) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <div className="w-8 h-8 mx-auto rounded-full border-2 border-[#CBD5E1] border-t-[#1D4ED8] animate-spin" aria-hidden="true" />
          <p className="text-[14px] font-semibold text-[#0F172A]">Restoring your BFS workspace…</p>
          <p className="text-[12.5px] text-[#64748B]">Verifying your secure session.</p>
        </div>
      </div>
    );
  }

  if (route === 'public') {
    return (
      <>
        <PublicSite
          fees={fees}
          onOpenLogin={() => setShowLogin(true)}
          onOpenApply={type => {
            setApplyDefaultType(type || 'csc');
            setRoute('apply');
          }}
        />
        {showLogin && <LoginModal authConfig={authConfig} onClose={() => setShowLogin(false)} onAuthenticated={handleAuthenticated} />}
      </>
    );
  }

  if (route === 'apply') {
    return (
      <>
        <PartnerApplicationPage
          defaultType={applyDefaultType}
          fees={fees}
          authConfig={authConfig}
          authMode={authMode}
          onBack={() => setRoute('public')}
          onOpenLogin={() => setShowLogin(true)}
        />
        {showLogin && <LoginModal authConfig={authConfig} onClose={() => setShowLogin(false)} onAuthenticated={handleAuthenticated} />}
      </>
    );
  }

  if (!user) return null;

  const isStaffOrAdmin = user.role === 'admin' || user.role === 'staff';
  const navItems: Array<{ id: WorkspaceView; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'leads', label: 'Leads Desk', icon: FileSearch },
    ...(isStaffOrAdmin
      ? [
          { id: 'applications' as const, label: 'Applications', icon: UserCheck },
          { id: 'agents' as const, label: 'Agents', icon: Users },
          { id: 'payments' as const, label: 'Payments & UPI', icon: CreditCard },
          { id: 'staff' as const, label: 'Staff & Roles', icon: ShieldCheck },
          { id: 'questions' as const, label: 'Call Questions', icon: ListChecks },
          { id: 'audit' as const, label: 'Audit & Readiness', icon: ShieldCheck },
        ]
      : []),
  ];

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#0F172A] text-white">
      <div className="px-5 h-16 flex items-center justify-between border-b border-white/10">
        <span className="text-[15px] font-bold tracking-[-0.02em] whitespace-nowrap">Bharat Financial</span>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 text-white/70 hover:text-white cursor-pointer"
        >
          <X size={18} />
        </button>
      </div>

      <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Workspace navigation">
        {navItems.map(item => {
          const Icon = item.icon;
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setView(item.id);
                setMobileNavOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-[13.5px] font-medium transition-colors cursor-pointer ${
                active ? 'bg-[#1D4ED8] text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Icon size={17} aria-hidden="true" />
              <span className="whitespace-nowrap">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-white/10 space-y-3">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold truncate">{user.displayName}</p>
          <p className="text-[11.5px] text-slate-400 truncate">
            {user.staffRoleName || (user.role === 'admin' ? 'System Owner' : user.agentId || user.role)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {authMode === 'preview' ? (
            <button
              type="button"
              onClick={() => setShowLogin(true)}
              className="flex-1 py-1.5 px-2 text-[12px] font-medium bg-white/10 hover:bg-white/15 rounded-md cursor-pointer"
            >
              Switch role
            </button>
          ) : (
            <button
              type="button"
              onClick={handleLogout}
              className="flex-1 py-1.5 px-2 text-[12px] font-medium bg-white/10 hover:bg-white/15 rounded-md cursor-pointer"
            >
              Sign out
            </button>
          )}
          <button
            type="button"
            onClick={handleLogout}
            aria-label="Sign out"
            className="p-1.5 text-slate-300 hover:text-white hover:bg-white/10 rounded-md cursor-pointer"
          >
            <LogOut size={15} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F6F8FA] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-[248px] shrink-0 sticky top-0 h-screen">{sidebarContent}</aside>

      {/* Mobile Drawer Sidebar */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/50 lg:hidden flex" onClick={() => setMobileNavOpen(false)}>
          <div className="w-[260px] h-full" onClick={e => e.stopPropagation()}>
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 bg-white/95 backdrop-blur-sm border-b border-[#E2E8F0] h-14 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-1.5 text-[#475569] hover:text-[#0F172A] rounded-md cursor-pointer"
            >
              <Menu size={20} />
            </button>
            <p className="text-[13px] font-medium text-[#64748B] truncate">
              Bharat Financial Services <span aria-hidden="true">/</span>{' '}
              <span className="text-[#0F172A] font-semibold">
                {navItems.find(n => n.id === view)?.label || 'Overview'}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setShowNewLead(true)}
              className="px-3.5 py-1.5 text-[12.5px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg whitespace-nowrap cursor-pointer"
            >
              Submit Lead
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1360px] w-full mx-auto">
          {view === 'overview' && (
            <OverviewPanel
              user={user}
              summary={summary}
              recentLeads={leads}
              notifications={notifications}
              onOpenLeads={preset => {
                setLeadsPresetStatus(preset || 'all');
                setLeadsPresetQuery('');
                setView('leads');
              }}
              onSelectLead={setSelectedLead}
              onMarkNotificationsRead={async () => {
                await bfsApi.markNotificationsRead();
                setNotifications(n => n.map(item => ({ ...item, read: true })));
              }}
            />
          )}

          {view === 'leads' && (
            <LeadsDesk
              key={`${leadsPresetStatus}|${leadsPresetQuery}`}
              user={user}
              leads={leads}
              initialStatusFilter={leadsPresetStatus}
              initialQuery={leadsPresetQuery}
              onSelectLead={setSelectedLead}
              onOpenNewLead={() => setShowNewLead(true)}
              onToast={showToast}
            />
          )}

          {view === 'applications' && isStaffOrAdmin && (
            <ApplicationsPanel
              applications={applications}
              user={user}
              onUpdated={updated => {
                setApplications(prev => prev.map(a => (a.applicationId === updated.applicationId ? updated : a)));
                bfsApi.getAgents().then(r => setAgents(r.agents)).catch(() => {});
                bfsApi.getSummary().then(setSummary).catch(() => {});
              }}
              onToast={showToast}
            />
          )}

          {view === 'agents' && isStaffOrAdmin && (
            <AgentsPanel
              agents={agents}
              isAdmin={user.role === 'admin'}
              onUpdated={updated => setAgents(prev => prev.map(a => (a.uid === updated.uid ? updated : a)))}
              onSearchAgentLeads={agentId => {
                setLeadsPresetStatus('all');
                setLeadsPresetQuery(`agent:${agentId}`);
                setView('leads');
              }}
              onToast={showToast}
            />
          )}

          {view === 'payments' && isStaffOrAdmin && (
            <PaymentsPanel
              payments={payments}
              links={upiLinks}
              unmatchedCredits={unmatchedCredits}
              gateway={gatewayStatus}
              fees={fees}
              isAdmin={user.role === 'admin'}
              onRefresh={async () => {
                const payRes = await bfsApi.getPayments();
                setPayments(payRes.payments);
                setUpiLinks(payRes.links || []);
                setUnmatchedCredits(payRes.unmatchedCredits || []);
                setGatewayStatus(payRes.gateway);
                const [leadsRes, sumRes] = await Promise.allSettled([
                  bfsApi.getLeads(),
                  bfsApi.getSummary(),
                ]);
                if (leadsRes.status === 'fulfilled') setLeads(leadsRes.value.leads);
                if (sumRes.status === 'fulfilled') setSummary(sumRes.value);
              }}
              onFeesSaved={next => setFees(next)}
              onToast={showToast}
            />
          )}

          {view === 'staff' && isStaffOrAdmin && (
            <StaffPanel
              roles={staffRoles}
              members={staffMembers}
              currentUserUid={user.uid}
              permissionCatalog={permissionCatalog}
              isAdmin={user.role === 'admin'}
              canManageRoles={user.role === 'admin' || canManageRoles}
              onMemberAdded={m => setStaffMembers(prev => [m, ...prev])}
              onMemberToggled={m =>
                setStaffMembers(prev =>
                  prev.map(item => (item.uid === m.uid ? { ...item, ...m } : item)),
                )
              }
              onMemberRemoved={uid => setStaffMembers(prev => prev.filter(item => item.uid !== uid))}
              onRoleSaved={saved =>
                setStaffRoles(prev => {
                  const exists = prev.some(r => r.id === saved.id);
                  const next = exists ? prev.map(r => (r.id === saved.id ? saved : r)) : [...prev, saved];
                  return next.sort((a, b) => a.name.localeCompare(b.name));
                })
              }
              onToast={showToast}
            />
          )}

          {view === 'questions' && isStaffOrAdmin && (
            <QuestionsPanel
              questions={questions}
              isAdmin={user.role === 'admin'}
              onAdded={q => setQuestions(prev => [...prev, q])}
              onToggled={q => setQuestions(prev => prev.map(item => (item.id === q.id ? q : item)))}
              onToast={showToast}
            />
          )}

          {view === 'audit' && isStaffOrAdmin && (
            <AuditReadinessPanel items={auditItems} envStatus={envStatus} />
          )}
        </main>
      </div>

      {selectedLead && (
        <LeadDetailDrawer
          lead={selectedLead}
          user={user}
          staffMembers={staffMembers}
          questions={questions}
          onClose={() => setSelectedLead(null)}
          onLeadUpdated={handleLeadUpdated}
          onToast={showToast}
        />
      )}

      {showNewLead && (
        <NewLeadModal user={user} onClose={() => setShowNewLead(false)} onCreated={handleLeadCreated} />
      )}

      {showLogin && <LoginModal authConfig={authConfig} onClose={() => setShowLogin(false)} onAuthenticated={handleAuthenticated} />}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-[60] flex items-center gap-2.5 pl-4 pr-2.5 py-2.5 text-[13px] font-medium text-white bg-[#0F172A] rounded-xl shadow-lg"
        >
          <Check size={16} className="text-[#4ADE80] shrink-0" aria-hidden="true" />
          <span>{toast}</span>
          <button
            type="button"
            onClick={() => setToast('')}
            aria-label="Dismiss notification"
            className="p-1 text-slate-400 hover:text-white rounded cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
