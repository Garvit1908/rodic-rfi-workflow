import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Scissors,
  Send,
  X,
  XCircle
} from 'lucide-react';
import { api } from '../api/client.js';
import {
  formatPhysicalChainage,
  formatPhysicalRange,
  isStationInOverlapZone,
  metresToKm,
  resolveRangeWithRealignment
} from '../utils/chainage.js';
import { AtRiskBadge, StatusBadge } from './Badges.jsx';

function formatTimestamp(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}

export default function RfiDetailModal({
  rfiId,
  user,
  packages,
  onClose,
  onMutated,
  onSelectRfi
}) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflictMessage, setConflictMessage] = useState('');
  const [successNote, setSuccessNote] = useState('');

  // Action form state
  const [scheduledFor, setScheduledFor] = useState('');
  const [inspectionNotes, setInspectionNotes] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [resubmitDesc, setResubmitDesc] = useState('');
  const [decisionMode, setDecisionMode] = useState('approve'); // 'approve' | 'reject' | 'partial'
  const [partialFrom, setPartialFrom] = useState('');
  const [partialTo, setPartialTo] = useState('');
  const [partialFromSection, setPartialFromSection] = useState('');
  const [partialToSection, setPartialToSection] = useState('');

  // Variant B revoke state
  const [showRevokeForm, setShowRevokeForm] = useState(false);
  const [revokeReason, setRevokeReason] = useState('');

  const loadDetail = useCallback(async () => {
    if (!rfiId) return;
    setLoading(true);
    setError('');
    setConflictMessage('');
    try {
      const data = await api.getRfiDetail(rfiId);
      setDetail(data);
      setPartialFrom(
        data.rfi.from_chainage.replace(/\s*\((Pre|Post)\)$/i, '')
      );
      setPartialTo(
        data.rfi.to_chainage.replace(/\s*\((Pre|Post)\)$/i, '')
      );
      setPartialFromSection(String(data.rfi.from_section ?? 0));
      setPartialToSection(String(data.rfi.to_section ?? 0));
      setResubmitDesc(data.rfi.description || '');
      setShowRevokeForm(false);
      setRevokeReason('');
    } catch (err) {
      setError(err.message || 'Failed to load RFI details');
    } finally {
      setLoading(false);
    }
  }, [rfiId]);

  useEffect(() => {
    setSuccessNote('');
    loadDetail();
  }, [loadDetail]);

  const rfi = detail?.rfi || null;
  const pkg = useMemo(
    () => packages.find((p) => Number(p.id) === Number(rfi?.package_id)) || null,
    [packages, rfi]
  );
  const realignment = pkg?.realignment || null;

  const activeApprovedStretches = useMemo(
    () => (detail?.approved_stretches || []).filter((s) => !s.is_revoked),
    [detail]
  );

  // Live partial split preview for Inspected -> Partly approved
  const partialPreview = useMemo(() => {
    if (!rfi || decisionMode !== 'partial' || !partialFrom.trim() || !partialTo.trim()) {
      return null;
    }
    try {
      const resolved = resolveRangeWithRealignment(
        {
          from_m: partialFrom,
          to_m: partialTo,
          from_section:
            realignment && isStationInOverlapZone(partialFrom, realignment) && partialFromSection !== ''
              ? Number(partialFromSection)
              : null,
          to_section:
            realignment && isStationInOverlapZone(partialTo, realignment) && partialToSection !== ''
              ? Number(partialToSection)
              : null
        },
        realignment
      );
      if (
        resolved.phys_from_m < rfi.phys_from_m ||
        resolved.phys_to_m > rfi.phys_to_m
      ) {
        return {
          ok: false,
          error: `Sub-range must lie inside ${rfi.from_chainage} to ${rfi.to_chainage}`
        };
      }
      if (resolved.phys_from_m === rfi.phys_from_m && resolved.phys_to_m === rfi.phys_to_m) {
        return {
          ok: false,
          error: 'Partial approval must leave at least one rejected remainder stretch'
        };
      }

      const rejectedParts = [];
      if (resolved.phys_from_m > rfi.phys_from_m) {
        rejectedParts.push({
          label: formatPhysicalRange(rfi.phys_from_m, resolved.phys_from_m, realignment),
          km: metresToKm(resolved.phys_from_m - rfi.phys_from_m)
        });
      }
      if (resolved.phys_to_m < rfi.phys_to_m) {
        rejectedParts.push({
          label: formatPhysicalRange(resolved.phys_to_m, rfi.phys_to_m, realignment),
          km: metresToKm(rfi.phys_to_m - resolved.phys_to_m)
        });
      }

      return {
        ok: true,
        resolved,
        approvedLabel: formatPhysicalRange(
          resolved.phys_from_m,
          resolved.phys_to_m,
          realignment
        ),
        approvedKm: metresToKm(resolved.phys_to_m - resolved.phys_from_m),
        rejectedParts
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, [
    rfi,
    decisionMode,
    partialFrom,
    partialTo,
    partialFromSection,
    partialToSection,
    realignment
  ]);

  if (!rfiId) return null;

  async function handleAction(fn) {
    setError('');
    setConflictMessage('');
    setSuccessNote('');
    setBusy(true);
    try {
      await fn();
      await loadDetail();
      onMutated?.();
    } catch (err) {
      if (err.status === 409) {
        setConflictMessage(
          err.message || 'This RFI was already updated by another engineer. Please refresh.'
        );
      } else {
        setError(err.message || 'Action failed');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleTransition(targetStatus, extra = {}) {
    await handleAction(async () => {
      const payload = {
        target_status: targetStatus,
        ...extra
      };
      if (user.role === 'engineer') {
        payload.expectedVersion = rfi.version;
      }
      const res = await api.transitionRfi(rfi.id, payload);
      if (targetStatus === 'Partly approved' && res.rejected_revisions?.length) {
        setSuccessNote(
          `Partly approved. Split rejected remainder into ${res.rejected_revisions
            .map((c) => c.display_number)
            .join(', ')}.`
        );
      } else {
        setSuccessNote(`Transitioned to ${targetStatus}.`);
      }
    });
  }

  async function handleResubmit() {
    await handleAction(async () => {
      const res = await api.resubmitRfi(rfi.id, {
        description: resubmitDesc.trim() || rfi.description
      });
      setSuccessNote(`Resubmitted as ${res.rfi.display_number} (Submitted).`);
      if (onSelectRfi) {
        onSelectRfi(res.rfi.id);
      }
    });
  }

  async function handleRevoke() {
    await handleAction(async () => {
      const res = await api.revokeRfi(rfi.id, {
        expectedVersion: rfi.version,
        reason: revokeReason.trim()
      });
      const flaggedCount = res.flagged_at_risk_rfis?.length || 0;
      setSuccessNote(
        `Approval revoked. ${flaggedCount} overlapping upper-layer RFI(s) flagged AT RISK.`
      );
      setShowRevokeForm(false);
    });
  }

  const isContractor = user.role === 'contractor';
  const isEngineer = user.role === 'engineer';
  const canRevoke =
    isEngineer &&
    rfi &&
    (rfi.status === 'Approved' || rfi.status === 'Partly approved') &&
    activeApprovedStretches.length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-3xl rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between gap-4 shrink-0">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-lg font-bold font-mono tracking-tight">
                {rfi ? rfi.display_number : `RFI #${rfiId}`}
              </h2>
              {rfi && <StatusBadge status={rfi.status} />}
              {rfi?.at_risk && <AtRiskBadge reason={rfi.at_risk_reason} />}
              {rfi && (
                <span className="text-xs font-mono bg-slate-800 text-slate-300 px-2 py-0.5 rounded border border-slate-700">
                  v{rfi.version}
                </span>
              )}
            </div>
            {rfi && (
              <p className="text-xs text-slate-300 mt-1">
                {rfi.package_code} · Layer {rfi.layer_sequence_order}: {rfi.layer_name} ·{' '}
                <span className="font-mono">
                  {rfi.from_chainage} to {rfi.to_chainage}
                </span>{' '}
                ({rfi.length_m} m / {rfi.length_km.toFixed(3)} km)
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadDetail}
              title="Refresh RFI"
              className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {loading && !rfi ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin" />
              Loading RFI details...
            </div>
          ) : null}

          {conflictMessage && (
            <div className="rounded-xl border-2 border-amber-500 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-sm font-semibold text-amber-950">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <div>Concurrency Conflict (HTTP 409)</div>
                  <p className="text-xs font-normal text-amber-900 mt-0.5">{conflictMessage}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={loadDetail}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700 shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh RFI
              </button>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {successNote && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{successNote}</span>
            </div>
          )}

          {rfi && (
            <>
              {rfi.at_risk && (
                <div className="rounded-xl border-2 border-red-300 bg-amber-50 px-4 py-3 text-sm text-red-950 flex items-start gap-2.5">
                  <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Flagged AT RISK (Variant B)</div>
                    <p className="text-xs mt-0.5">{rfi.at_risk_reason}</p>
                  </div>
                </div>
              )}

              {/* Metadata grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
                <div className="space-y-1.5">
                  <div>
                    <span className="text-slate-500">Description:</span>{' '}
                    <span className="text-slate-900 font-medium">
                      {rfi.description || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">Created by:</span>{' '}
                    <span className="text-slate-800">{rfi.created_by_name}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Assigned engineer:</span>{' '}
                    <span className="text-slate-800">
                      {rfi.assigned_engineer_name || 'Unassigned'}
                    </span>
                  </div>
                  {rfi.waiting_hours !== null && (
                    <div className="flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-amber-600" />
                      <span
                        className={
                          rfi.is_overdue
                            ? 'font-semibold text-rose-700'
                            : 'text-slate-700'
                        }
                      >
                        Waiting {rfi.waiting_hours}h {rfi.is_overdue ? '(Overdue >48h)' : ''}
                      </span>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div>
                    <span className="text-slate-500">Submitted:</span>{' '}
                    <span className="text-slate-800">{formatTimestamp(rfi.submitted_at)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Scheduled:</span>{' '}
                    <span className="text-slate-800">{formatTimestamp(rfi.scheduled_at)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Inspected:</span>{' '}
                    <span className="text-slate-800">{formatTimestamp(rfi.inspected_at)}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Decided:</span>{' '}
                    <span className="text-slate-800">{formatTimestamp(rfi.decided_at)}</span>
                  </div>
                </div>

                {rfi.inspection_notes && (
                  <div className="sm:col-span-2 pt-2 border-t border-slate-200">
                    <span className="text-slate-500">Inspection notes:</span>{' '}
                    <span className="text-slate-900">{rfi.inspection_notes}</span>
                  </div>
                )}
                {rfi.rejection_reason && (
                  <div className="sm:col-span-2 pt-2 border-t border-slate-200 text-rose-800">
                    <span className="font-semibold">Rejection reason:</span>{' '}
                    <span>{rfi.rejection_reason}</span>
                  </div>
                )}
              </div>

              {/* Role-gated Workflow Actions */}
              {isContractor && rfi.status === 'Draft' && (
                <div className="rounded-xl border border-slate-200 p-4 flex items-center justify-between gap-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Draft Ready</h3>
                    <p className="text-xs text-slate-500">
                      Submitting re-validates lower-layer coverage, curing time, overlaps, and
                      minimum length.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleTransition('Submitted')}
                    className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" />
                    Submit RFI
                  </button>
                </div>
              )}

              {isContractor && rfi.status === 'Rejected' && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <RotateCcw className="w-4 h-4 text-amber-700" />
                    <h3 className="text-sm font-semibold text-slate-900">
                      Resubmit Rejected Work as New Revision
                    </h3>
                  </div>
                  <textarea
                    rows={2}
                    value={resubmitDesc}
                    onChange={(e) => setResubmitDesc(e.target.value)}
                    placeholder="Rectification notes..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleResubmit}
                      className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                      Resubmit as New Revision
                    </button>
                  </div>
                </div>
              )}

              {isEngineer && rfi.status === 'Submitted' && (
                <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <CalendarClock className="w-4 h-4 text-sky-700" />
                    <h3 className="text-sm font-semibold text-slate-900">Schedule Inspection</h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="datetime-local"
                      value={scheduledFor}
                      onChange={(e) => setScheduledFor(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        handleTransition(
                          'Scheduled',
                          scheduledFor
                            ? { scheduled_for: new Date(scheduledFor).toISOString() }
                            : {}
                        )
                      }
                      className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                    >
                      {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                      Schedule Inspection
                    </button>
                  </div>
                </div>
              )}

              {isEngineer && rfi.status === 'Scheduled' && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <ClipboardCheck className="w-4 h-4 text-indigo-700" />
                    <h3 className="text-sm font-semibold text-slate-900">Record Site Inspection</h3>
                  </div>
                  <textarea
                    rows={2}
                    value={inspectionNotes}
                    onChange={(e) => setInspectionNotes(e.target.value)}
                    placeholder="Field density, level, moisture, and visual checks..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        handleTransition('Inspected', {
                          inspection_notes: inspectionNotes.trim() || undefined
                        })
                      }
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
                    >
                      {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                      Mark Inspected
                    </button>
                  </div>
                </div>
              )}

              {isEngineer && rfi.status === 'Inspected' && (
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
                  <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
                    <button
                      type="button"
                      onClick={() => setDecisionMode('approve')}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border ${
                        decisionMode === 'approve'
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Approve Full
                    </button>
                    <button
                      type="button"
                      onClick={() => setDecisionMode('partial')}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border ${
                        decisionMode === 'partial'
                          ? 'bg-teal-600 text-white border-teal-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <Scissors className="w-3.5 h-3.5" />
                      Partly Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => setDecisionMode('reject')}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border ${
                        decisionMode === 'reject'
                          ? 'bg-rose-600 text-white border-rose-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Reject
                    </button>
                  </div>

                  {decisionMode === 'approve' && (
                    <div className="space-y-3">
                      <textarea
                        rows={2}
                        value={inspectionNotes}
                        onChange={(e) => setInspectionNotes(e.target.value)}
                        placeholder="Optional final approval notes..."
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            handleTransition('Approved', {
                              inspection_notes: inspectionNotes.trim() || undefined
                            })
                          }
                          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                          Approve ({rfi.from_chainage} to {rfi.to_chainage})
                        </button>
                      </div>
                    </div>
                  )}

                  {decisionMode === 'reject' && (
                    <div className="space-y-3">
                      <textarea
                        rows={2}
                        required
                        value={rejectionReason}
                        onChange={(e) => setRejectionReason(e.target.value)}
                        placeholder="Required rejection reason (e.g. Field dry density below 98% MDD)..."
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={busy || !rejectionReason.trim()}
                          onClick={() =>
                            handleTransition('Rejected', {
                              rejection_reason: rejectionReason.trim()
                            })
                          }
                          className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                          Reject RFI
                        </button>
                      </div>
                    </div>
                  )}

                  {decisionMode === 'partial' && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            Approved From (km+m)
                          </label>
                          <input
                            type="text"
                            value={partialFrom}
                            onChange={(e) => setPartialFrom(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono"
                          />
                          {realignment && isStationInOverlapZone(partialFrom, realignment) && (
                            <select
                              value={partialFromSection}
                              onChange={(e) => setPartialFromSection(e.target.value)}
                              className="mt-1.5 w-full rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-xs"
                            >
                              <option value="0">Pre-realignment (0)</option>
                              <option value="1">Post-realignment (1)</option>
                            </select>
                          )}
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            Approved To (km+m)
                          </label>
                          <input
                            type="text"
                            value={partialTo}
                            onChange={(e) => setPartialTo(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono"
                          />
                          {realignment && isStationInOverlapZone(partialTo, realignment) && (
                            <select
                              value={partialToSection}
                              onChange={(e) => setPartialToSection(e.target.value)}
                              className="mt-1.5 w-full rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-xs"
                            >
                              <option value="0">Pre-realignment (0)</option>
                              <option value="1">Post-realignment (1)</option>
                            </select>
                          )}
                        </div>
                      </div>

                      {partialPreview?.ok ? (
                        <div className="rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs space-y-1">
                          <div className="font-semibold text-teal-900">
                            Split Preview:
                          </div>
                          <div className="text-emerald-800">
                            Approved:{' '}
                            <span className="font-mono font-semibold">
                              {partialPreview.approvedLabel}
                            </span>{' '}
                            ({partialPreview.approvedKm.toFixed(3)} km)
                          </div>
                          {partialPreview.rejectedParts.map((part, idx) => (
                            <div key={idx} className="text-rose-800">
                              Rejected → new revision{' '}
                              <span className="font-mono font-semibold">
                                {rfi.base_rfi_number}/R{idx + 1}
                              </span>
                              : <span className="font-mono">{part.label}</span> (
                              {part.km.toFixed(3)} km)
                            </div>
                          ))}
                        </div>
                      ) : partialPreview?.error ? (
                        <div className="text-xs font-medium text-rose-700">
                          {partialPreview.error}
                        </div>
                      ) : null}

                      <input
                        type="text"
                        value={rejectionReason}
                        onChange={(e) => setRejectionReason(e.target.value)}
                        placeholder="Optional reason for rejected remainder..."
                        className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                      />

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={busy || !partialPreview?.ok}
                          onClick={() =>
                            handleTransition('Partly approved', {
                              approvedRanges: [
                                {
                                  phys_from_m: partialPreview.resolved.phys_from_m,
                                  phys_to_m: partialPreview.resolved.phys_to_m
                                }
                              ],
                              rejection_reason: rejectionReason.trim() || undefined
                            })
                          }
                          className="inline-flex items-center gap-2 rounded-lg bg-teal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
                        >
                          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                          Confirm Partial Approval
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Variant B: Revoke Approval */}
              {canRevoke && (
                <div className="rounded-xl border border-red-200 bg-red-50/40 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-red-950">
                        Revoke Approved Stretch (Variant B)
                      </h3>
                      <p className="text-xs text-red-800">
                        Removes active approval from progress and flags overlapping upper-layer
                        RFIs as AT RISK.
                      </p>
                    </div>
                    {!showRevokeForm && (
                      <button
                        type="button"
                        onClick={() => setShowRevokeForm(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-red-400 bg-white px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100 shrink-0"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        Revoke Approval
                      </button>
                    )}
                  </div>

                  {showRevokeForm && (
                    <div className="space-y-2.5 pt-2 border-t border-red-200">
                      <input
                        type="text"
                        value={revokeReason}
                        onChange={(e) => setRevokeReason(e.target.value)}
                        placeholder="Required revocation reason (e.g. Lab density test failed)..."
                        className="w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-sm"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowRevokeForm(false)}
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={busy || !revokeReason.trim()}
                          onClick={handleRevoke}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                        >
                          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          Confirm Revocation
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Approved stretches */}
              {detail.approved_stretches?.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                    Approved Stretches
                  </h3>
                  <div className="space-y-2">
                    {detail.approved_stretches.map((s) => (
                      <div
                        key={s.id}
                        className={`rounded-lg border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                          s.is_revoked
                            ? 'border-red-200 bg-red-50 text-red-900'
                            : 'border-emerald-200 bg-emerald-50 text-emerald-950'
                        }`}
                      >
                        <div>
                          <span className="font-mono font-semibold">
                            {s.from_chainage} to {s.to_chainage}
                          </span>{' '}
                          ({s.length_km.toFixed(3)} km)
                          {s.is_revoked && (
                            <span className="ml-2 font-semibold text-red-800">
                              [REVOKED: {s.revocation_reason}]
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] opacity-80">
                          {s.is_revoked
                            ? `Revoked ${formatTimestamp(s.revoked_at)}`
                            : `Approved ${formatTimestamp(s.approved_at)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Parent / Revision siblings */}
              {(detail.parent_rfi || detail.revisions?.length > 0) && (
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                    Related Revisions
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {detail.parent_rfi && (
                      <button
                        type="button"
                        onClick={() => onSelectRfi?.(detail.parent_rfi.id)}
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs hover:bg-slate-100"
                      >
                        <span className="text-slate-500">Parent:</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {detail.parent_rfi.display_number}
                        </span>
                        <StatusBadge status={detail.parent_rfi.status} />
                      </button>
                    )}
                    {detail.revisions
                      ?.filter((rev) => rev.id !== detail.parent_rfi?.id)
                      .map((rev) => (
                        <button
                          key={rev.id}
                          type="button"
                          onClick={() => onSelectRfi?.(rev.id)}
                          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs hover:bg-slate-100"
                        >
                          <span className="font-mono font-semibold text-slate-900">
                            {rev.display_number}
                          </span>
                          <span className="font-mono text-slate-500">
                            ({rev.from_chainage}–{rev.to_chainage})
                          </span>
                          <StatusBadge status={rev.status} />
                        </button>
                      ))}
                  </div>
                </div>
              )}

              {/* Immutable Audit Trail */}
              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  <History className="w-3.5 h-3.5" />
                  Immutable Audit Trail ({detail.audit_logs?.length || 0})
                </div>
                <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
                  {detail.audit_logs?.map((entry) => (
                    <div key={entry.id} className="p-3 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-slate-900 bg-slate-100 px-2 py-0.5 rounded">
                            {entry.action}
                          </span>
                          <span className="text-slate-700 font-medium">
                            {entry.actor_name || 'System'}
                          </span>
                          {entry.actor_role && (
                            <span className="text-slate-400">({entry.actor_role})</span>
                          )}
                        </div>
                        <span className="text-slate-400">{formatTimestamp(entry.created_at)}</span>
                      </div>
                      {(entry.old_value || entry.new_value) && (
                        <div className="text-[11px] font-mono text-slate-600 bg-slate-50 rounded px-2.5 py-1.5 overflow-x-auto">
                          {entry.old_value && (
                            <div>
                              <span className="text-rose-700">- old:</span>{' '}
                              {JSON.stringify(entry.old_value)}
                            </div>
                          )}
                          {entry.new_value && (
                            <div>
                              <span className="text-emerald-700">+ new:</span>{' '}
                              {JSON.stringify(entry.new_value)}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
