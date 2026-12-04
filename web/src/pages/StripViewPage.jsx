import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Download,
  ExternalLink,
  Layers,
  Loader2,
  RotateCcw,
  X
} from 'lucide-react';
import { api } from '../api/client.js';
import { formatPhysicalChainage } from '../utils/chainage.js';
import { AtRiskBadge, StatusBadge } from '../components/Badges.jsx';

const STATUS_COLORS = {
  approved: { fill: '#10b981', stroke: '#059669', label: 'Approved' },
  under_inspection: { fill: '#f59e0b', stroke: '#d97706', label: 'Under Inspection' },
  rejected: { fill: '#ef4444', stroke: '#dc2626', label: 'Rejected / Revoked' },
  not_started: { fill: '#e2e8f0', stroke: '#cbd5e1', label: 'Not Started' }
};

export default function StripViewPage({
  packageId,
  refreshKey,
  onOpenRfi
}) {
  const [progressData, setProgressData] = useState(null);
  const [stripData, setStripData] = useState(null);
  const [asOfDate, setAsOfDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedDrawer, setSelectedDrawer] = useState(null); // { layer, segment }
  const svgRef = useRef(null);

  const loadData = useCallback(async () => {
    if (!packageId) return;
    setLoading(true);
    setError('');
    try {
      const [prog, strip] = await Promise.all([
        api.getProgress(packageId, asOfDate || undefined),
        api.getStripView(packageId)
      ]);
      setProgressData(prog);
      setStripData(strip);
    } catch (err) {
      setError(err.message || 'Failed to load strip view and progress');
    } finally {
      setLoading(false);
    }
  }, [packageId, asOfDate, refreshKey]);

  useEffect(() => {
    setSelectedDrawer(null);
    loadData();
  }, [loadData]);

  // Stack bottom-to-top visually: BC (top row) down to Embankment (bottom row)
  const orderedStripLayers = useMemo(() => {
    if (!stripData?.layers) return [];
    return [...stripData.layers].sort((a, b) => b.sequence_order - a.sequence_order);
  }, [stripData]);

  const orderedProgressLayers = useMemo(() => {
    if (!progressData?.layers) return [];
    return [...progressData.layers].sort((a, b) => a.sequence_order - b.sequence_order);
  }, [progressData]);

  function handleExportPng() {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const serializer = new XMLSerializer();
    let svgString = serializer.serializeToString(svgEl);
    if (!svgString.includes('xmlns="http://www.w3.org/2000/svg"')) {
      svgString = svgString.replace(
        '<svg',
        '<svg xmlns="http://www.w3.org/2000/svg"'
      );
    }

    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();

    img.onload = () => {
      const width = 2240;
      const height = 740;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);

      const pngUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.download = `strip-view-${stripData?.package?.code || 'package'}.png`;
      link.href = pngUrl;
      link.click();
    };
    img.src = url;
  }

  // SVG Layout geometry
  const svgWidth = 1120;
  const svgHeight = 370;
  const labelWidth = 132;
  const rightPad = 24;
  const topPad = 40;
  const rowHeight = 42;
  const rowGap = 6;
  const trackWidth = svgWidth - labelWidth - rightPad;

  const pkg = stripData?.package || progressData?.package || null;
  const physStart = pkg?.phys_start_m ?? 0;
  const physSpan = Math.max(1, pkg?.total_physical_m ?? 20000);
  const realignment = pkg?.realignment || null;

  const toX = (physM) => labelWidth + ((physM - physStart) / physSpan) * trackWidth;

  const axisTicks = useMemo(() => {
    if (!pkg) return [];
    const ticks = [];
    const step = 2000;
    for (let m = physStart; m <= physStart + physSpan; m += step) {
      ticks.push({
        physM: m,
        label: formatPhysicalChainage(m, realignment, m === physStart ? 'start' : 'end')
      });
    }
    return ticks;
  }, [pkg, physStart, physSpan, realignment]);

  return (
    <div className="space-y-6">
      {/* Header controls: As-Of date filter + Export PNG */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
        <div className="flex items-center gap-2.5">
          <Layers className="w-5 h-5 text-slate-700" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Layer-Wise Progress &amp; Chainage Strip View
            </h2>
            <p className="text-xs text-slate-500">
              Progress is calculated strictly from active approved RFIs (overlaps counted once).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5">
            <Calendar className="w-4 h-4 text-slate-500" />
            <span className="text-xs font-medium text-slate-600">Progress as of:</span>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className="bg-transparent text-xs font-mono text-slate-900 focus:outline-none"
            />
            {asOfDate && (
              <button
                type="button"
                onClick={() => setAsOfDate('')}
                title="Reset to current progress"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium bg-slate-200 text-slate-700 hover:bg-slate-300"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleExportPng}
            disabled={!stripData}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export Strip View as PNG
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Top KPI Row */}
      {orderedProgressLayers.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          {orderedProgressLayers.map((layer) => (
            <div
              key={layer.layer_id}
              className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-sm"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-xs font-semibold text-slate-500">
                  L{layer.sequence_order} · {layer.layer_code}
                </span>
                <span className="text-xs font-mono font-semibold text-emerald-700">
                  {layer.percent_complete.toFixed(1)}%
                </span>
              </div>
              <div className="mt-1 text-sm font-medium text-slate-800 truncate">
                {layer.layer_name}
              </div>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="text-lg font-bold font-mono text-slate-900 tabular-nums">
                  {layer.km_done.toFixed(3)}
                </span>
                <span className="text-xs text-slate-500 font-mono">
                  / {layer.total_km.toFixed(3)} km
                </span>
              </div>
              <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all"
                  style={{ width: `${Math.min(100, layer.percent_complete)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Interactive SVG Strip View */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm font-semibold text-slate-800">
            Road Corridor Matrix (Bottom-to-Top Layer Stack · Click any stretch for RFIs)
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
            {Object.entries(STATUS_COLORS).map(([key, meta]) => (
              <span key={key} className="inline-flex items-center gap-1.5">
                <span
                  className="w-3 h-3 rounded-sm border"
                  style={{ backgroundColor: meta.fill, borderColor: meta.stroke }}
                />
                {meta.label}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-sm border border-red-500 bg-amber-200" />
              At Risk (Variant B)
            </span>
          </div>
        </div>

        {loading && !stripData ? (
          <div className="py-16 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin" />
            Loading corridor strip view...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full min-w-[820px] select-none"
              style={{ fontFamily: 'ui-sans-serif, system-ui, sans-serif' }}
            >
              <defs>
                <pattern
                  id="at-risk-hatch"
                  width="8"
                  height="8"
                  patternTransform="rotate(45 0 0)"
                  patternUnits="userSpaceOnUse"
                >
                  <line
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="8"
                    stroke="#dc2626"
                    strokeWidth="2.5"
                    strokeOpacity="0.65"
                  />
                </pattern>
              </defs>

              <rect x="0" y="0" width={svgWidth} height={svgHeight} fill="#ffffff" />

              {/* Vertical grid ticks */}
              {axisTicks.map((tick) => {
                const x = toX(tick.physM);
                return (
                  <g key={tick.physM}>
                    <line
                      x1={x}
                      y1={topPad - 6}
                      x2={x}
                      y2={topPad + orderedStripLayers.length * (rowHeight + rowGap)}
                      stroke="#f1f5f9"
                      strokeWidth="1"
                    />
                    <text
                      x={x}
                      y={topPad + orderedStripLayers.length * (rowHeight + rowGap) + 18}
                      textAnchor="middle"
                      fontSize="10"
                      fill="#64748b"
                      fontFamily="ui-monospace, monospace"
                    >
                      {tick.label}
                    </text>
                  </g>
                );
              })}

              {/* Layer rows */}
              {orderedStripLayers.map((layer, rowIdx) => {
                const y = topPad + rowIdx * (rowHeight + rowGap);
                return (
                  <g key={layer.layer_id}>
                    <text
                      x={labelWidth - 10}
                      y={y + rowHeight / 2 - 3}
                      textAnchor="end"
                      fontSize="12"
                      fontWeight="600"
                      fill="#1e293b"
                    >
                      {layer.layer_name}
                    </text>
                    <text
                      x={labelWidth - 10}
                      y={y + rowHeight / 2 + 11}
                      textAnchor="end"
                      fontSize="10"
                      fill="#64748b"
                      fontFamily="ui-monospace, monospace"
                    >
                      {layer.km_done.toFixed(3)} km
                    </text>

                    {layer.segments.map((seg, segIdx) => {
                      const x1 = toX(seg.phys_from_m);
                      const x2 = toX(seg.phys_to_m);
                      const w = Math.max(2, x2 - x1);
                      const colors = STATUS_COLORS[seg.status] || STATUS_COLORS.not_started;
                      const isSelected =
                        selectedDrawer?.layer?.layer_id === layer.layer_id &&
                        selectedDrawer?.segment?.phys_from_m === seg.phys_from_m &&
                        selectedDrawer?.segment?.phys_to_m === seg.phys_to_m;

                      return (
                        <g
                          key={`${layer.layer_id}-${seg.phys_from_m}-${segIdx}`}
                          onClick={() => setSelectedDrawer({ layer, segment: seg })}
                          style={{ cursor: 'pointer' }}
                        >
                          <rect
                            x={x1}
                            y={y}
                            width={w}
                            height={rowHeight}
                            fill={colors.fill}
                            stroke={isSelected ? '#0f172a' : '#ffffff'}
                            strokeWidth={isSelected ? 2 : 0.75}
                            rx={2}
                          >
                            <title>
                              {`${layer.layer_name}: ${seg.from_chainage} to ${seg.to_chainage} (${seg.length_m} m) · ${colors.label}${
                                seg.has_at_risk ? ' [AT RISK]' : ''
                              }`}
                            </title>
                          </rect>
                          {seg.has_at_risk && (
                            <>
                              <rect
                                x={x1}
                                y={y}
                                width={w}
                                height={rowHeight}
                                fill="url(#at-risk-hatch)"
                                pointerEvents="none"
                              />
                              <circle
                                cx={x1 + Math.min(w / 2, 10)}
                                cy={y + 8}
                                r="4"
                                fill="#dc2626"
                                stroke="#ffffff"
                                strokeWidth="1"
                                pointerEvents="none"
                              />
                            </>
                          )}
                        </g>
                      );
                    })}
                  </g>
                );
              })}

              {/* Variant C Realignment Jump Vertical Marker */}
              {realignment && (
                <g pointerEvents="none">
                  <line
                    x1={toX(realignment.jump_phys_m)}
                    y1={topPad - 12}
                    x2={toX(realignment.jump_phys_m)}
                    y2={topPad + orderedStripLayers.length * (rowHeight + rowGap) + 4}
                    stroke="#4338ca"
                    strokeWidth="2"
                    strokeDasharray="5 3"
                  />
                  <rect
                    x={toX(realignment.jump_phys_m) - 82}
                    y={6}
                    width={164}
                    height={20}
                    rx={6}
                    fill="#eef2ff"
                    stroke="#6366f1"
                    strokeWidth="1"
                  />
                  <text
                    x={toX(realignment.jump_phys_m)}
                    y={19}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill="#312e81"
                  >
                    {`Realignment Jump (${realignment.back_chainage} → ${realignment.ahead_chainage})`}
                  </text>
                </g>
              )}
            </svg>
          </div>
        )}
      </div>

      {/* Slide-over Side Drawer on stretch click */}
      {selectedDrawer && (
        <div className="fixed inset-y-0 right-0 z-40 w-full max-w-md bg-white border-l border-slate-200 shadow-2xl flex flex-col">
          <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
            <div>
              <div className="text-xs text-slate-400 uppercase tracking-wider font-semibold">
                {selectedDrawer.layer.layer_name} Stretch
              </div>
              <div className="text-base font-bold font-mono mt-0.5">
                {selectedDrawer.segment.from_chainage} to{' '}
                {selectedDrawer.segment.to_chainage}
              </div>
              <div className="text-xs text-slate-300 mt-0.5">
                {selectedDrawer.segment.length_m} m (
                {selectedDrawer.segment.length_km.toFixed(3)} km) ·{' '}
                {STATUS_COLORS[selectedDrawer.segment.status]?.label}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedDrawer(null)}
              className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-5 overflow-y-auto flex-1 space-y-3">
            {selectedDrawer.segment.rfis.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-center text-sm text-slate-500">
                No RFIs cover this stretch yet.
              </div>
            ) : (
              selectedDrawer.segment.rfis.map((rfi) => (
                <div
                  key={rfi.id}
                  className="rounded-xl border border-slate-200 p-4 space-y-2.5 hover:border-slate-300 transition-colors"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-bold text-sm text-slate-900">
                      {rfi.display_number}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <StatusBadge status={rfi.status} />
                      {rfi.at_risk && <AtRiskBadge reason={rfi.at_risk_reason} compact />}
                    </div>
                  </div>
                  <div className="text-xs font-mono text-slate-600">
                    {rfi.from_chainage} to {rfi.to_chainage}
                  </div>
                  {rfi.at_risk && rfi.at_risk_reason && (
                    <div className="rounded-lg bg-amber-50 border border-red-200 px-2.5 py-1.5 text-xs text-red-900 flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                      <span>{rfi.at_risk_reason}</span>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenRfi(rfi.id)}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open RFI Detail &amp; Actions
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
