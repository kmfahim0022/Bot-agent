import { useState } from 'react';
import { Shield, Lock, Globe, Zap } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase.ts';

export function LoginScreen() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const handleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed. Check popup blocker settings.');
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
                17-language translation engine with PostgreSQL caching and provider abstraction.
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
          <div className="mb-6">
            <h3 className="text-lg font-semibold text-white mb-1">Operator Sign In</h3>
            <p className="text-sm text-[#a1a1aa]">
              Authenticate with your Google account to manage registered chats or onboard new Telegram groups and channels.
            </p>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-lg border border-[#dc2626]/40 bg-[#dc2626]/10 text-xs text-red-200">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleSignIn}
            disabled={loading}
            className="w-full py-3 px-4 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            {loading ? 'Signing in...' : 'Continue with Google'}
          </button>

          <p className="mt-6 text-xs text-[#71717a] leading-relaxed">
            Sessions are cryptographically verified server-side. Bot tokens and private API keys remain strictly on the server.
          </p>
        </div>
      </div>
    </div>
  );
}
