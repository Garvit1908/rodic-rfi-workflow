import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Plus,
  Save,
  Settings,
  UserPlus
} from 'lucide-react';
import { api } from '../api/client.js';
import { RoleBadge } from '../components/Badges.jsx';

export default function AdminPage({ onReferenceUpdated }) {
  const [packages, setPackages] = useState([]);
  const [layers, setLayers] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // Layer curing edits keyed by layerId
  const [curingEdits, setCuringEdits] = useState({});
  const [savingLayerId, setSavingLayerId] = useState(null);

  // Package create/edit state
  const [pkgCode, setPkgCode] = useState('');
  const [pkgName, setPkgName] = useState('');
  const [pkgStart, setPkgStart] = useState('0+000');
  const [pkgEnd, setPkgEnd] = useState('20+000');
  const [editingPkgId, setEditingPkgId] = useState(null);
  const [savingPkg, setSavingPkg] = useState(false);

  // Create user state
  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [userPassword, setUserPassword] = useState('');
  const [userRole, setUserRole] = useState('engineer');
  const [savingUser, setSavingUser] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [pkgRes, layerRes, userRes] = await Promise.all([
        api.getPackages(),
        api.getLayers(),
        api.getUsers()
      ]);
      setPackages(pkgRes.packages || []);
      setLayers(layerRes.layers || []);
      setUsers(userRes.users || []);

      const curingMap = {};
      for (const l of layerRes.layers || []) {
        curingMap[l.id] = String(l.curing_hours);
      }
      setCuringEdits(curingMap);
    } catch (err) {
      setError(err.message || 'Failed to load admin configuration');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function showToast(msg) {
    setToast(msg);
    setTimeout(() => setToast(''), 3500);
  }

  async function handleSaveLayerCuring(layer) {
    setError('');
    setSavingLayerId(layer.id);
    try {
      const hours = Number(curingEdits[layer.id]);
      await api.updateLayer(layer.id, { curing_hours: hours });
      showToast(`Updated ${layer.name} curing time to ${hours}h.`);
      await loadAll();
      onReferenceUpdated?.();
    } catch (err) {
      setError(err.message || 'Failed to update layer');
    } finally {
      setSavingLayerId(null);
    }
  }

  function startEditPackage(p) {
    setEditingPkgId(p.id);
    setPkgCode(p.code);
    setPkgName(p.name);
    setPkgStart(p.start_chainage);
    setPkgEnd(p.end_chainage);
  }

  function resetPackageForm() {
    setEditingPkgId(null);
    setPkgCode('');
    setPkgName('');
    setPkgStart('0+000');
    setPkgEnd('20+000');
  }

  async function handleSavePackage(e) {
    e.preventDefault();
    setError('');
    setSavingPkg(true);
    try {
      const payload = {
        code: pkgCode.trim(),
        name: pkgName.trim(),
        start_m: pkgStart.trim(),
        end_m: pkgEnd.trim()
      };
      if (editingPkgId) {
        await api.updatePackage(editingPkgId, payload);
        showToast(`Updated package ${payload.code.toUpperCase()}.`);
      } else {
        await api.createPackage(payload);
        showToast(`Created package ${payload.code.toUpperCase()}.`);
      }
      resetPackageForm();
      await loadAll();
      onReferenceUpdated?.();
    } catch (err) {
      setError(err.message || 'Failed to save package');
    } finally {
      setSavingPkg(false);
    }
  }

  async function handleCreateUser(e) {
    e.preventDefault();
    setError('');
    setSavingUser(true);
    try {
      await api.createUser({
        name: userName.trim(),
        email: userEmail.trim(),
        password: userPassword,
        role: userRole
      });
      showToast(`Created user ${userEmail.trim()}.`);
      setUserName('');
      setUserEmail('');
      setUserPassword('');
      await loadAll();
    } catch (err) {
      setError(err.message || 'Failed to create user');
    } finally {
      setSavingUser(false);
    }
  }

  if (loading && packages.length === 0) {
    return (
      <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-5 h-5 animate-spin" />
        Loading admin panel...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm flex items-center gap-2.5">
        <Settings className="w-5 h-5 text-slate-700" />
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            System Administration
          </h2>
          <p className="text-xs text-slate-500">
            Configure packages, Variant A layer curing times, and project users (audit-logged).
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {toast && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Layer Order & Curing Times (Variant A) */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
            <Clock className="w-4 h-4 text-slate-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              Layer Order &amp; Curing Times (Variant A)
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase">
                <tr>
                  <th className="px-4 py-2.5 text-left font-semibold">Order</th>
                  <th className="px-4 py-2.5 text-left font-semibold">Layer</th>
                  <th className="px-4 py-2.5 text-left font-semibold">Curing Hours</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Save</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {layers.map((layer) => (
                  <tr key={layer.id}>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-700">
                      #{layer.sequence_order}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {layer.name}{' '}
                      <span className="font-mono text-slate-400">({layer.code})</span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="inline-flex items-center gap-1.5">
                        <input
                          type="number"
                          min="0"
                          max="8760"
                          value={curingEdits[layer.id] ?? String(layer.curing_hours)}
                          onChange={(e) =>
                            setCuringEdits((prev) => ({
                              ...prev,
                              [layer.id]: e.target.value
                            }))
                          }
                          className="w-20 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-mono"
                        />
                        <span className="text-slate-500">hrs</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={savingLayerId === layer.id}
                        onClick={() => handleSaveLayerCuring(layer)}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        <Save className="w-3 h-3" />
                        Save
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Packages */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-slate-700" />
            <h3 className="text-sm font-semibold text-slate-900">Packages</h3>
          </div>

          <div className="divide-y divide-slate-100">
            {packages.map((p) => (
              <div
                key={p.id}
                className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
              >
                <div>
                  <div className="font-semibold text-slate-900">
                    <span className="font-mono">{p.code}</span> · {p.name}
                  </div>
                  <div className="text-slate-500 font-mono mt-0.5">
                    {p.start_chainage} to {p.end_chainage} ({p.length_km.toFixed(3)} km
                    {p.realignment
                      ? ` · Realignment ${p.realignment.back_chainage} → ${p.realignment.ahead_chainage}`
                      : ''}
                    )
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => startEditPackage(p)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
                >
                  Edit
                </button>
              </div>
            ))}
          </div>

          <form
            onSubmit={handleSavePackage}
            className="p-5 bg-slate-50 border-t border-slate-200 space-y-3 mt-auto"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                {editingPkgId ? `Edit Package #${editingPkgId}` : 'Add New Package'}
              </span>
              {editingPkgId && (
                <button
                  type="button"
                  onClick={resetPackageForm}
                  className="text-xs text-slate-500 hover:text-slate-800"
                >
                  Cancel edit
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                required
                placeholder="Code (e.g. PKG-3)"
                value={pkgCode}
                onChange={(e) => setPkgCode(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono"
              />
              <input
                type="text"
                required
                placeholder="Package Name"
                value={pkgName}
                onChange={(e) => setPkgName(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
              />
              <input
                type="text"
                required
                placeholder="Start (0+000)"
                value={pkgStart}
                onChange={(e) => setPkgStart(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono"
              />
              <input
                type="text"
                required
                placeholder="End (20+000)"
                value={pkgEnd}
                onChange={(e) => setPkgEnd(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={savingPkg}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              {editingPkgId ? 'Update Package' : 'Create Package'}
            </button>
          </form>
        </div>
      </div>

      {/* Users Management */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-3">
        <div className="lg:col-span-2 overflow-x-auto">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">
              Project Users ({users.length})
            </h3>
          </div>
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-slate-600 uppercase">
              <tr>
                <th className="px-4 py-2.5 text-left font-semibold">Name</th>
                <th className="px-4 py-2.5 text-left font-semibold">Email</th>
                <th className="px-4 py-2.5 text-left font-semibold">Role</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="px-4 py-2.5 font-medium text-slate-900">{u.name}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-600">{u.email}</td>
                  <td className="px-4 py-2.5">
                    <RoleBadge role={u.role} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form
          onSubmit={handleCreateUser}
          className="p-5 bg-slate-50 border-t lg:border-t-0 lg:border-l border-slate-200 space-y-3"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <UserPlus className="w-4 h-4" />
            Create User
          </div>
          <input
            type="text"
            required
            placeholder="Full name"
            value={userName}
            onChange={(e) => setUserName(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
          />
          <input
            type="email"
            required
            placeholder="Email address"
            value={userEmail}
            onChange={(e) => setUserEmail(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
          />
          <input
            type="password"
            required
            minLength={6}
            placeholder="Password (min 6 chars)"
            value={userPassword}
            onChange={(e) => setUserPassword(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
          />
          <select
            value={userRole}
            onChange={(e) => setUserRole(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
          >
            <option value="contractor">contractor</option>
            <option value="engineer">engineer</option>
            <option value="project_manager">project_manager</option>
            <option value="admin">admin</option>
          </select>
          <button
            type="submit"
            disabled={savingUser}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {savingUser && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Create User
          </button>
        </form>
      </div>
    </div>
  );
}
