import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Clock,
  Hourglass,
  Loader2,
  Upload
} from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { api } from '../api/client.js';
import { StatusBadge } from '../components/Badges.jsx';
import UploadPlanModal from '../components/UploadPlanModal.jsx';

export default function DashboardPage({
  user,
  packageId,
  layers,
  refreshKey,
  onMutated,
  onOpenRfi
}) {
  const [pvaData, setPvaData] = useState(null);
  const [stuckData, setStuckData] = useState(null);
  const [selectedLayerCode, setSelectedLayerCode] = useState('WMM');
  const [stuckTab, setStuckTab] = useState('unstarted'); // 'unstarted' | 'waiting'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);

  const loadDashboard = useCallback(async () => {
    if (!packageId) return;
    setLoading(true);
    setError('');
    try {
      const [pva, stuck] = await Promise.all([
        api.getPlannedVsActual(packageId),
        api.getStuckStretches(packageId)
      ]);
      setPvaData(pva);
      setStuckData(stuck);
    } catch (err) {
      setError(err.message || 'Failed to load dashboard analytics');
    } finally {
      setLoading(false);
    }
  }, [packageId, refreshKey]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const activeLayer = useMemo(() => {
    if (!pvaData?.layers?.length) return null;
    return (
      pvaData.layers.find((l) => l.layer_code === selectedLayerCode) ||
      pvaData.layers[0]
    );
  }, [pvaData, selectedLayerCode]);

  const canUploadPlan =
    user.role === 'project_manager' || user.role === 'admin';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <BarChart3 className="w-5 h-5 text-slate-700" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Planned vs Actual Progress &amp; Stuck Stretches
            </h2>
            <p className="text-xs text-slate-500">
              Cumulative monthly plan targets compared against strictly approved RFI progress.
            </p>
          </div>
        </div>

        {canUploadPlan && pvaData?.package && (
          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload Monthly Plan
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {loading && !pvaData ? (
        <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin" />
          Loading planned vs actual analytics...
        </div>
      ) : null}

      {pvaData && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Chart card */}
          <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Cumulative Planned vs Actual · {activeLayer?.layer_name}
                </h3>
                {activeLayer && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    Actual: <span className="font-mono font-semibold">{activeLayer.actual_km.toFixed(3)} km</span>{' '}
                    vs Planned to date:{' '}
                    <span className="font-mono font-semibold">
                      {activeLayer.planned_km_to_date.toFixed(3)} km
                    </span>{' '}
                    ·{' '}
                    <span
                      className={
                        activeLayer.days_behind > 0
                          ? 'text-rose-700 font-semibold'
                          : 'text-emerald-700 font-semibold'
                      }
                    >
                      {activeLayer.days_behind > 0
                        ? `${activeLayer.days_behind} days behind`
                        : 'On schedule'}
                    </span>
                  </p>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {pvaData.layers.map((l) => (
                  <button
                    key={l.layer_code}
                    type="button"
                    onClick={() => setSelectedLayerCode(l.layer_code)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold border transition-colors ${
                      activeLayer?.layer_code === l.layer_code
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {l.layer_code}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={activeLayer?.series || []}
                  margin={{ top: 10, right: 16, left: 0, bottom: 5 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis
                    dataKey="month_label"
                    tick={{ fontSize: 11, fill: '#475569' }}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#475569' }}
                    unit=" km"
                  />
                  <Tooltip
                    formatter={(val, name) => [
                      val === null ? 'Future' : `${Number(val).toFixed(3)} km`,
                      name
                    ]}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line
                    type="monotone"
                    dataKey="cumulative_planned_km"
                    name="Cumulative Planned (km)"
                    stroke="#4f46e5"
                    strokeWidth={2}
                    strokeDasharray="5 4"
                    dot={{ r: 3 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="cumulative_actual_km"
                    name="Cumulative Actual Approved (km)"
                    stroke="#10b981"
                    strokeWidth={3}
                    connectNulls={false}
                    dot={{ r: 4 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Summary Table */}
          <div className="lg:col-span-5 bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Layer Schedule Summary (As of {pvaData.as_of})
              </h3>
            </div>
            <div className="overflow-x-auto flex-1">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th className="px-3.5 py-2.5 text-left font-semibold">Layer</th>
                    <th className="px-3.5 py-2.5 text-right font-semibold">Plan (to date)</th>
                    <th className="px-3.5 py-2.5 text-right font-semibold">Actual</th>
                    <th className="px-3.5 py-2.5 text-right font-semibold">Variance</th>
                    <th className="px-3.5 py-2.5 text-right font-semibold">Behind</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pvaData.layers.map((l) => {
                    const variance = Number(
                      (l.actual_km - l.planned_km_to_date).toFixed(3)
                    );
                    const isSelected = activeLayer?.layer_code === l.layer_code;
                    return (
                      <tr
                        key={l.layer_id}
                        onClick={() => setSelectedLayerCode(l.layer_code)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-indigo-50/60' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="px-3.5 py-3 font-medium text-slate-900">
                          {l.sequence_order}. {l.layer_name}
                        </td>
                        <td className="px-3.5 py-3 text-right font-mono text-slate-700">
                          {l.planned_km_to_date.toFixed(3)}
                        </td>
                        <td className="px-3.5 py-3 text-right font-mono font-semibold text-slate-900">
                          {l.actual_km.toFixed(3)}
                        </td>
                        <td
                          className={`px-3.5 py-3 text-right font-mono font-semibold ${
                            variance >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {variance >= 0 ? `+${variance.toFixed(3)}` : variance.toFixed(3)}
                        </td>
                        <td className="px-3.5 py-3 text-right">
                          {l.days_behind > 0 ? (
                            <span className="inline-flex rounded-full bg-rose-50 border border-rose-200 px-2 py-0.5 font-mono font-semibold text-rose-800">
                              {l.days_behind}d
                            </span>
                          ) : (
                            <span className="inline-flex rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 font-semibold text-emerald-800">
                              0d
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Stuck Stretches Two-Tab Panel */}
      {stuckData && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Stuck Stretches &amp; Overdue Inspections
              </h3>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setStuckTab('unstarted')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border ${
                  stuckTab === 'unstarted'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                <Hourglass className="w-3.5 h-3.5" />
                Approved &gt;30 Days, Next Layer Not Started (
                {stuckData.unstarted_next_layer.length})
              </button>
              <button
                type="button"
                onClick={() => setStuckTab('waiting')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border ${
                  stuckTab === 'waiting'
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                RFIs Waiting &gt;48 Hours ({stuckData.waiting_inspection.length})
              </button>
            </div>
          </div>

          {stuckTab === 'unstarted' ? (
            stuckData.unstarted_next_layer.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No stretches stuck &gt;30 days without next-layer work.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-slate-600 uppercase tracking-wider">
                    <tr>
                      <th className="px-4 py-3 text-left font-semibold">Approved Layer</th>
                      <th className="px-4 py-3 text-left font-semibold">Missing Next Layer</th>
                      <th className="px-4 py-3 text-left font-semibold">Chainage Range</th>
                      <th className="px-4 py-3 text-right font-semibold">Length</th>
                      <th className="px-4 py-3 text-right font-semibold">Days Since Approval</th>
                      <th className="px-4 py-3 text-right font-semibold">Source RFI</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {stuckData.unstarted_next_layer.map((item, idx) => (
                      <tr key={`${item.rfi_id}-${item.phys_from_m}-${idx}`} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-medium text-slate-900">
                          {item.layer_name}
                        </td>
                        <td className="px-4 py-3 font-semibold text-amber-800">
                          {item.next_layer_name}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-800">
                          {item.from_chainage} to {item.to_chainage}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-slate-700">
                          {item.length_km.toFixed(3)} km
                        </td>
                        <td className="px-4 py-3 text-right">
                          <span className="inline-flex rounded-full bg-amber-100 border border-amber-300 px-2.5 py-0.5 font-mono font-bold text-amber-900">
                            {item.days_since_approval} days
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => onOpenRfi(item.rfi_id)}
                            className="font-mono font-semibold text-indigo-700 hover:underline"
                          >
                            {item.rfi_display_number}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : stuckData.waiting_inspection.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No RFIs waiting longer than 48 hours for inspection.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 text-slate-600 uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3 text-left font-semibold">RFI Number</th>
                    <th className="px-4 py-3 text-left font-semibold">Layer</th>
                    <th className="px-4 py-3 text-left font-semibold">Chainage</th>
                    <th className="px-4 py-3 text-left font-semibold">Status</th>
                    <th className="px-4 py-3 text-left font-semibold">Assigned Engineer</th>
                    <th className="px-4 py-3 text-right font-semibold">Waiting Hours</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stuckData.waiting_inspection.map((item) => (
                    <tr
                      key={item.id}
                      onClick={() => onOpenRfi(item.id)}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="px-4 py-3 font-mono font-bold text-indigo-700 hover:underline">
                        {item.display_number}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {item.layer_name}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-800">
                        {item.from_chainage} to {item.to_chainage}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={item.status} />
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {item.assigned_engineer_name || 'Unassigned'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span className="inline-flex rounded-full bg-rose-100 border border-rose-300 px-2.5 py-0.5 font-mono font-bold text-rose-900">
                          {item.waiting_hours}h
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {pvaData?.package && (
        <UploadPlanModal
          isOpen={uploadOpen}
          onClose={() => setUploadOpen(false)}
          packageId={pvaData.package.id}
          packageCode={pvaData.package.code}
          layers={layers}
          onUploaded={() => {
            loadDashboard();
            onMutated?.();
          }}
        />
      )}
    </div>
  );
}
