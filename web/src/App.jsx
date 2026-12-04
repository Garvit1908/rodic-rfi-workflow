import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  ClipboardList,
  GitBranch,
  HardHat,
  Layers,
  Loader2,
  LogOut,
  Settings
} from 'lucide-react';
import {
  api,
  getStoredToken,
  onUnauthorized,
  setStoredToken
} from './api/client.js';
import { RoleBadge } from './components/Badges.jsx';
import RfiDetailModal from './components/RfiDetailModal.jsx';
import AdminPage from './pages/AdminPage.jsx';
import DashboardPage from './pages/DashboardPage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import RfisPage from './pages/RfisPage.jsx';
import StripViewPage from './pages/StripViewPage.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [activeTab, setActiveTab] = useState('strip'); // 'strip' | 'rfis' | 'dashboard' | 'admin'
  const [packages, setPackages] = useState([]);
  const [layers, setLayers] = useState([]);
  const [selectedPackageId, setSelectedPackageId] = useState(null);
  const [openRfiId, setOpenRfiId] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const handleSignOut = useCallback(() => {
    setStoredToken(null);
    setUser(null);
    setPackages([]);
    setLayers([]);
    setSelectedPackageId(null);
    setOpenRfiId(null);
    setActiveTab('strip');
  }, []);

  useEffect(() => {
    onUnauthorized(handleSignOut);
  }, [handleSignOut]);

  const loadReferenceData = useCallback(async () => {
    const [pkgRes, layerRes] = await Promise.all([
      api.getPackages(),
      api.getLayers()
    ]);
    const pkgList = pkgRes.packages || [];
    setPackages(pkgList);
    setLayers(layerRes.layers || []);
    setSelectedPackageId((prev) => {
      if (prev && pkgList.some((p) => p.id === prev)) return prev;
      return pkgList[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    let active = true;
    async function verifySession() {
      const token = getStoredToken();
      if (!token) {
        if (active) setAuthChecking(false);
        return;
      }
      try {
        const me = await api.getMe();
        if (!active) return;
        setUser(me);
        await loadReferenceData();
      } catch {
        setStoredToken(null);
        if (active) setUser(null);
      } finally {
        if (active) setAuthChecking(false);
      }
    }
    verifySession();
    return () => {
      active = false;
    };
  }, [loadReferenceData]);

  async function handleLoginSuccess(token, loggedInUser) {
    setStoredToken(token);
    setUser(loggedInUser);
    setActiveTab('strip');
    await loadReferenceData();
  }

  const selectedPackage = useMemo(
    () => packages.find((p) => Number(p.id) === Number(selectedPackageId)) || null,
    [packages, selectedPackageId]
  );

  if (authChecking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 text-slate-600 text-sm gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        Verifying session...
      </div>
    );
  }

  if (!user) {
    return <LoginPage onLoginSuccess={handleLoginSuccess} />;
  }

  const tabs = [
    { id: 'strip', label: 'Strip View & Progress', icon: Layers },
    { id: 'rfis', label: 'RFI Workflow', icon: ClipboardList },
    {
      id: 'dashboard',
      label: 'Planned vs Actual & Stuck Stretches',
      icon: BarChart3
    },
    ...(user.role === 'admin'
      ? [{ id: 'admin', label: 'Admin', icon: Settings }]
      : [])
  ];

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      {/* Top Navigation */}
      <header className="bg-slate-900 text-white border-b border-slate-800 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="min-h-16 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-amber-400 text-slate-950 flex items-center justify-center shrink-0">
                  <HardHat className="w-4 h-4" />
                </div>
                <span className="font-bold text-sm sm:text-base tracking-tight">
                  Highway RFI Monitor
                </span>
              </div>

              {packages.length > 0 && (
                <select
                  aria-label="Select Package"
                  value={selectedPackageId || ''}
                  onChange={(e) => setSelectedPackageId(Number(e.target.value))}
                  className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-1.5 text-xs font-semibold text-white focus:border-amber-400 focus:outline-none"
                >
                  {packages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.start_chainage}–{p.end_chainage}
                    </option>
                  ))}
                </select>
              )}

              {selectedPackage?.realignment && (
                <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-950/90 border border-indigo-500/50 px-3 py-1 text-xs text-indigo-200">
                  <GitBranch className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="font-mono">
                    Realignment: {selectedPackage.realignment.back_chainage} →{' '}
                    {selectedPackage.realignment.ahead_chainage} · Total{' '}
                    {selectedPackage.length_km.toFixed(3)} km
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-3">
              <div className="text-right hidden sm:block">
                <div className="text-xs font-semibold text-white">{user.name}</div>
                <div className="text-[11px] text-slate-400">{user.email}</div>
              </div>
              <RoleBadge role={user.role} />
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>

          {/* Workspace Tabs */}
          <nav className="flex items-center gap-1 overflow-x-auto -mb-px">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-colors ${
                    isActive
                      ? 'border-amber-400 text-amber-300'
                      : 'border-transparent text-slate-300 hover:text-white hover:border-slate-600'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        {activeTab === 'strip' && selectedPackageId && (
          <StripViewPage
            packageId={selectedPackageId}
            refreshKey={refreshKey}
            onOpenRfi={(id) => setOpenRfiId(id)}
          />
        )}

        {activeTab === 'rfis' && (
          <RfisPage
            user={user}
            packages={packages}
            layers={layers}
            packageId={selectedPackageId}
            refreshKey={refreshKey}
            onMutated={() => setRefreshKey((k) => k + 1)}
            onOpenRfi={(id) => setOpenRfiId(id)}
          />
        )}

        {activeTab === 'dashboard' && selectedPackageId && (
          <DashboardPage
            user={user}
            packageId={selectedPackageId}
            layers={layers}
            refreshKey={refreshKey}
            onMutated={() => setRefreshKey((k) => k + 1)}
            onOpenRfi={(id) => setOpenRfiId(id)}
          />
        )}

        {activeTab === 'admin' && user.role === 'admin' && (
          <AdminPage
            onReferenceUpdated={() => {
              loadReferenceData();
              setRefreshKey((k) => k + 1);
            }}
          />
        )}
      </main>

      {/* Shared RFI Detail & Action Modal */}
      {openRfiId && (
        <RfiDetailModal
          rfiId={openRfiId}
          user={user}
          packages={packages}
          onClose={() => setOpenRfiId(null)}
          onSelectRfi={(id) => setOpenRfiId(id)}
          onMutated={() => setRefreshKey((k) => k + 1)}
        />
      )}
    </div>
  );
}
