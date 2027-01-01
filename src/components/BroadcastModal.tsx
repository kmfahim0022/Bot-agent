import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Megaphone, Send, X } from 'lucide-react';
import { apiFetch } from '../lib/apiClient.ts';
import type { ConnectedBot, TelegramChat } from '../types/afx.ts';

interface BroadcastDeliveryResult {
  chatId: number;
  telegramChatId: string;
  title: string;
  status: 'sent' | 'failed' | 'skipped';
  telegramMessageId?: string;
  pinned?: boolean;
  error?: string;
}

interface BroadcastResponse {
  ok: boolean;
  totalTargets: number;
  sentCount: number;
  failedCount: number;
  results: BroadcastDeliveryResult[];
}

const QUICK_TEMPLATES: Array<{ label: string; text: string }> = [
  {
    label: 'Announcement',
    text: '<b>Important Announcement</b>\n\nPlease review the latest update from our community administration team.',
  },
  {
    label: 'Maintenance',
    text: '<b>Scheduled Maintenance Notice</b>\n\nAutomated moderation and bot services are undergoing brief maintenance. Normal operation will resume shortly.',
  },
  {
    label: 'Rules Reminder',
    text: '<b>Community Guidelines Reminder</b>\n\nPlease keep discussions respectful and avoid posting unauthorized external links.',
  },
];

