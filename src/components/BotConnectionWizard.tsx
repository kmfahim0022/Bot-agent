import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  Link2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Unplug,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type { ConnectedBot, QueueHealthData } from '../types/afx.ts';

interface BotConnectionWizardProps {
  bots: ConnectedBot[];
  selectedBotRecordId: number | null;
  onSelectBotRecordId: (id: number | null) => void;
  onBotsUpdated: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function BotConnectionWizard({
  bots,
  selectedBotRecordId,
  onSelectBotRecordId,
  onBotsUpdated,
  onNotify,
}: BotConnectionWizardProps) {
  const [botTokenInput, setBotTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<number | null>(null);
  const [confirmPurgeId, setConfirmPurgeId] = useState<number | null>(null);

  const [queueHealth, setQueueHealth] = useState<QueueHealthData | null>(null);
  const [processingQueue, setProcessingQueue] = useState(false);
  const [retryingJobId, setRetryingJobId] = useState<number | null>(null);

  useEffect(() => {
    void loadQueueHealth();
  }, [bots.length]);

  async function loadQueueHealth() {
    try {
      const res = await authFetch('/api/queue/health');
      if (res.ok) {
        setQueueHealth(await res.json());
      }
    } catch {
      // ignore transient error
    }
  }

  async function handleConnectBot(e: React.FormEvent) {
    e.preventDefault();
    const token = botTokenInput.trim();
    if (!token) return;
    setConnecting(true);
    try {
      const res = await authFetch('/api/bots/connect', {
        method: 'POST',
        body: JSON.stringify({ botToken: token }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to connect bot');
      }
      // Clear token from memory immediately after server storage
      setBotTokenInput('');
      setShowToken(false);
      onNotify(`Connected @${data.bot.botUsername} successfully`);
      onBotsUpdated();
      void loadQueueHealth();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to connect bot', true);
    } finally {
      setConnecting(false);
    }
  }

  async function handleVerifyBot(botRecordId: number) {
    setVerifyingId(botRecordId);
    try {
      const res = await authFetch(`/api/bots/${botRecordId}/verify`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Verification failed');
      }
      onNotify(`Verified @${data.bot.botUsername} via Telegram getMe & getWebhookInfo`);
      onBotsUpdated();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Verification failed', true);
    } finally {
      setVerifyingId(null);
    }
  }

  async function handleDisconnectBot(botRecordId: number, purge: boolean) {
    setDisconnectingId(botRecordId);
    try {
      const res = await authFetch(`/api/bots/${botRecordId}/disconnect`, {
        method: 'POST',
        body: JSON.stringify({ purge }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Disconnect failed');
      }
      setConfirmPurgeId(null);
      if (selectedBotRecordId === botRecordId) {
        onSelectBotRecordId(null);
      }
      onNotify(purge ? 'Bot removed and webhook deleted' : 'Bot disconnected and webhook cleared');
      onBotsUpdated();
      void loadQueueHealth();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Disconnect failed', true);
    } finally {
      setDisconnectingId(null);
    }
  }

  async function handleProcessQueue() {
    setProcessingQueue(true);
    try {
      const res = await authFetch('/api/queue/process', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Queue processing failed');
      const r = data.queueResult;
      onNotify(`Queue processed: ${r.succeeded} succeeded, ${r.failed} retrying, ${r.deadLettered} dead-letter`);
      void loadQueueHealth();
      onBotsUpdated();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Queue processing failed', true);
    } finally {
      setProcessingQueue(false);
    }
  }

  async function handleRetryJob(jobId: number) {
    setRetryingJobId(jobId);
    try {
      const res = await authFetch(`/api/queue/jobs/${jobId}/retry`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Retry failed');
      onNotify(`Job #${jobId} re-queued and processed`);
      void loadQueueHealth();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Retry failed', true);
    } finally {
      setRetryingJobId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Connect Your Telegram Bot</h2>
          <p className="text-sm text-[#a1a1aa]">
            Link one or more Telegram bots via @BotFather token, configure verified webhooks, and monitor queue health.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            onBotsUpdated();
            void loadQueueHealth();
          }}
          className="flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#27272a] bg-[#121215] hover:bg-[#18181b] text-xs font-medium text-white cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Diagnostics
        </button>
      </div>

      {/* Connect New Bot Card */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form
          onSubmit={handleConnectBot}
          className="lg:col-span-2 border border-[#27272a] bg-[#121215] rounded-xl p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-white flex items-center gap-2">
              <Link2 className="w-4 h-4 text-[#dc2626]" />
              Bot Token Connection Wizard
            </h3>
            <span className="text-xs font-mono text-[#71717a]">AES-256-GCM Server Encryption</span>
          </div>

          <p className="text-xs text-[#a1a1aa] leading-relaxed">
            Paste your bot token from <span className="font-mono text-white">@BotFather</span>. AFX GUARD verifies the token directly with Telegram&apos;s{' '}
            <span className="font-mono text-white">getMe</span> API, registers an authenticated HTTPS webhook with a unique secret header, and encrypts the credential in PostgreSQL. Tokens are never saved in browser storage or returned to the UI.
          </p>

          <div>
            <label htmlFor="bot-token-input" className="block text-xs text-[#a1a1aa] mb-1.5">
              Telegram Bot Token
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <input
                  id="bot-token-input"
                  type={showToken ? 'text' : 'password'}
                  required
                  autoComplete="off"
                  spellCheck={false}
                  value={botTokenInput}
                  onChange={(e) => setBotTokenInput(e.target.value)}
                  placeholder="123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  className="w-full pl-3 pr-24 py-2.5 rounded-lg border border-[#27272a] bg-[#09090b] text-sm font-mono text-white placeholder-[#52525b] focus:outline-none focus:border-[#dc2626]"
                />
                <button
                  type="button"
                  onClick={() => setShowToken(!showToken)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 px-2 py-1 rounded text-xs text-[#a1a1aa] hover:text-white flex items-center gap-1 cursor-pointer"
                >
                  {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  {showToken ? 'Hide' : 'Show'}
                </button>
              </div>
              <button
                type="submit"
                disabled={connecting || !botTokenInput.trim()}
                className="px-5 py-2.5 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-50 text-sm font-medium text-white cursor-pointer whitespace-nowrap"
              >
                {connecting ? 'Connecting...' : 'Connect Bot'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 text-xs text-[#a1a1aa]">
            <div className="p-3 rounded-lg border border-[#27272a] bg-[#09090b]">
              <div className="text-white font-medium mb-0.5">1. Privacy Disabled</div>
              In @BotFather run <span className="font-mono text-[#d4d4d8]">/setprivacy → Disable</span> so group messages reach moderation.
            </div>
            <div className="p-3 rounded-lg border border-[#27272a] bg-[#09090b]">
              <div className="text-white font-medium mb-0.5">2. Grant Admin</div>
              Add the bot as admin in groups/channels with Delete Messages &amp; Ban Users permissions.
            </div>
            <div className="p-3 rounded-lg border border-[#27272a] bg-[#09090b]">
              <div className="text-white font-medium mb-0.5">3. Owner Safe</div>
              AFX GUARD never auto-promotes admins, transfers ownership, or removes owners.
            </div>
          </div>
        </form>

        {/* Queue & DB Health Summary */}
        <div className="border border-[#27272a] bg-[#121215] rounded-xl p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#dc2626]" />
                Queue &amp; DB Health
              </h3>
              <span className="text-xs font-mono text-[#a1a1aa]">
                {queueHealth?.databaseOk ? `DB OK (${queueHealth.dbLatencyMs}ms)` : 'Checking DB...'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="p-3 rounded-lg border border-[#27272a] bg-[#09090b]">
                <div className="text-[#a1a1aa]">Pending</div>
                <div className="text-xl font-mono tabular-nums font-semibold text-white">
                  {queueHealth?.queue.counts.pending ?? 0}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-[#27272a] bg-[#09090b]">
                <div className="text-[#a1a1aa]">Retrying / Failed</div>
                <div className="text-xl font-mono tabular-nums font-semibold text-amber-300">
                  {queueHealth?.queue.counts.failed ?? 0}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-[#27272a] bg-[#09090b]">
                <div className="text-[#a1a1aa]">Completed</div>
                <div className="text-xl font-mono tabular-nums font-semibold text-emerald-400">
                  {queueHealth?.queue.counts.completed ?? 0}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-[#27272a] bg-[#09090b]">
                <div className="text-[#a1a1aa]">Dead Letter</div>
                <div className="text-xl font-mono tabular-nums font-semibold text-[#dc2626]">
                  {queueHealth?.queue.counts.dead_letter ?? 0}
                </div>
              </div>
            </div>

            <div className="text-xs font-mono tabular-nums text-[#a1a1aa] flex items-center justify-between pt-1">
              <span>Avg latency: {queueHealth?.queue.avgProcessingMs ?? 0} ms</span>
              <span>Oldest wait: {queueHealth?.queue.oldestPendingDelaySec ?? 0} s</span>
            </div>
          </div>

          <button
            type="button"
            disabled={processingQueue}
            onClick={handleProcessQueue}
            className="w-full py-2.5 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] disabled:opacity-50 text-xs font-medium text-white flex items-center justify-center gap-2 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 text-[#dc2626]" />
            {processingQueue ? 'Processing Queue...' : 'Process Pending Queue Now'}
          </button>
        </div>
      </div>

      {/* Connected Bots List */}
      <div className="border border-[#27272a] bg-[#121215] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#27272a] flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#dc2626]" />
            Connected Telegram Bots ({bots.length})
          </h3>
          {selectedBotRecordId && (
            <button
              type="button"
              onClick={() => onSelectBotRecordId(null)}
              className="text-xs text-[#dc2626] hover:underline cursor-pointer"
            >
              Show All Bot Workspaces
            </button>
          )}
        </div>

        {bots.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#a1a1aa]">
            No Telegram bot connected yet. Paste your @BotFather token above to activate multi-group and channel protection.
          </div>
        ) : (
          <div className="divide-y divide-[#27272a]">
            {bots.map((b) => {
              const isSelected = selectedBotRecordId === b.id;
              const diag = b.webhookDiagnostics || {};
              return (
                <div key={b.id} className="p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        {b.status === 'connected' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                        )}
                        <span className="text-base font-semibold text-white">
                          {b.botName} (<span className="font-mono">@{b.botUsername}</span>)
                        </span>
                        <span className="text-xs font-mono text-[#a1a1aa]">
                          ID {b.botId} · {b.status}
                        </span>
                      </div>
                      <div className="text-xs font-mono text-[#a1a1aa] break-all">
                        Webhook: {b.webhookUrl || 'Not registered (requires HTTPS APP_URL)'}
                      </div>
                      <div className="text-xs text-[#71717a] flex flex-wrap gap-x-4 gap-y-1 font-mono tabular-nums">
                        <span>Chats: {b.chatCount ?? 0}</span>
                        <span>Queued: {b.pendingJobsCount ?? 0}</span>
                        <span>
                          Last verified: {b.lastVerifiedAt ? new Date(b.lastVerifiedAt).toLocaleString() : 'Never'}
                        </span>
                        <span>
                          Last update: {b.lastUpdateAt ? new Date(b.lastUpdateAt).toLocaleString() : 'No updates yet'}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onSelectBotRecordId(isSelected ? null : b.id)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                          isSelected
                            ? 'border-[#dc2626] bg-[#dc2626]/15 text-white'
                            : 'border-[#27272a] bg-[#09090b] hover:bg-[#18181b] text-[#e4e4e7]'
                        }`}
                      >
                        {isSelected ? 'Workspace Active' : 'Focus Workspace'}
                      </button>
                      <button
                        type="button"
                        disabled={verifyingId === b.id}
                        onClick={() => handleVerifyBot(b.id)}
                        className="px-3 py-1.5 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                        {verifyingId === b.id ? 'Verifying...' : 'Verify Connection'}
                      </button>

                      {confirmPurgeId !== b.id ? (
                        <button
                          type="button"
                          onClick={() => setConfirmPurgeId(b.id)}
                          className="px-3 py-1.5 rounded-lg border border-[#dc2626]/40 text-xs font-medium text-red-300 hover:bg-[#dc2626]/10 flex items-center gap-1.5 cursor-pointer"
                        >
                          <Unplug className="w-3.5 h-3.5" />
                          Disconnect Bot
                        </button>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={disconnectingId === b.id}
                            onClick={() => handleDisconnectBot(b.id, false)}
                            className="px-2.5 py-1.5 rounded bg-[#27272a] text-xs text-white cursor-pointer"
                          >
                            Disconnect
                          </button>
                          <button
                            type="button"
                            disabled={disconnectingId === b.id}
                            onClick={() => handleDisconnectBot(b.id, true)}
                            className="px-2.5 py-1.5 rounded bg-[#dc2626] text-xs text-white flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Telegram getWebhookInfo Diagnostics */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs bg-[#09090b] border border-[#27272a] rounded-lg p-3.5 font-mono">
                    <div>
                      <span className="text-[#71717a] block">Telegram Pending Updates</span>
                      <span className="text-white tabular-nums">{diag.pendingUpdateCount ?? 0}</span>
                    </div>
                    <div>
                      <span className="text-[#71717a] block">Max Connections</span>
                      <span className="text-white tabular-nums">{diag.maxConnections ?? 40}</span>
                    </div>
                    <div>
                      <span className="text-[#71717a] block">Webhook IP</span>
                      <span className="text-white">{diag.ipAddress || 'Auto'}</span>
                    </div>
                    <div>
                      <span className="text-[#71717a] block">Last Telegram Error</span>
                      <span className={diag.lastErrorMessage || b.lastError ? 'text-amber-300' : 'text-emerald-400'}>
                        {diag.lastErrorMessage || b.lastError || 'None'}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Persistent Moderation Queue Jobs Table */}
      <div className="border border-[#27272a] bg-[#121215] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#27272a] flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Persistent Webhook &amp; Moderation Queue</h3>
          <span className="text-xs font-mono text-[#71717a]">PostgreSQL Idempotent Jobs</span>
        </div>
        {!queueHealth || queueHealth.queue.recentJobs.length === 0 ? (
          <div className="p-6 text-sm text-[#a1a1aa]">No queued or processed webhook jobs yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#27272a] text-[#a1a1aa]">
                <tr>
                  <th className="py-2.5 px-4">Job</th>
                  <th className="py-2.5 px-4">Update Type</th>
                  <th className="py-2.5 px-4">Telegram Chat</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Retries</th>
                  <th className="py-2.5 px-4">Duration</th>
                  <th className="py-2.5 px-4">Error / Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#27272a]">
                {queueHealth.queue.recentJobs.map((job) => (
                  <tr key={job.id} className="hover:bg-[#18181b]">
                    <td className="py-2.5 px-4 font-mono tabular-nums text-white">#{job.id}</td>
                    <td className="py-2.5 px-4 font-mono text-[#d4d4d8]">{job.jobType}</td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-[#a1a1aa]">{job.telegramChatId || '-'}</td>
                    <td className="py-2.5 px-4 font-mono">
                      <span
                        className={
                          job.status === 'completed'
                            ? 'text-emerald-400'
                            : job.status === 'dead_letter'
                              ? 'text-[#dc2626]'
                              : job.status === 'failed'
                                ? 'text-amber-300'
                                : 'text-white'
                        }
                      >
                        {job.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-[#a1a1aa]">
                      {job.retryCount}/{job.maxRetries}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-[#a1a1aa]">
                      {job.processingMs !== null ? `${job.processingMs}ms` : '-'}
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#a1a1aa] truncate max-w-[220px]">{job.lastError || '-'}</span>
                        {(job.status === 'failed' || job.status === 'dead_letter') && (
                          <button
                            type="button"
                            disabled={retryingJobId === job.id}
                            onClick={() => handleRetryJob(job.id)}
                            className="px-2 py-1 rounded bg-[#dc2626] text-white text-[11px] flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Retry
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Honest Free-Tier Infrastructure Notice */}
      <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 text-xs text-[#a1a1aa] space-y-1.5">
        <h3 className="text-sm font-semibold text-white">External Free-Infrastructure Limits &amp; Reliability Notice</h3>
        <p>
          AFX GUARD persists every Telegram webhook update in PostgreSQL before moderation runs, deduplicates by{' '}
          <span className="font-mono text-white">update_id</span>, retries transient failures with exponential backoff, and isolates dead-letter jobs.
        </p>
        <p>
          Because free hosting layers have external limits — Vercel Hobby serverless execution timeout (10s default) and daily cron limits, Supabase Free project pausing/connection limits, and Telegram Bot API rate limits — no free-tier deployment guarantees 100% instant uptime.
        </p>
      </div>
    </div>
  );
}
