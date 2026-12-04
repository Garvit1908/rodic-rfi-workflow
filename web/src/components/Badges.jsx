import { AlertTriangle } from 'lucide-react';

const STATUS_STYLES = {
  Draft: 'bg-slate-100 text-slate-700 border-slate-300',
  Submitted: 'bg-amber-50 text-amber-800 border-amber-300',
  Scheduled: 'bg-sky-50 text-sky-800 border-sky-300',
  Inspected: 'bg-indigo-50 text-indigo-800 border-indigo-300',
  Approved: 'bg-emerald-50 text-emerald-800 border-emerald-300',
  'Partly approved': 'bg-teal-50 text-teal-800 border-teal-300',
  Rejected: 'bg-rose-50 text-rose-800 border-rose-300',
  Revoked: 'bg-red-100 text-red-900 border-red-400'
};

const ROLE_LABELS = {
  admin: { label: 'Admin', style: 'bg-purple-100 text-purple-800 border-purple-200' },
  contractor: { label: 'Contractor', style: 'bg-amber-100 text-amber-900 border-amber-200' },
  engineer: { label: 'Engineer', style: 'bg-sky-100 text-sky-900 border-sky-200' },
  project_manager: {
    label: 'Project Manager',
    style: 'bg-emerald-100 text-emerald-900 border-emerald-200'
  }
};

export function StatusBadge({ status }) {
  const cls = STATUS_STYLES[status] || 'bg-slate-100 text-slate-700 border-slate-300';
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border whitespace-nowrap ${cls}`}
    >
      {status}
    </span>
  );
}

export function RoleBadge({ role }) {
  const meta = ROLE_LABELS[role] || {
    label: role,
    style: 'bg-slate-100 text-slate-800 border-slate-200'
  };
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border whitespace-nowrap ${meta.style}`}
    >
      {meta.label}
    </span>
  );
}

export function AtRiskBadge({ reason, compact = false }) {
  return (
    <span
      title={reason || 'Lower layer approval was revoked'}
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-red-800 border border-red-300 whitespace-nowrap"
    >
      <AlertTriangle className="w-3 h-3 text-red-600 shrink-0" />
      {compact ? 'AT RISK' : 'AT RISK'}
    </span>
  );
}