export function BroadcastModal({
  open,
  onClose,
  chats,
  bots,
  selectedBotRecordId,
  onNotify,
  onBroadcastComplete,
}: {
  open: boolean;
  onClose: () => void;
  chats: TelegramChat[];
  bots: ConnectedBot[];
  selectedBotRecordId: number | null;
  onNotify: (msg: string, isError?: boolean) => void;
  onBroadcastComplete?: () => void;
}) {
  const [scopeCurrentBotOnly, setScopeCurrentBotOnly] = useState(Boolean(selectedBotRecordId));
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [message, setMessage] = useState('');
  const [parseMode, setParseMode] = useState<'HTML' | 'Markdown' | 'plain'>('HTML');
  const [pinMessage, setPinMessage] = useState(false);
  const [disableNotification, setDisableNotification] = useState(false);
  const [sending, setSending] = useState(false);
  const [report, setReport] = useState<BroadcastResponse | null>(null);

  const activeGroups = useMemo(() => {
    return chats.filter((c) => {
      if (c.status === 'disconnected') return false;
      if (c.chatType !== 'group' && c.chatType !== 'supergroup') return false;
      if (scopeCurrentBotOnly && selectedBotRecordId && c.botRecordId !== selectedBotRecordId) {
        return false;
      }
      return true;
    });
  }, [chats, scopeCurrentBotOnly, selectedBotRecordId]);

  useEffect(() => {
    if (open) {
      setScopeCurrentBotOnly(Boolean(selectedBotRecordId));
      setReport(null);
    }
  }, [open, selectedBotRecordId]);

  useEffect(() => {
    if (open) {
      setSelectedIds(activeGroups.map((g) => g.id));
    }
  }, [open, activeGroups]);

  if (!open) return null;

  const activeBotName = selectedBotRecordId
    ? bots.find((b) => b.id === selectedBotRecordId)?.botUsername
    : null;

  function toggleGroup(id: number) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  async function handleBroadcast(e: React.FormEvent) {
    e.preventDefault();
    if (!message.trim()) {
      onNotify('Enter an announcement message to broadcast.', true);
      return;
    }
    if (selectedIds.length === 0) {
      onNotify('Select at least one connected Telegram group.', true);
      return;
    }

    setSending(true);
    setReport(null);
    try {
      const res = await apiFetch('/api/broadcast/groups', {
        method: 'POST',
        body: JSON.stringify({
          message: message.trim(),
          parseMode,
          pinMessage,
          disableNotification,
          botRecordId: scopeCurrentBotOnly && selectedBotRecordId ? selectedBotRecordId : null,
          chatIds: selectedIds,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Broadcast failed');
      }
      setReport(data as BroadcastResponse);
      if (data.sentCount > 0 && data.failedCount === 0) {
        onNotify(`Broadcast delivered to all ${data.sentCount} connected Telegram groups`);
      } else if (data.sentCount > 0) {
        onNotify(`Broadcast delivered to ${data.sentCount} groups (${data.failedCount} failed)`, true);
      } else {
        onNotify(`Broadcast failed for all ${data.totalTargets} groups`, true);
      }
      onBroadcastComplete?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Broadcast request failed', true);
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Instant Group Broadcast"
    >
      <div className="w-full max-w-2xl border border-[#27272a] bg-[#121215] rounded-xl overflow-hidden shadow-2xl max-h-[90vh] flex flex-col">
        <div className="px-5 py-4 border-b border-[#27272a] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#dc2626]/15 border border-[#dc2626]/40 flex items-center justify-center shrink-0">
              <Megaphone className="w-4 h-4 text-[#dc2626]" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">Instant Group Broadcast</h2>
              <p className="text-xs text-[#a1a1aa]">
                Send an announcement immediately across {selectedIds.length} of {activeGroups.length} connected Telegram groups
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close broadcast dialog"
            className="p-1.5 rounded-lg text-[#a1a1aa] hover:text-white hover:bg-[#18181b] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleBroadcast} className="p-5 space-y-4 overflow-y-auto">
          {selectedBotRecordId && activeBotName && (
            <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-xs">
              <span className="text-[#a1a1aa]">
                Bot scope:{' '}
                <strong className="text-white font-mono">
                  {scopeCurrentBotOnly ? `@${activeBotName} groups only` : 'All connected bots'}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => setScopeCurrentBotOnly((prev) => !prev)}
                className="text-[#dc2626] hover:underline cursor-pointer"
              >
                {scopeCurrentBotOnly ? 'Include all bots' : `Filter to @${activeBotName}`}
              </button>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-medium text-[#d4d4d8]">
                Target Telegram Groups ({selectedIds.length} selected)
              </span>
              {activeGroups.length > 0 && (
                <div className="flex items-center gap-3 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSelectedIds(activeGroups.map((g) => g.id))}
                    className="text-[#a1a1aa] hover:text-white cursor-pointer"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="text-[#a1a1aa] hover:text-white cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>

            {activeGroups.length === 0 ? (
              <div className="p-3 rounded-lg border border-[#27272a] bg-[#09090b] text-xs text-[#a1a1aa]">
                No connected Telegram groups found. Register or add your bot to a Telegram group first.
              </div>
            ) : (
              <div className="max-h-32 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-lg border border-[#27272a] bg-[#09090b]">
                {activeGroups.map((group) => (
                  <label
                    key={group.id}
                    className="flex items-center gap-2 text-xs text-[#e4e4e7] px-2 py-1.5 rounded hover:bg-[#18181b] cursor-pointer min-w-0"
                  >
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(group.id)}
                      onChange={() => toggleGroup(group.id)}
                      className="accent-[#dc2626] shrink-0"
                    />
                    <span className="truncate">{group.title}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#d4d4d8]">Announcement Message</span>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => {
                      setParseMode('HTML');
                      setMessage(tpl.text);
                    }}
                    className="px-2 py-1 rounded border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] text-[11px] text-[#d4d4d8] cursor-pointer"
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              rows={5}
              required
              maxLength={4096}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Write the announcement to broadcast across all connected Telegram groups..."
              className="w-full px-3 py-2.5 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white placeholder-[#52525b] focus:outline-none focus:border-[#dc2626]"
            />
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-1.5 text-[#a1a1aa]">
                  Format
                  <select
                    value={parseMode}
                    onChange={(e) => setParseMode(e.target.value as 'HTML' | 'Markdown' | 'plain')}
                    className="px-2 py-1 rounded border border-[#27272a] bg-[#09090b] text-xs text-white"
                  >
                    <option value="HTML">HTML</option>
                    <option value="Markdown">Markdown</option>
                    <option value="plain">Plain Text</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-[#e4e4e7] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pinMessage}
                    onChange={(e) => setPinMessage(e.target.checked)}
                    className="accent-[#dc2626]"
                  />
                  Pin after sending
                </label>
                <label className="flex items-center gap-2 text-[#e4e4e7] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={disableNotification}
                    onChange={(e) => setDisableNotification(e.target.checked)}
                    className="accent-[#dc2626]"
                  />
                  Silent notification
                </label>
              </div>
              <span className="font-mono text-[#71717a]">{message.length} / 4096</span>
            </div>
          </div>

          {report && (
            <div className="border border-[#27272a] bg-[#09090b] rounded-lg p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-white">
                  Delivery Summary: {report.sentCount} sent, {report.failedCount} failed
                </span>
                <span className="font-mono text-[#a1a1aa]">{report.totalTargets} targeted</span>
              </div>
              <div className="max-h-36 overflow-y-auto divide-y divide-[#27272a] text-xs">
                {report.results.map((r) => (
                  <div key={r.chatId} className="py-1.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      {r.status === 'sent' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                      )}
                      <span className="text-white truncate">{r.title}</span>
                    </div>
                    <span className="font-mono text-[11px] text-[#a1a1aa] shrink-0">
                      {r.status === 'sent'
                        ? `msg #${r.telegramMessageId}${r.pinned ? ' · pinned' : ''}`
                        : r.error || r.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#27272a]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] text-xs font-medium text-[#d4d4d8] cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={sending || activeGroups.length === 0 || selectedIds.length === 0}
              className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-50 text-xs font-medium text-white cursor-pointer flex items-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              {sending ? 'Broadcasting...' : `Broadcast to ${selectedIds.length} Group${selectedIds.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
