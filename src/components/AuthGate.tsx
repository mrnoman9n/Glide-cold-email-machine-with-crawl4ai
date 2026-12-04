import React, { useEffect, useState } from 'react';
import { ArrowRight, Lock, Mail, ShieldCheck } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import type { SafeUser } from '../types.ts';

interface AuthGateProps {
  onAuthenticated: (token: string, user: SafeUser) => void;
}

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [hasUsers, setHasUsers] = useState(true);
  const [orgName, setOrgName] = useState('GLIDE Media');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<{ hasUsers: boolean }>('/api/auth/status')
      .then((res) => {
        setHasUsers(res.hasUsers);
      })
      .catch(() => {
        setHasUsers(true);
      })
      .finally(() => setLoadingStatus(false));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const endpoint = hasUsers ? '/api/auth/login' : '/api/auth/setup';
      const body = hasUsers ? { email, password } : { orgName, fullName, email, password };
      const res = await apiFetch<{ token: string; user: SafeUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setAuthToken(res.token);
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingStatus) {
    return (
      <div className="min-h-screen bg-[#060913] flex items-center justify-center">
        <div className="text-sm text-slate-400">Initializing GLIDE AI workspace...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#060913] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md border border-slate-800/80 bg-[#0B101E] rounded-xl p-8">
        <div className="mb-8">
          <div className="text-xl font-semibold tracking-tight text-white">GLIDE AI</div>
          <p className="mt-1.5 text-sm text-slate-400 leading-relaxed">
            {hasUsers
              ? 'Sign in to access your autonomous outreach workspace.'
              : 'Claim the initial owner workspace for GLIDE Media to begin.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {!hasUsers && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Organization Name</label>
                <input
                  type="text"
                  required
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
                  placeholder="GLIDE Media"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Your Full Name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
                  placeholder="Alex Morgan"
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Work Email</label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg pl-10 pr-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
                placeholder="you@glidemedia.co"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">Password</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg pl-10 pr-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-blue-500"
                placeholder="Minimum 8 characters"
              />
            </div>
          </div>

          {error && (
            <div className="text-xs text-rose-400 border border-rose-500/30 bg-rose-950/30 rounded-lg px-3 py-2.5">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full mt-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-medium rounded-lg px-4 py-2.5 flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
          >
            <span>{submitting ? 'Authenticating...' : hasUsers ? 'Sign In' : 'Create Workspace'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="mt-6 pt-5 border-t border-slate-800/80 flex items-center gap-2 text-xs text-slate-500">
          <ShieldCheck className="w-4 h-4 text-slate-400 shrink-0" />
          <span>Credentials encrypted with AES-256-GCM · Scoped tenant isolation</span>
        </div>
      </div>
    </div>
  );
}
