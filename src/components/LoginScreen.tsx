import { useState } from 'react';
import { Eye, EyeOff, Globe, Lock, Mail, Shield, User, Zap } from 'lucide-react';
import { resetPasswordWithEmail, signInWithEmail, signUpWithEmail } from '../lib/firebase.ts';

function formatAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Sign In instead.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled in Firebase Authentication settings yet.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
  }
}

export function LoginScreen() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!email.trim() || !password) {
      setError('Enter both your email address and password.');
      return;
    }

    setLoading(true);
    try {
      if (mode === 'signup') {
        await signUpWithEmail(email, password, displayName);
      } else {
        await signInWithEmail(email, password);
      }
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async () => {
    setError(null);
    setNotice(null);
    if (!email.trim()) {
      setError('Enter your email address first to receive a password reset link.');
      return;
    }
    setLoading(true);
    try {
      await resetPasswordWithEmail(email);
      setNotice('Password reset instructions sent to your email address.');
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#09090b] text-[#f4f4f5] flex items-center justify-center p-6">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-2 border border-[#27272a] bg-[#121215] rounded-xl overflow-hidden">
        <div className="p-8 lg:p-10 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-[#27272a]">
          <div>
            <div className="flex items-center gap-3 mb-8">
              {!imgFailed ? (
                <img
                  src="/src/assets/images/afx_guard_emblem_1798828190607.jpg"
                  alt="AFX GUARD shield emblem"
                  referrerPolicy="no-referrer"
                  onError={() => setImgFailed(true)}
                  className="w-11 h-11 rounded-lg object-cover border border-[#27272a]"
                />
              ) : (
                <div className="w-11 h-11 rounded-lg bg-[#dc2626]/15 border border-[#dc2626]/40 flex items-center justify-center">
                  <Shield className="w-5 h-5 text-[#dc2626]" />
                </div>
              )}
              <div>
                <h1 className="text-xl font-semibold tracking-tight text-white">AFX GUARD</h1>
                <p className="text-xs text-[#a1a1aa]">Telegram Security &amp; Management</p>
              </div>
            </div>

            <h2 className="text-2xl lg:text-3xl font-semibold tracking-tight text-white mb-3">
              Centralized protection for Telegram groups and channels.
            </h2>
            <p className="text-sm text-[#a1a1aa] leading-relaxed mb-8">
              Manage multi-chat moderation, real-time translation, scheduled publishing, automatic reactions, and ownership security from one mobile-ready console.
            </p>
          </div>

          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <Lock className="w-4 h-4 text-[#dc2626] mt-0.5 shrink-0" />
              <div className="text-xs text-[#d4d4d8]">
                Per-chat data isolation, strict owner authorization, and two-step approval for sensitive changes.
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Globe className="w-4 h-4 text-[#dc2626] mt-0.5 shrink-0" />
              <div className="text-xs text-[#d4d4d8]">
                Multilingual translation engine with PostgreSQL caching and formatting preservation.
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Zap className="w-4 h-4 text-[#dc2626] mt-0.5 shrink-0" />
              <div className="text-xs text-[#d4d4d8]">
                Automated moderation thresholds, scheduled cross-channel posts, and official Telegram reactions.
              </div>
            </div>
          </div>
        </div>

        <div className="p-8 lg:p-10 flex flex-col justify-center bg-[#0d0d10]">
          <div className="mb-5">
            <h3 className="text-lg font-semibold text-white mb-1">
              {mode === 'signin' ? 'Operator Sign In' : 'Create Operator Account'}
            </h3>
            <p className="text-sm text-[#a1a1aa]">
              {mode === 'signin'
                ? 'Sign in with your email and password to manage registered Telegram groups and channels.'
                : 'Register an operator account with your email and password.'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 mb-5 rounded-lg border border-[#27272a] bg-[#09090b]">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
                setNotice(null);
              }}
              className={`py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                mode === 'signin' ? 'bg-[#18181b] text-white' : 'text-[#a1a1aa] hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
                setNotice(null);
              }}
              className={`py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                mode === 'signup' ? 'bg-[#18181b] text-white' : 'text-[#a1a1aa] hover:text-white'
              }`}
            >
              Create Account
            </button>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-lg border border-[#dc2626]/40 bg-[#dc2626]/10 text-xs text-red-200">
              {error}
            </div>
          )}

          {notice && (
            <div className="mb-4 p-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-200">
              {notice}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label className="block text-xs text-[#a1a1aa] mb-1.5">Display Name</label>
                <div className="relative">
                  <User className="w-4 h-4 text-[#71717a] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="AFX Operator"
                    autoComplete="name"
                    className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white placeholder-[#52525b] focus:outline-none focus:border-[#dc2626]"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs text-[#a1a1aa] mb-1.5">Email Address</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#71717a] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="operator@example.com"
                  autoComplete="email"
                  className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white placeholder-[#52525b] focus:outline-none focus:border-[#dc2626]"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs text-[#a1a1aa]">Password</label>
                {mode === 'signin' && (
                  <button
                    type="button"
                    onClick={() => void handleResetPassword()}
                    disabled={loading}
                    className="text-[11px] text-[#a1a1aa] hover:text-white cursor-pointer"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#71717a] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  className="w-full pl-9 pr-10 py-2.5 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white placeholder-[#52525b] focus:outline-none focus:border-[#dc2626]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#71717a] hover:text-white cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
            >
              {loading
                ? mode === 'signup'
                  ? 'Creating account...'
                  : 'Signing in...'
                : mode === 'signup'
                  ? 'Create Account'
                  : 'Sign In'}
            </button>
          </form>

          <p className="mt-6 text-xs text-[#71717a] leading-relaxed">
            Sessions are cryptographically verified server-side. Bot tokens and private API keys remain strictly on the server.
          </p>
        </div>
      </div>
    </div>
  );
}
