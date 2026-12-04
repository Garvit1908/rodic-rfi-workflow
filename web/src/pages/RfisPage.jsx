import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  FileSpreadsheet,
  Filter,
  Loader2,
  Plus,
  RefreshCw
} from 'lucide-react';
import { api } from '../api/client.js';
import { AtRiskBadge, StatusBadge } from '../components/Badges.jsx';
import RaiseRfiModal from '../components/RaiseRfiModal.jsx';

const STATUS_OPTIONS = [
  'Draft',
  'Submitted',
  'Scheduled',
  'Inspected',
  'Approved',
  'Partly approved',
  'Rejected',
  'Revoked'
];

export default function RfisPage({
  user,
  packages,
  layers,
  packageId,
  refreshKey,
  onMutated,
  onOpenRfi
}) {
  const [filterPackageId, setFilterPackageId] = useState(
    packageId ? String(packageId) : ''
  );
  const [filterLayerId, setFilterLayerId] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [atRiskOnly, setAtRiskOnly] = useState(false);

  const [rfis, setRfis] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [raiseModalOpen, setRaiseModalOpen] = useState(false);

  useEffect(() => {
    if (packageId) {
      setFilterPackageId(String(packageId));
    }
  }, [packageId]);

  const loadRfis = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getRfis({
        package_id: filterPackageId || undefined,
        layer_id: filterLayerId || undefined,
        status: filterStatus || undefined
      });
      setRfis(data.rfis || []);
    } catch (err) {
      setError(err.message || 'Failed to load RFIs');
    } finally {
      setLoading(false);
    }
  }, [filterPackageId, filterLayerId, filterStatus, refreshKey]);

  useEffect(() => {
    loadRfis();
  }, [loadRfis]);

  const displayedRfis = useMemo(() => {
    if (!atRiskOnly) return rfis;
    return rfis.filter((r) => Boolean(r.at_risk));
  }, [rfis, atRiskOnly]);

  const atRiskCount = useMemo(
    () => rfis.filter((r) => Boolean(r.at_risk)).length,
    [rfis]
  );

  return (
    <div className="space-y-5">
      {/* Header & Filter Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="w-5 h-5 text-slate-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                RFI Register &amp; Inspection Workflow
              </h2>
              <p className="text-xs text-slate-500">
                Draft → Submitted → Scheduled → Inspected → Approved / Partly approved / Rejected
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadRfis}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            {user.role === 'contractor' && (
              <button
                type="button"
                onClick={() => setRaiseModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Plus className="w-4 h-4" />
                Raise RFI
              </button>
            )}
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3 pt-3 border-t border-slate-100">
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
            <Filter className="w-3.5 h-3.5" />
            Filters:
          </div>

          <select
            value={filterPackageId}
            onChange={(e) => setFilterPackageId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="">All Packages</option>
            {packages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code}
              </option>
            ))}
          </select>

          <select
            value={filterLayerId}
            onChange={(e) => setFilterLayerId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="">All Layers</option>
            {layers.map((l) => (
              <option key={l.id} value={l.id}>
                {l.sequence_order}. {l.name}
              </option>
            ))}
          </select>

          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="">All Statuses</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          <label className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={atRiskOnly}
              onChange={(e) => setAtRiskOnly(e.target.checked)}
              className="rounded border-slate-300 text-red-600 focus:ring-red-500"
            />
            <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
            At Risk Only ({atRiskCount})
          </label>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        {loading && rfis.length === 0 ? (
          <div className="py-12 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin" />
            Loading RFIs...
          </div>
        ) : displayedRfis.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            No RFIs match the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-slate-600 uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 text-left font-semibold">RFI Number</th>
                  <th className="px-4 py-3 text-left font-semibold">Layer</th>
                  <th className="px-4 py-3 text-left font-semibold">Chainage</th>
                  <th className="px-4 py-3 text-right font-semibold">Length</th>
                  <th className="px-4 py-3 text-left font-semibold">Status</th>
                  <th className="px-4 py-3 text-left font-semibold">Risk</th>
                  <th className="px-4 py-3 text-left font-semibold">Waiting</th>
                  <th className="px-4 py-3 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {displayedRfis.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => onOpenRfi(r.id)}
                    className={`hover:bg-slate-50 cursor-pointer transition-colors ${
                      r.at_risk ? 'bg-amber-50/30' : ''
                    }`}
                  >
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-mono font-bold text-slate-900">
                        {r.display_number}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {r.package_code} · v{r.version}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-800 font-medium">
                      L{r.layer_sequence_order} · {r.layer_name}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap font-mono text-slate-800">
                      {r.from_chainage} to {r.to_chainage}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right font-mono text-slate-700">
                      {r.length_m} m
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="px-4 py-3 max-w-xs">
                      {r.at_risk ? (
                        <div className="space-y-0.5">
                          <AtRiskBadge reason={r.at_risk_reason} />
                          {r.at_risk_reason && (
                            <p className="text-[11px] text-red-800 line-clamp-2">
                              {r.at_risk_reason}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {r.waiting_hours !== null ? (
                        <span
                          className={`inline-flex items-center gap-1 font-mono ${
                            r.is_overdue
                              ? 'text-rose-700 font-bold'
                              : 'text-slate-600'
                          }`}
                        >
                          <Clock className="w-3.5 h-3.5" />
                          {r.waiting_hours}h {r.is_overdue ? '(>48h)' : ''}
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td
                      className="px-4 py-3 whitespace-nowrap text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => onOpenRfi(r.id)}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <RaiseRfiModal
        isOpen={raiseModalOpen}
        onClose={() => setRaiseModalOpen(false)}
        packages={packages}
        layers={layers}
        defaultPackageId={Number(filterPackageId || packageId || packages[0]?.id)}
        onCreated={(createdRfi) => {
          onMutated?.();
          loadRfis();
          onOpenRfi?.(createdRfi.id);
        }}
      />
    </div>
  );
}
