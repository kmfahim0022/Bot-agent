import { useEffect, useState } from 'react';
import { Download, Lock, ShieldAlert, UserPlus, CheckCircle2, AlertTriangle } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import type { ChatSettingsItem, DbUser, SecurityEventItem, SupportedLanguage } from '../types/afx.ts';

/* 9. ANALYTICS PANEL */
export function AnalyticsPanel({
  selectedChatId,
  onNotify,
}: {
  selectedChatId: number | null;
  onNotify: (m: string, err?: boolean) => void;
}) {
  const [timeframe, setTimeframe] = useState<'daily' | 'weekly' | 'monthly'>('weekly');
  const [scopeAll, setScopeAll] = useState(true);
  const [summary, setSummary] = useState<{
    telegramReported: { totalMembersObserved: number; chatsWithMemberData: number; note: string };
    localComputed: {
      totalModerationActions: number;
      warnings: number;
      mutes: number;
      bans: number;
      spamDetections: number;
      translationsCount: number;
      reactionsSent: number;
    };
    dailySeries: Array<{ date: string; moderation: number; spam: number; translations: number }>;
  } | null>(null);

  useEffect(() => {
    void loadAnalytics();
  }, [timeframe, scopeAll, selectedChatId]);

  async function loadAnalytics() {
    const q = new URLSearchParams({ timeframe });
    if (!scopeAll && selectedChatId) q.set('chatId', String(selectedChatId));
    const res = await authFetch(`/api/analytics?${q.toString()}`);
    if (res.ok) setSummary((await res.json()).summary);
  }

  async function handleExport(format: 'csv' | 'json') {
    try {
      const q = new URLSearchParams({ timeframe, format });
      if (!scopeAll && selectedChatId) q.set('chatId', String(selectedChatId));
      const res = await authFetch(`/api/analytics/export?${q.toString()}`);
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `afx-guard-analytics-${timeframe}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`Exported ${format.toUpperCase()} analytics report`);
    } catch {
      onNotify('Failed to export report', true);
    }
  }

  const maxBar = Math.max(
    1,
    ...(summary?.dailySeries.map((d) => Math.max(d.moderation, d.translations)) || [1]),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Analytics &amp; Telemetry</h2>
          <p className="text-sm text-[#a1a1aa]">
            Distinguishes genuine Telegram Bot API metrics from locally computed PostgreSQL event totals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center p-1 bg-[#121215] border border-[#27272a] rounded-lg">
            {(['daily', 'weekly', 'monthly'] as const).map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                className={`px-3 py-1 text-xs font-medium rounded-md capitalize cursor-pointer ${
                  timeframe === tf ? 'bg-[#dc2626] text-white' : 'text-[#a1a1aa] hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setScopeAll(!scopeAll)}
            className="px-3 py-1.5 rounded-lg border border-[#27272a] bg-[#121215] text-xs text-white cursor-pointer"
          >
            {scopeAll ? 'All My Chats' : 'Selected Chat'}
          </button>

          <button
            type="button"
            onClick={() => handleExport('csv')}
            className="px-3 py-1.5 rounded-lg border border-[#27272a] bg-[#121215] hover:bg-[#18181b] text-xs text-white cursor-pointer flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => handleExport('json')}
            className="px-3 py-1.5 rounded-lg border border-[#27272a] bg-[#121215] hover:bg-[#18181b] text-xs text-white cursor-pointer flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            JSON
          </button>
        </div>
      </div>

      {summary && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5">
              <div className="text-xs text-[#dc2626] font-medium mb-1">Official Telegram API Data</div>
              <div className="text-2xl font-mono tabular-nums font-semibold text-white mb-1">
                {summary.telegramReported.totalMembersObserved.toLocaleString()} observed members
              </div>
              <div className="text-xs text-[#a1a1aa]">
                Across {summary.telegramReported.chatsWithMemberData} synced chats · {summary.telegramReported.note}
              </div>
            </div>

            <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 grid grid-cols-3 gap-4">
              <div>
                <div className="text-xs text-[#a1a1aa]">Moderation</div>
                <div className="text-xl font-mono tabular-nums font-semibold text-white">{summary.localComputed.totalModerationActions}</div>
                <div className="text-xs text-[#71717a] font-mono">
                  W:{summary.localComputed.warnings} M:{summary.localComputed.mutes} B:{summary.localComputed.bans}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#a1a1aa]">Spam Caught</div>
                <div className="text-xl font-mono tabular-nums font-semibold text-white">{summary.localComputed.spamDetections}</div>
                <div className="text-xs text-[#71717a]">Local computed</div>
              </div>
              <div>
                <div className="text-xs text-[#a1a1aa]">Translations / Reacts</div>
                <div className="text-xl font-mono tabular-nums font-semibold text-white">
                  {summary.localComputed.translationsCount} / {summary.localComputed.reactionsSent}
                </div>
                <div className="text-xs text-[#71717a]">Local + Bot API</div>
              </div>
            </div>
          </div>

          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5">
            <h3 className="text-sm font-semibold text-white mb-4">Activity Timeline ({timeframe})</h3>
            <div className="flex items-end gap-2 h-40 pt-4">
              {summary.dailySeries.map((d) => (
                <div key={d.date} className="flex-1 flex flex-col items-center gap-1 min-w-0">
                  <div className="w-full flex items-end justify-center gap-1 h-28">
                    <div
                      title={`Moderation: ${d.moderation}`}
                      style={{ height: `${Math.max(4, (d.moderation / maxBar) * 100)}%` }}
                      className="w-2.5 bg-[#dc2626] rounded-t"
                    />
                    <div
                      title={`Translations: ${d.translations}`}
                      style={{ height: `${Math.max(4, (d.translations / maxBar) * 100)}%` }}
                      className="w-2.5 bg-[#52525b] rounded-t"
                    />
                  </div>
                  <span className="text-[10px] font-mono tabular-nums text-[#71717a] truncate w-full text-center">
                    {d.date.slice(5)}
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-3 text-xs text-[#a1a1aa] flex gap-4">
              <span>Red: Moderation Events</span>
              <span>Slate: Translations</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* 10. ADMIN MANAGEMENT */
export function AdminManagementPanel({
  selectedChatId,
  onNotify,
}: {
  selectedChatId: number | null;
  onNotify: (m: string, err?: boolean) => void;
}) {
  const [owners, setOwners] = useState<Array<{ id: number; telegramUserId: string | null; verifiedAt: string }>>([]);
  const [admins, setAdmins] = useState<Array<{ id: number; telegramUserId: string; telegramUsername: string | null; roleName: string; canManageModeration: boolean; canPublish: boolean }>>([]);
  const [isOwner, setIsOwner] = useState(false);

  const [tgUserId, setTgUserId] = useState('');
  const [email, setEmail] = useState('');
  const [roleName, setRoleName] = useState('moderator');
  const [canPublish, setCanPublish] = useState(false);

  useEffect(() => {
    if (selectedChatId) void loadAdmins();
  }, [selectedChatId]);

  async function loadAdmins() {
    if (!selectedChatId) return;
    const res = await authFetch(`/api/chats/${selectedChatId}/admins`);
    if (res.ok) {
      const data = await res.json();
      setOwners(data.owners || []);
      setAdmins(data.admins || []);
      setIsOwner(Boolean(data.isOwner));
    }
  }

  if (!selectedChatId) {
    return <div className="border border-[#27272a] bg-[#121215] rounded-xl p-8 text-sm text-[#a1a1aa]">Select a chat first to manage roles and ownership security.</div>;
  }

  async function addAdmin(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedChatId || !tgUserId.trim()) return;
    const res = await authFetch(`/api/chats/${selectedChatId}/admins`, {
      method: 'POST',
      body: JSON.stringify({
        telegramUserId: tgUserId.trim(),
        email: email.trim() || undefined,
        roleName,
        canPublish,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setTgUserId('');
      setEmail('');
      onNotify('Administrator role assigned');
      void loadAdmins();
    } else {
      onNotify(data.error || 'Failed to assign role', true);
    }
  }

  async function removeAdmin(adminId: number) {
    if (!selectedChatId) return;
    const res = await authFetch(`/api/chats/${selectedChatId}/admins/${adminId}`, { method: 'DELETE' });
    if (res.ok) {
      onNotify('Administrator removed');
      void loadAdmins();
    } else {
      const d = await res.json();
      onNotify(d.error || 'Denied', true);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">Admin &amp; Ownership Management</h2>
        <p className="text-sm text-[#a1a1aa]">
          Strict ownership protection: AFX GUARD never transfers ownership, never promotes Telegram admins automatically, and restricts sensitive actions to verified owners.
        </p>
      </div>

      {isOwner && (
        <form onSubmit={addAdmin} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-xs text-[#a1a1aa] mb-1">Telegram User ID</label>
            <input type="text" required value={tgUserId} onChange={(e) => setTgUserId(e.target.value)} placeholder="123456789" className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm font-mono text-white" />
          </div>
          <div>
            <label className="block text-xs text-[#a1a1aa] mb-1">Dashboard Email (optional)</label>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="mod@domain.com" className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white" />
          </div>
          <div>
            <label className="block text-xs text-[#a1a1aa] mb-1">Custom Role</label>
            <div className="flex items-center gap-2">
              <select value={roleName} onChange={(e) => setRoleName(e.target.value)} className="flex-1 px-2.5 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white">
                <option value="moderator">Moderator</option>
                <option value="editor">Channel Editor</option>
                <option value="admin">Co-Admin</option>
              </select>
              <label className="flex items-center gap-1 text-xs text-[#d4d4d8]">
                <input type="checkbox" checked={canPublish} onChange={(e) => setCanPublish(e.target.checked)} className="accent-[#dc2626]" />
                Publish
              </label>
            </div>
          </div>
          <button type="submit" className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-sm font-medium text-white cursor-pointer flex items-center justify-center gap-2">
            <UserPlus className="w-4 h-4" />
            Assign Role
          </button>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-[#27272a] bg-[#121215] rounded-xl divide-y divide-[#27272a]">
          <div className="px-5 py-3.5 text-sm font-semibold text-white">Verified Chat Owners ({owners.length})</div>
          {owners.map((o) => (
            <div key={o.id} className="px-5 py-3 text-xs flex justify-between">
              <span className="font-mono text-white">Owner Record #{o.id} {o.telegramUserId ? `· TG ${o.telegramUserId}` : ''}</span>
              <span className="text-[#a1a1aa]">Protected</span>
            </div>
          ))}
        </div>

        <div className="border border-[#27272a] bg-[#121215] rounded-xl divide-y divide-[#27272a]">
          <div className="px-5 py-3.5 text-sm font-semibold text-white">Assigned Moderators &amp; Admins ({admins.length})</div>
          {admins.length === 0 ? (
            <div className="p-5 text-sm text-[#a1a1aa]">No delegated administrators configured.</div>
          ) : (
            admins.map((a) => (
              <div key={a.id} className="px-5 py-3 text-xs flex items-center justify-between">
                <div>
                  <div className="font-mono text-white">{a.telegramUserId} {a.telegramUsername ? `(@${a.telegramUsername})` : ''}</div>
                  <div className="text-[#a1a1aa]">Role: {a.roleName} · Publish: {a.canPublish ? 'Yes' : 'No'}</div>
                </div>
                {isOwner && (
                  <button type="button" onClick={() => removeAdmin(a.id)} className="text-[#dc2626] hover:underline cursor-pointer">
                    Revoke
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/* 11. SECURITY CENTER */
export function SecurityCenterPanel({
  selectedChatId,
  onNotify,
}: {
  selectedChatId: number | null;
  onNotify: (m: string, err?: boolean) => void;
}) {
  const [events, setEvents] = useState<SecurityEventItem[]>([]);
  const [settings, setSettings] = useState<ChatSettingsItem | null>(null);

  useEffect(() => {
    void loadSecurity();
  }, [selectedChatId]);

  async function loadSecurity() {
    const evRes = await authFetch('/api/security/events');
    if (evRes.ok) setEvents((await evRes.json()).events || []);
    if (selectedChatId) {
      const cRes = await authFetch(`/api/chats/${selectedChatId}`);
      if (cRes.ok) setSettings((await cRes.json()).settings);
    }
  }

  async function requestTwoStep(action: 'emergency_lockdown' | 'disable_moderation') {
    if (!selectedChatId) return;
    const res = await authFetch(`/api/chats/${selectedChatId}/approvals/request`, {
      method: 'POST',
      body: JSON.stringify({
        action,
        payload: action === 'emergency_lockdown' ? { activate: !settings?.emergencyLockdown } : {},
      }),
    });
    if (res.ok) {
      onNotify('Step 1 requested. Confirm approval below to execute.');
      void loadSecurity();
    } else {
      const d = await res.json();
      onNotify(d.error || 'Owner permission required', true);
    }
  }

  async function confirmTwoStep(approvalId: string) {
    if (!selectedChatId) return;
    const res = await authFetch(`/api/chats/${selectedChatId}/approvals/${approvalId}/confirm`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      onNotify(`Confirmed & executed: ${data.executed}`);
      void loadSecurity();
    } else {
      onNotify(data.error || 'Confirmation failed', true);
    }
  }

  async function toggleAiOwner(aiEnabled: boolean) {
    if (!selectedChatId) return;
    const res = await authFetch(`/api/chats/${selectedChatId}/settings`, {
      method: 'PATCH',
      body: JSON.stringify({ aiEnabled }),
    });
    if (res.ok) {
      onNotify(`AI Assistant ${aiEnabled ? 'enabled' : 'disabled'} for chat`);
      void loadSecurity();
    } else {
      const d = await res.json();
      onNotify(d.error || 'Owner authorization required', true);
    }
  }

  async function resolveEvent(id: number) {
    const res = await authFetch(`/api/security/events/${id}/resolve`, { method: 'POST' });
    if (res.ok) void loadSecurity();
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">Security Center</h2>
        <p className="text-sm text-[#a1a1aa]">
          Emergency lockdown, two-step owner approvals, AI feature toggles, and real-time admin/ownership alerts.
        </p>
      </div>

      {selectedChatId && settings && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-4">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Lock className="w-4 h-4 text-[#dc2626]" />
              Owner Controls &amp; Two-Step Operations
            </h3>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => requestTwoStep('emergency_lockdown')}
                className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-xs font-medium text-white cursor-pointer"
              >
                {settings.emergencyLockdown ? 'Request Lockdown Release' : 'Request Emergency Lockdown'}
              </button>
              <button
                type="button"
                onClick={() => toggleAiOwner(!settings.aiEnabled)}
                className="px-4 py-2 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] text-xs font-medium text-white cursor-pointer"
              >
                AI Features: {settings.aiEnabled ? 'Enabled (Click to Disable)' : 'Disabled (Click to Enable)'}
              </button>
            </div>

            {settings.pendingApprovals && settings.pendingApprovals.length > 0 && (
              <div className="pt-3 border-t border-[#27272a] space-y-2">
                <div className="text-xs font-medium text-amber-300">Pending Two-Step Confirmations</div>
                {settings.pendingApprovals.map((p) => (
                  <div key={p.id} className="flex items-center justify-between text-xs py-1">
                    <span className="font-mono text-white">{p.action}</span>
                    <button
                      type="button"
                      onClick={() => confirmTwoStep(p.id)}
                      className="px-3 py-1 rounded bg-[#dc2626] text-white cursor-pointer"
                    >
                      Confirm Step 2
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 text-xs text-[#a1a1aa] space-y-2">
            <h3 className="text-sm font-semibold text-white">Active Security Guarantees</h3>
            <p>• Bot never auto-promotes administrators or transfers channel ownership.</p>
            <p>• Telegram admin privileges are verified live before sensitive commands.</p>
            <p>• Uncertain AI or violence classifications route to human review, never auto-perm-ban.</p>
            <p>• Webhook requests require cryptographic secret header validation when configured.</p>
          </div>
        </div>
      )}

      <div className="border border-[#27272a] bg-[#121215] rounded-xl divide-y divide-[#27272a]">
        <div className="px-5 py-3.5 text-sm font-semibold text-white">Security Event Feed ({events.length})</div>
        {events.length === 0 ? (
          <div className="p-5 text-sm text-[#a1a1aa]">No security events recorded.</div>
        ) : (
          events.map((e) => (
            <div key={e.id} className="px-5 py-3.5 flex items-center justify-between gap-4 text-xs">
              <div>
                <div className="text-white">{e.description}</div>
                <div className="font-mono text-[#a1a1aa] mt-0.5">
                  {e.eventType} · {e.severity} · {new Date(e.createdAt).toLocaleString()}
                </div>
              </div>
              {e.resolved ? (
                <span className="text-emerald-400 font-mono">Resolved</span>
              ) : (
                <button type="button" onClick={() => resolveEvent(e.id)} className="text-[#dc2626] hover:underline cursor-pointer">
                  Mark Resolved
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/* 12. ACTIVITY LOGS */
export function ActivityLogsPanel() {
  const [logs, setLogs] = useState<Array<{ id: number; actorEmail: string | null; action: string; resourceType: string; resourceId: string | null; createdAt: string }>>([]);
  const [page, setPage] = useState(1);

  useEffect(() => {
    void loadLogs(page);
  }, [page]);

  async function loadLogs(p: number) {
    const res = await authFetch(`/api/audit-logs?page=${p}`);
    if (res.ok) setLogs((await res.json()).logs || []);
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold text-white">Activity &amp; Audit Logs</h2>
          <p className="text-sm text-[#a1a1aa]">Immutable audit trail across configuration, moderation, and owner actions.</p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-3 py-1.5 rounded border border-[#27272a] bg-[#121215] disabled:opacity-40 text-white cursor-pointer">
            Previous
          </button>
          <span className="font-mono tabular-nums text-[#a1a1aa]">Page {page}</span>
          <button type="button" disabled={logs.length < 25} onClick={() => setPage(page + 1)} className="px-3 py-1.5 rounded border border-[#27272a] bg-[#121215] disabled:opacity-40 text-white cursor-pointer">
            Next
          </button>
        </div>
      </div>

      <div className="border border-[#27272a] bg-[#121215] rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#27272a] text-[#a1a1aa]">
            <tr>
              <th className="py-3 px-4">Timestamp</th>
              <th className="py-3 px-4">Actor</th>
              <th className="py-3 px-4">Action</th>
              <th className="py-3 px-4">Resource</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#27272a]">
            {logs.map((l) => (
              <tr key={l.id} className="hover:bg-[#18181b]">
                <td className="py-3 px-4 font-mono tabular-nums text-[#a1a1aa]">{new Date(l.createdAt).toLocaleString()}</td>
                <td className="py-3 px-4 text-white">{l.actorEmail || 'system'}</td>
                <td className="py-3 px-4 font-mono text-[#d4d4d8]">{l.action}</td>
                <td className="py-3 px-4 font-mono text-[#a1a1aa]">
                  {l.resourceType} #{l.resourceId || '-'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* 13. DATABASE & BACKUP */
export function BackupPanel({
  selectedChatId,
  onNotify,
}: {
  selectedChatId: number | null;
  onNotify: (m: string, err?: boolean) => void;
}) {
  const [backups, setBackups] = useState<Array<{ id: number; backupType: string; sizeBytes: number; createdAt: string; payload: Record<string, unknown> }>>([]);

  useEffect(() => {
    void loadBackups();
  }, []);

  async function loadBackups() {
    const res = await authFetch('/api/backups');
    if (res.ok) setBackups((await res.json()).backups || []);
  }

  async function createBackup(scope: 'chat' | 'full') {
    const res = await authFetch('/api/backups/create', {
      method: 'POST',
      body: JSON.stringify({
        chatId: scope === 'chat' ? selectedChatId : null,
        backupType: scope === 'chat' ? 'chat_config' : 'full_export',
      }),
    });
    const data = await res.json();
    if (res.ok) {
      onNotify('Backup snapshot created in PostgreSQL');
      void loadBackups();
    } else {
      onNotify(data.error || 'Backup failed', true);
    }
  }

  function downloadJson(b: { id: number; payload: Record<string, unknown> }) {
    const blob = new Blob([JSON.stringify(b.payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `afx-guard-backup-${b.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function downloadProjectZip() {
    try {
      const res = await authFetch('/api/project/download-zip');
      if (!res.ok) throw new Error('ZIP download failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'afx-guard-platform.zip';
      a.click();
      URL.revokeObjectURL(url);
      onNotify('Downloaded complete AFX GUARD project ZIP');
    } catch {
      onNotify('Failed to generate project ZIP', true);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Database &amp; Backup</h2>
          <p className="text-sm text-[#a1a1aa]">Export chat configurations, personal data, or download the full AFX GUARD source ZIP.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {selectedChatId && (
            <button type="button" onClick={() => createBackup('chat')} className="px-3.5 py-2 rounded-lg border border-[#27272a] bg-[#121215] hover:bg-[#18181b] text-xs font-medium text-white cursor-pointer">
              Backup Selected Chat
            </button>
          )}
          <button type="button" onClick={() => createBackup('full')} className="px-3.5 py-2 rounded-lg border border-[#27272a] bg-[#121215] hover:bg-[#18181b] text-xs font-medium text-white cursor-pointer">
            Export All My Data
          </button>
          <button type="button" onClick={downloadProjectZip} className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-xs font-medium text-white cursor-pointer flex items-center gap-1.5">
            <Download className="w-3.5 h-3.5" />
            Download Project ZIP
          </button>
        </div>
      </div>

      <div className="border border-[#27272a] bg-[#121215] rounded-xl divide-y divide-[#27272a]">
        <div className="px-5 py-3.5 text-sm font-semibold text-white">Stored Backup Snapshots ({backups.length})</div>
        {backups.length === 0 ? (
          <div className="p-5 text-sm text-[#a1a1aa]">No backup records yet.</div>
        ) : (
          backups.map((b) => (
            <div key={b.id} className="px-5 py-3.5 flex items-center justify-between text-xs">
              <div>
                <div className="font-mono text-white">{b.backupType} · {(b.sizeBytes / 1024).toFixed(1)} KB</div>
                <div className="text-[#a1a1aa]">{new Date(b.createdAt).toLocaleString()}</div>
              </div>
              <button type="button" onClick={() => downloadJson(b)} className="text-[#dc2626] hover:underline cursor-pointer">
                Download JSON
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/* 14. INTEGRATIONS */
export function IntegrationsPanel({ onNotify }: { onNotify: (m: string, err?: boolean) => void }) {
  const [envStatus, setEnvStatus] = useState<{
    telegramBot: string;
    telegramBotUsername: string | null;
    geminiAi: string;
    geminiTranslation: string;
    geminiTranslationEndpoint: string;
    geminiTranslationModel: string;
    webhookUrl: string | null;
  } | null>(null);
  const [alertUrl, setAlertUrl] = useState('');

  useEffect(() => {
    void loadIntegrations();
  }, []);

  async function loadIntegrations() {
    const res = await authFetch('/api/integrations');
    if (res.ok) setEnvStatus((await res.json()).environmentStatus);
  }

  async function saveAlertWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!alertUrl.trim()) return;
    const res = await authFetch('/api/integrations/webhook_alert', {
      method: 'PUT',
      body: JSON.stringify({
        displayName: 'Security Alert Webhook',
        status: 'configured',
        webhookEndpoint: alertUrl.trim(),
        configSummary: { host: new URL(alertUrl.trim()).hostname },
      }),
    });
    if (res.ok) {
      setAlertUrl('');
      onNotify('Encrypted webhook integration saved');
    } else {
      onNotify('Enter a valid HTTPS URL', true);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">Integrations &amp; Webhook Status</h2>
        <p className="text-sm text-[#a1a1aa]">Server environment capabilities and encrypted outbound alert integrations.</p>
      </div>

      {envStatus && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5">
            <div className="text-xs text-[#a1a1aa] mb-1">Telegram Bot API</div>
            <div className="text-sm font-mono text-white flex items-center gap-2">
              {envStatus.telegramBot === 'connected' ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertTriangle className="w-4 h-4 text-amber-400" />}
              {envStatus.telegramBot}
            </div>
            <div className="text-xs text-[#71717a] mt-1 font-mono">
              {envStatus.telegramBotUsername ? `@${envStatus.telegramBotUsername}` : 'Set TELEGRAM_BOT_TOKEN in server env'}
            </div>
          </div>

          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5">
            <div className="text-xs text-[#a1a1aa] mb-1">Google Gemini Translation &amp; AI</div>
            <div className="text-sm font-mono text-white flex items-center gap-2">
              {envStatus.geminiTranslation === 'ready' ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertTriangle className="w-4 h-4 text-amber-400" />}
              {envStatus.geminiTranslation} ({envStatus.geminiTranslationModel})
            </div>
            <div className="text-xs text-[#71717a] mt-1 font-mono break-all">
              {envStatus.geminiTranslationEndpoint} · TRANSLATION_PROVIDER_API_KEY
            </div>
          </div>

          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5">
            <div className="text-xs text-[#a1a1aa] mb-1">Telegram Webhook Endpoint</div>
            <div className="text-xs font-mono text-white break-all">{envStatus.webhookUrl || '/api/telegram/webhook'}</div>
            <div className="text-xs text-[#71717a] mt-1">Protected by X-Telegram-Bot-Api-Secret-Token</div>
          </div>
        </div>
      )}

      <form onSubmit={saveAlertWebhook} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-3 max-w-xl">
        <h3 className="text-sm font-semibold text-white">External Security Alert Webhook (AES-256 Encrypted)</h3>
        <div className="flex gap-2">
          <input type="url" value={alertUrl} onChange={(e) => setAlertUrl(e.target.value)} placeholder="https://hooks.example.com/alerts" className="flex-1 px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm font-mono text-white" />
          <button type="submit" className="px-4 py-2 rounded-lg bg-[#dc2626] text-xs font-medium text-white cursor-pointer">Save</button>
        </div>
      </form>
    </div>
  );
}

/* 15. SETTINGS & PRIVACY */
export function SettingsPanel({
  user,
  languages,
  onUserUpdated,
  onNotify,
}: {
  user: DbUser;
  languages: SupportedLanguage[];
  onUserUpdated: (u: DbUser) => void;
  onNotify: (m: string, err?: boolean) => void;
}) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [tgId, setTgId] = useState(user.telegramUserId || '');
  const [tgUser, setTgUser] = useState(user.telegramUsername || '');
  const [lang, setLang] = useState(user.preferredLanguage || 'en');

  async function savePrefs(e: React.FormEvent) {
    e.preventDefault();
    const res = await authFetch('/api/auth/preferences', {
      method: 'PUT',
      body: JSON.stringify({
        displayName,
        preferredLanguage: lang,
        telegramUserId: tgId || null,
        telegramUsername: tgUser || null,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      onUserUpdated(data.user);
      onNotify('Account preferences saved');
    } else {
      onNotify(data.error || 'Save failed', true);
    }
  }

  async function clearPersonalData() {
    const res = await authFetch('/api/privacy/personal-data', { method: 'DELETE' });
    if (res.ok) onNotify('Personal backups and Telegram account link cleared');
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">Account Settings &amp; Privacy</h2>
        <p className="text-sm text-[#a1a1aa]">Manage profile preferences, Telegram link, and data minimization controls.</p>
      </div>

      <form onSubmit={savePrefs} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-4 max-w-2xl">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-[#a1a1aa] mb-1">Display Name</label>
            <input type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white" />
          </div>
          <div>
            <label className="block text-xs text-[#a1a1aa] mb-1">Preferred Language</label>
            <select value={lang} onChange={(e) => setLang(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white">
              {languages.map((l) => (
                <option key={l.code} value={l.code}>{l.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-[#a1a1aa] mb-1">Linked Telegram User ID</label>
            <input type="text" value={tgId} onChange={(e) => setTgId(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm font-mono text-white" />
          </div>
          <div>
            <label className="block text-xs text-[#a1a1aa] mb-1">Telegram Username</label>
            <input type="text" value={tgUser} onChange={(e) => setTgUser(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm font-mono text-white" />
          </div>
        </div>
        <div className="flex items-center justify-between pt-2">
          <button type="submit" className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-sm font-medium text-white cursor-pointer">
            Save Preferences
          </button>
          <button type="button" onClick={clearPersonalData} className="text-xs text-red-300 hover:underline cursor-pointer">
            Delete Personal Data &amp; Backups
          </button>
        </div>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-xs text-[#a1a1aa]">
        <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-2">
          <h3 className="text-sm font-semibold text-white">Privacy Policy</h3>
          <p>AFX GUARD enforces strict per-chat data isolation. Group messages are inspected transiently for moderation and only flagged evidence excerpts are retained up to your configured retention window.</p>
          <p>Bot tokens and webhook secrets are stored in server environment variables and encrypted at rest where persisted. Owners can export or purge all stored chat data at any time.</p>
        </div>
        <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-2">
          <h3 className="text-sm font-semibold text-white">Terms of Service</h3>
          <p>Operators must hold legitimate administrator or owner authority for every registered Telegram group and channel and comply with official Telegram Bot API terms.</p>
          <p>AFX GUARD does not fabricate subscribers, views, or fake-account reactions. All automated actions respect Telegram rate limits and administrator permissions.</p>
        </div>
      </div>
    </div>
  );
}

/* 16. HELP & DOCUMENTATION */
export function HelpDocsPanel() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">Deployment Wizard, BotFather &amp; Reliability Guide</h2>
        <p className="text-sm text-[#a1a1aa]">
          Mobile-friendly GitHub + Vercel Serverless + PostgreSQL deployment steps and external service limit disclosures.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 text-sm text-[#d4d4d8]">
        <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-2.5">
          <h3 className="text-base font-semibold text-white">1. BotFather Setup (Android Telegram)</h3>
          <ol className="list-decimal list-inside space-y-1.5 text-xs">
            <li>Open <span className="font-mono text-white">@BotFather</span> and send <span className="font-mono text-white">/newbot</span>.</li>
            <li>Copy the generated Bot Token (format <span className="font-mono text-white">123456:ABC...</span>).</li>
            <li>Send <span className="font-mono text-white">/setprivacy</span> → Disable so group moderation can inspect messages.</li>
            <li>Send <span className="font-mono text-white">/setjoingroups</span> → Enable and add your bot as Admin in your groups/channels.</li>
            <li>Paste the token in AFX GUARD → <strong>Connect Bot</strong> (tokens are encrypted server-side with AES-256-GCM).</li>
          </ol>
        </div>

        <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-2.5">
          <h3 className="text-base font-semibold text-white">2. 8-Step Vercel + PostgreSQL Deployment</h3>
          <ol className="list-decimal list-inside space-y-1.5 text-xs">
            <li>Download source ZIP from <strong>Database &amp; Backup</strong> and push to GitHub.</li>
            <li>Create a PostgreSQL database (Supabase Free or Cloud SQL) and run <span className="font-mono text-white">npm run db:push</span>.</li>
            <li>Import the GitHub repo into Vercel (uses <span className="font-mono text-white">vercel.json</span> serverless routes).</li>
            <li>Set <span className="font-mono text-white">SQL_HOST</span>, <span className="font-mono text-white">SQL_USER</span>, <span className="font-mono text-white">SQL_PASSWORD</span>, <span className="font-mono text-white">SQL_DB_NAME</span>, <span className="font-mono text-white">ENCRYPTION_KEY</span>, <span className="font-mono text-white">APP_URL</span>, <span className="font-mono text-white">CRON_SECRET</span>, <span className="font-mono text-white">TRANSLATION_PROVIDER_API_KEY</span>, and <span className="font-mono text-white">TRANSLATION_PROVIDER_URL</span>.</li>
            <li>Deploy on Vercel to receive your HTTPS production domain.</li>
            <li>Sign in to AFX GUARD and open <strong>Connect Bot</strong>.</li>
            <li>Paste your Bot Token → click <strong>Connect Bot</strong> to register <span className="font-mono text-white">/api/telegram/webhook/:id</span>.</li>
            <li>Click <strong>Verify Connection</strong> and send <span className="font-mono text-white">/start</span> in Telegram to test delivery.</li>
          </ol>
        </div>
      </div>

      <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-2 text-xs text-[#a1a1aa]">
        <h3 className="text-base font-semibold text-white">External Free-Infrastructure Limits &amp; Event-Driven Recovery</h3>
        <p>
          • <strong>Webhook Persistence &amp; Idempotency:</strong> Every update is written to <span className="font-mono text-white">webhook_updates</span> and <span className="font-mono text-white">moderation_jobs</span> keyed by <span className="font-mono text-white">update_id</span> so duplicates never trigger double deletions or bans.
        </p>
        <p>
          • <strong>Vercel Hobby Limits:</strong> Serverless functions have a default 10s execution limit and Hobby Cron runs at daily cadence. Stale jobs (&gt;30s) automatically unlock on subsequent webhooks or via <span className="font-mono text-white">POST /api/queue/process</span>.
        </p>
        <p>
          • <strong>Database &amp; Telegram Limits:</strong> Supabase Free tier enforces connection limits and pauses after 7 days of inactivity; Telegram Bot API enforces per-chat and global rate limits. No free-tier setup guarantees 100% uptime.
        </p>
      </div>

      <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5">
        <h3 className="text-base font-semibold text-white mb-3">Telegram Bot Commands</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono">
          {['/start', '/help', '/dashboard', '/settings', '/language', '/translate', '/rules', '/stats', '/report', '/warn', '/mute', '/unmute', '/ban', '/unban', '/logs', '/backup'].map((cmd) => (
            <div key={cmd} className="p-2.5 rounded border border-[#27272a] bg-[#09090b] text-white">
              {cmd}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
