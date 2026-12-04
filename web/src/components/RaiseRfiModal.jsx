import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Loader2, PlusCircle, X } from 'lucide-react';
import { api } from '../api/client.js';
import {
  formatPhysicalRange,
  isStationInOverlapZone,
  metresToKm,
  resolveRangeWithRealignment
} from '../utils/chainage.js';

export default function RaiseRfiModal({
  isOpen,
  onClose,
  packages,
  layers,
  defaultPackageId,
  onCreated
}) {
  const [packageId, setPackageId] = useState(defaultPackageId || packages[0]?.id || '');
  const [layerId, setLayerId] = useState(layers[0]?.id || '');
  const [fromInput, setFromInput] = useState('10+000');
  const [toInput, setToInput] = useState('10+500');
  const [fromSection, setFromSection] = useState('');
  const [toSection, setToSection] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setPackageId(defaultPackageId || packages[0]?.id || '');
      if (!layerId && layers.length > 0) {
        const wmm = layers.find((l) => l.code === 'WMM');
        setLayerId(wmm ? wmm.id : layers[0].id);
      }
      setError('');
    }
  }, [isOpen, defaultPackageId, packages, layers, layerId]);

  const selectedPkg = useMemo(
    () => packages.find((p) => Number(p.id) === Number(packageId)) || null,
    [packages, packageId]
  );
  const realignment = selectedPkg?.realignment || null;

  const showFromSection = isStationInOverlapZone(fromInput, realignment);
  const showToSection = isStationInOverlapZone(toInput, realignment);

  const liveRangePreview = useMemo(() => {
    if (!fromInput.trim() || !toInput.trim()) return null;
    try {
      const resolved = resolveRangeWithRealignment(
        {
          from_m: fromInput,
          to_m: toInput,
          from_section: showFromSection && fromSection !== '' ? Number(fromSection) : null,
          to_section: showToSection && toSection !== '' ? Number(toSection) : null
        },
        realignment
      );
      const lengthM = resolved.phys_to_m - resolved.phys_from_m;
      return {
        ok: true,
        lengthM,
        lengthKm: metresToKm(lengthM),
        label: formatPhysicalRange(resolved.phys_from_m, resolved.phys_to_m, realignment)
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, [fromInput, toInput, fromSection, toSection, showFromSection, showToSection, realignment]);

  if (!isOpen) return null;

  async function handleSubmit(targetStatus) {
    setError('');
    setSubmitting(true);
    try {
      const payload = {
        package_id: Number(packageId),
        layer_id: Number(layerId),
        from_m: fromInput.trim(),
        to_m: toInput.trim(),
        description: description.trim(),
        status: targetStatus
      };
      if (showFromSection && fromSection !== '') {
        payload.from_section = Number(fromSection);
      }
      if (showToSection && toSection !== '') {
        payload.to_section = Number(toSection);
      }

      const data = await api.createRfi(payload);
      onCreated(data.rfi);
      setDescription('');
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to raise RFI');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-xl rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-2">
            <PlusCircle className="w-5 h-5 text-slate-800" />
            <h2 className="text-base font-semibold text-slate-900">Raise New RFI</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 max-h-[82vh] overflow-y-auto">
          {error && (
            <div className="rounded-xl border-2 border-rose-400 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900 flex items-start gap-2.5">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1">
                Package
              </label>
              <select
                value={packageId}
                onChange={(e) => {
                  setPackageId(e.target.value);
                  setFromSection('');
                  setToSection('');
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-slate-900 focus:outline-none"
              >
                {packages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} ({p.start_chainage} to {p.end_chainage})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1">
                Layer
              </label>
              <select
                value={layerId}
                onChange={(e) => setLayerId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-slate-900 focus:outline-none"
              >
                {layers.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.sequence_order}. {l.name}
                    {l.curing_hours > 0 ? ` (${l.curing_hours}h cure)` : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {realignment && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-900">
              Realignment active on {selectedPkg.code}:{' '}
              <span className="font-mono font-semibold">
                {realignment.back_chainage} → {realignment.ahead_chainage}
              </span>{' '}
              (+{realignment.offset_m} m). Stations between {realignment.ahead_chainage} and{' '}
              {realignment.back_chainage} require Pre / Post selection.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1">
                From Chainage (km+m)
              </label>
              <input
                type="text"
                value={fromInput}
                onChange={(e) => setFromInput(e.target.value)}
                placeholder="e.g. 10+000"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-slate-900 focus:outline-none"
              />
              {showFromSection && (
                <select
                  value={fromSection}
                  onChange={(e) => setFromSection(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-indigo-300 bg-indigo-50/70 px-2.5 py-1.5 text-xs font-medium text-indigo-950"
                >
                  <option value="">Auto-detect section (defaults Pre)</option>
                  <option value="0">Pre-realignment (0)</option>
                  <option value="1">Post-realignment (1)</option>
                </select>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1">
                To Chainage (km+m)
              </label>
              <input
                type="text"
                value={toInput}
                onChange={(e) => setToInput(e.target.value)}
                placeholder="e.g. 10+500"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-slate-900 focus:outline-none"
              />
              {showToSection && (
                <select
                  value={toSection}
                  onChange={(e) => setToSection(e.target.value)}
                  className="mt-2 w-full rounded-lg border border-indigo-300 bg-indigo-50/70 px-2.5 py-1.5 text-xs font-medium text-indigo-950"
                >
                  <option value="">Auto-detect section (infers across jump)</option>
                  <option value="0">Pre-realignment (0)</option>
                  <option value="1">Post-realignment (1)</option>
                </select>
              )}
            </div>
          </div>

          {/* Live length + Variant D guidance */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs flex flex-col gap-1">
            {liveRangePreview?.ok ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-700">
                  Resolved: <span className="font-mono">{liveRangePreview.label}</span>
                </span>
                <span
                  className={`font-mono font-semibold ${
                    liveRangePreview.lengthM < 100 ? 'text-amber-700' : 'text-emerald-700'
                  }`}
                >
                  {liveRangePreview.lengthM} m ({liveRangePreview.lengthKm.toFixed(3)} km)
                </span>
              </div>
            ) : liveRangePreview?.error ? (
              <span className="text-rose-700 font-medium">{liveRangePreview.error}</span>
            ) : null}
            <p className="text-slate-500">
              Min 100 m unless filling a bounded gap (&lt;100 m) between approved stretches.
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1">
              Work Description
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Compaction, moisture content, thickness, and test readiness notes..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>

        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => handleSubmit('Draft')}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
          >
            Save as Draft
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => handleSubmit('Submitted')}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            Submit Now
          </button>
        </div>
      </div>
    </div>
  );
}
