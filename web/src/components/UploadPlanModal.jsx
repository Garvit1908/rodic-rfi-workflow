import { useState } from 'react';
import { AlertCircle, FileUp, Loader2, Upload, X } from 'lucide-react';
import { api } from '../api/client.js';

const SAMPLE_CSV = `layer_code,month_date,planned_km
EMB,2026-12-01,3.5
SUB,2026-12-01,3.5
GSB,2026-12-01,3.5
WMM,2026-12-01,3.5`;

export default function UploadPlanModal({
  isOpen,
  onClose,
  packageId,
  packageCode,
  layers,
  onUploaded
}) {
  const [mode, setMode] = useState('form'); // 'form' | 'csv'
  const [layerCode, setLayerCode] = useState(layers[0]?.code || 'EMB');
  const [monthDate, setMonthDate] = useState(new Date().toISOString().slice(0, 7));
  const [plannedKm, setPlannedKm] = useState('3.5');
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!isOpen) return null;

  async function handleFileSelect(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (mode === 'form') {
        await api.uploadPlans(packageId, {
          plans: [
            {
              layer_code: layerCode,
              month_date: monthDate,
              planned_km: Number(plannedKm)
            }
          ]
        });
      } else {
        await api.uploadPlans(packageId, { csv: csvText });
      }
      onUploaded?.();
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to upload monthly plan');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-2">
            <Upload className="w-5 h-5 text-slate-800" />
            <h2 className="text-base font-semibold text-slate-900">
              Upload Monthly Plan · {packageCode}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="flex gap-2 border-b border-slate-200 pb-3">
            <button
              type="button"
              onClick={() => setMode('form')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                mode === 'form'
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Quick Entry
            </button>
            <button
              type="button"
              onClick={() => setMode('csv')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                mode === 'csv'
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Paste / Upload CSV
            </button>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-900 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {mode === 'form' ? (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1">
                  Layer
                </label>
                <select
                  value={layerCode}
                  onChange={(e) => setLayerCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {layers.map((l) => (
                    <option key={l.id} value={l.code}>
                      {l.sequence_order}. {l.name} ({l.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1">
                    Month (YYYY-MM)
                  </label>
                  <input
                    type="month"
                    required
                    value={monthDate}
                    onChange={(e) => setMonthDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600 mb-1">
                    Planned km (month target)
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    required
                    value={plannedKm}
                    onChange={(e) => setPlannedKm(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  CSV (`layer_code,month_date,planned_km`)
                </label>
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer">
                  <FileUp className="w-3.5 h-3.5" />
                  Load .csv file
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleFileSelect}
                    className="hidden"
                  />
                </label>
              </div>
              <textarea
                rows={7}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
              />
            </div>
          )}

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save Monthly Plan
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
