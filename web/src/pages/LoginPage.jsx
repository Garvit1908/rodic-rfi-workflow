import { useState } from 'react';
import { HardHat, KeyRound, Loader2, ShieldCheck, UserCheck } from 'lucide-react';
import { api } from '../api/client.js';

const DEMO_ACCOUNTS = [
  {
    label: 'Admin',
    email: 'admin@highway-rfi.local',
    desc: 'Packages, layers, curing & users',
    badge: 'bg-purple-50 text-purple-800 border-purple-200 hover:bg-purple-100'
  },
  {
    label: 'Contractor',
    email: 'contractor@highway-rfi.local',
    desc: 'Raise, submit & resubmit RFIs',
    badge: 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
  },
  {
    label: 'Engineer 1',
    email: 'engineer@highway-rfi.local',
    desc: 'Schedule, inspect, approve & revoke',
    badge: 'bg-sky-50 text-sky-900 border-sky-200 hover:bg-sky-100'
  },
  {
    label: 'Engineer 2',
    email: 'engineer2@highway-rfi.local',
    desc: 'Concurrent approval testing',
    badge: 'bg-cyan-50 text-cyan-900 border-cyan-200 hover:bg-cyan-100'
  },
  {
    label: 'Project Manager',
    email: 'pm@highway-rfi.local',
    desc: 'Monthly plans, charts & stuck items',
    badge: 'bg-emerald-50 text-emerald-900 border-emerald-200 hover:bg-emerald-100'
  }
];

export default function LoginPage({ onLoginSuccess }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [demoLoadingEmail, setDemoLoadingEmail] = useState(null);
  const [error, setError] = useState('');

  async function performLogin(targetEmail, targetPassword, isDemo = false) {
    setError('');
    if (isDemo) {
      setDemoLoadingEmail(targetEmail);
    } else {
      setLoading(true);
    }

    try {
      const data = await api.login(targetEmail, targetPassword);
      onLoginSuccess(data.token, data.user);
    } catch (err) {
      setError(err.message || 'Sign in failed');
    } finally {
      setLoading(false);
      setDemoLoadingEmail(null);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    performLogin(email.trim(), password, false);
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl w-full mx-auto grid grid-cols-1 lg:grid-cols-5 gap-6 items-stretch">
        {/* Left project brief + form */}
        <div className="lg:col-span-3 bg-white rounded-2xl border border-slate-200 shadow-sm p-7 sm:p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                <HardHat className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-slate-900 tracking-tight">
                  Highway RFI &amp; Layer Progress Monitor
                </h1>
                <p className="text-xs text-slate-500">
                  Server-enforced chainage sequencing · Approval-driven progress
                </p>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="mt-7 space-y-4">
              {error && (
                <div className="rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
                  {error}
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Email address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="engineer@highway-rfi.local"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Password
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
                />
              </div>

              <button
                type="submit"
                disabled={loading || Boolean(demoLoadingEmail)}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 transition-colors"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Signing in...
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    Sign In
                  </>
                )}
              </button>
            </form>
          </div>

          <div className="mt-6 pt-5 border-t border-slate-100 flex items-center gap-2 text-xs text-slate-500">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              All demo accounts share password{' '}
              <code className="font-mono font-semibold text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded">
                Demo@1234
              </code>
            </span>
          </div>
        </div>

        {/* Right one-click demo logins */}
        <div className="lg:col-span-2 bg-slate-900 text-slate-100 rounded-2xl p-6 sm:p-7 flex flex-col justify-between shadow-sm">
          <div>
            <div className="flex items-center gap-2 text-amber-400 text-xs font-semibold uppercase tracking-wider">
              <UserCheck className="w-4 h-4" />
              Quick Demo Access
            </div>
            <p className="mt-1.5 text-xs text-slate-300 leading-relaxed">
              Sign in instantly as any project role. Open two browser windows with Engineer 1 and
              Engineer 2 to test concurrency locking live.
            </p>

            <div className="mt-4 space-y-2.5">
              {DEMO_ACCOUNTS.map((acct) => {
                const isThisLoading = demoLoadingEmail === acct.email;
                return (
                  <button
                    key={acct.email}
                    type="button"
                    disabled={loading || Boolean(demoLoadingEmail)}
                    onClick={() => performLogin(acct.email, 'Demo@1234', true)}
                    className={`w-full text-left rounded-xl border px-3.5 py-2.5 transition-all disabled:opacity-60 ${acct.badge}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{acct.label}</span>
                      {isThisLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <span className="text-[11px] font-mono opacity-80">{acct.email}</span>
                      )}
                    </div>
                    <p className="text-xs opacity-80 mt-0.5">{acct.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-800 text-[11px] text-slate-400">
            Layers: Embankment → Subgrade → GSB → WMM → DBM → BC
          </div>
        </div>
      </div>
    </div>
  );
}
