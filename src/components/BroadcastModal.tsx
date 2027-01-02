import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, History, Link2, Megaphone, Plus, RotateCcw, Send, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/apiClient.ts';
import type { ConnectedBot, TelegramChat } from '../types/afx.ts';

interface BroadcastButton {
  text: string;
  url: string;
}

interface BroadcastDeliveryResult {
  chatId: number;
  telegramChatId: string;
  title: string;
  chatType?: string;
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

interface BroadcastHistoryItem {
  id: number;
  message: string;
  parseMode: 'HTML' | 'Markdown' | 'plain';
  buttons: BroadcastButton[];
  targetTypes: Array<'group' | 'supergroup' | 'channel'>;
  pinMessage: boolean;
  disableNotification: boolean;
  totalTargets: number;
  sentCount: number;
  failedCount: number;
  createdAt: string;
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
  const [tab, setTab] = useState<'compose' | 'history'>('compose');
  const [scopeCurrentBotOnly, setScopeCurrentBotOnly] = useState(Boolean(selectedBotRecordId));
  const [audienceMode, setAudienceMode] = useState<'groups' | 'channels' | 'all'>('groups');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [message, setMessage] = useState('');
  const [parseMode, setParseMode] = useState<'HTML' | 'Markdown' | 'plain'>('HTML');
  const [buttons, setButtons] = useState<BroadcastButton[]>([]);
  const [btnLabel, setBtnLabel] = useState('');
  const [btnUrl, setBtnUrl] = useState('');
  const [pinMessage, setPinMessage] = useState(false);
  const [disableNotification, setDisableNotification] = useState(false);
  const [sending, setSending] = useState(false);
  const [report, setReport] = useState<BroadcastResponse | null>(null);
  const [history, setHistory] = useState<BroadcastHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const targetTypes = useMemo<Array<'group' | 'supergroup' | 'channel'>>(() => {
    if (audienceMode === 'channels') return ['channel'];
    if (audienceMode === 'all') return ['group', 'supergroup', 'channel'];
    return ['group', 'supergroup'];
  }, [audienceMode]);

  const activeTargets = useMemo(() => {
    const allowed = new Set(targetTypes);
    return chats.filter((c) => {
      if (c.status === 'disconnected') return false;
      if (!allowed.has(c.chatType)) return false;
      if (scopeCurrentBotOnly && selectedBotRecordId && c.botRecordId !== selectedBotRecordId) {
        return false;
      }
      return true;
    });
  }, [chats, scopeCurrentBotOnly, selectedBotRecordId, targetTypes]);

  useEffect(() => {
    if (open) {
      setScopeCurrentBotOnly(Boolean(selectedBotRecordId));
      setReport(null);
      void loadHistory();
    }
  }, [open, selectedBotRecordId]);

  useEffect(() => {
    if (open) {
      setSelectedIds(activeTargets.map((g) => g.id));
    }
  }, [open, activeTargets]);

  async function loadHistory() {
    setLoadingHistory(true);
    try {
      const res = await apiFetch('/api/broadcast/history');
      if (res.ok) {
        setHistory((await res.json()).history || []);
      }
    } finally {
      setLoadingHistory(false);
    }
  }

  if (!open) return null;

  const activeBotName = selectedBotRecordId
    ? bots.find((b) => b.id === selectedBotRecordId)?.botUsername
    : null;

  function toggleTarget(id: number) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function addInlineButton() {
    const label = btnLabel.trim();
    const url = btnUrl.trim();
    if (!label || !url) return;
    if (!url.startsWith('https://') && !url.startsWith('http://')) {
      onNotify('Inline button URL must start with https:// or http://', true);
      return;
    }
    if (buttons.length >= 6) {
      onNotify('Maximum 6 inline URL buttons per broadcast.', true);
      return;
    }
    setButtons((prev) => [...prev, { text: label.slice(0, 64), url }]);
    setBtnLabel('');
    setBtnUrl('');
  }

  function reuseFromHistory(item: BroadcastHistoryItem) {
    setMessage(item.message);
    setParseMode(item.parseMode || 'HTML');
    setButtons(item.buttons || []);
    setPinMessage(item.pinMessage);
    setDisableNotification(item.disableNotification);
    const hasChannels = item.targetTypes.includes('channel');
    const hasGroups = item.targetTypes.includes('group') || item.targetTypes.includes('supergroup');
    setAudienceMode(hasChannels && hasGroups ? 'all' : hasChannels ? 'channels' : 'groups');
    setTab('compose');
    onNotify('Loaded saved broadcast into composer');
  }

  async function handleBroadcast(e: React.FormEvent) {
    e.preventDefault();
    if (!message.trim()) {
      onNotify('Enter an announcement message to broadcast.', true);
      return;
    }
    if (selectedIds.length === 0) {
      onNotify('Select at least one connected Telegram chat.', true);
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
          buttons,
          targetTypes,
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
      void loadHistory();
      if (data.sentCount > 0 && data.failedCount === 0) {
        onNotify(`Broadcast delivered to all ${data.sentCount} Telegram chats`);
      } else if (data.sentCount > 0) {
        onNotify(`Broadcast delivered to ${data.sentCount} chats (${data.failedCount} failed)`, true);
      } else {
        onNotify(`Broadcast failed for all ${data.totalTargets} targets`, true);
      }
      onBroadcastComplete?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Broadcast request failed', true);
    } finally {
      setSending(false);
    }
  }

  const groupTotal = chats.filter((c) => c.status !== 'disconnected' && c.chatType !== 'channel').length;
  const channelTotal = chats.filter((c) => c.status !== 'disconnected' && c.chatType === 'channel').length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Instant Broadcast"
    >
      <div className="w-full max-w-2xl border border-[#27272a] bg-[#121215] rounded-xl overflow-hidden shadow-2xl max-h-[92vh] flex flex-col">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#27272a] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#dc2626]/15 border border-[#dc2626]/40 flex items-center justify-center shrink-0">
              <Megaphone className="w-4 h-4 text-[#dc2626]" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-white truncate">Instant Broadcast &amp; Publishing</h2>
              <p className="text-xs text-[#a1a1aa] truncate">
                {selectedIds.length} of {activeTargets.length} connected chats selected
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close broadcast dialog"
            className="p-2 rounded-lg text-[#a1a1aa] hover:text-white hover:bg-[#18181b] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 sm:px-5 pt-3 border-b border-[#27272a] flex gap-2 bg-[#0d0d10]">
          <button
            type="button"
            onClick={() => setTab('compose')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
              tab === 'compose' ? 'border-[#dc2626] text-white' : 'border-transparent text-[#a1a1aa] hover:text-white'
            }`}
          >
            Compose &amp; Send
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
              tab === 'history' ? 'border-[#dc2626] text-white' : 'border-transparent text-[#a1a1aa] hover:text-white'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Saved History ({history.length})
          </button>
        </div>

        {tab === 'history' ? (
          <div className="p-4 sm:p-5 overflow-y-auto space-y-3">
            {loadingHistory ? (
              <div className="text-xs text-[#a1a1aa]">Loading saved broadcasts...</div>
            ) : history.length === 0 ? (
              <div className="p-6 border border-[#27272a] bg-[#09090b] rounded-lg text-center text-xs text-[#a1a1aa]">
                No saved broadcasts yet. Send an announcement to record its delivery history here.
              </div>
            ) : (
              history.map((item) => (
                <div key={item.id} className="border border-[#27272a] bg-[#09090b] rounded-lg p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="font-mono text-white">
                      Delivered {item.sentCount}/{item.totalTargets}
                      {item.buttons.length > 0 ? ` · ${item.buttons.length} URL buttons` : ''}
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] font-mono text-[#71717a]">
                        {new Date(item.createdAt).toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() => reuseFromHistory(item)}
                        className="flex items-center gap-1 px-2.5 py-1 rounded border border-[#27272a] bg-[#121215] hover:bg-[#18181b] text-xs text-white cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Reuse
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-[#d4d4d8] whitespace-pre-wrap line-clamp-3">{item.message}</p>
                </div>
              ))
            )}
          </div>
        ) : (
          <form onSubmit={handleBroadcast} className="p-4 sm:p-5 space-y-4 overflow-y-auto">
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg border border-[#27272a] bg-[#09090b] text-xs">
              <button
                type="button"
                onClick={() => setAudienceMode('groups')}
                className={`py-2 px-2 rounded-md font-medium cursor-pointer transition-colors ${
                  audienceMode === 'groups' ? 'bg-[#dc2626] text-white' : 'text-[#a1a1aa] hover:text-white'
                }`}
              >
                Groups ({groupTotal})
              </button>
              <button
                type="button"
                onClick={() => setAudienceMode('channels')}
                className={`py-2 px-2 rounded-md font-medium cursor-pointer transition-colors ${
                  audienceMode === 'channels' ? 'bg-[#dc2626] text-white' : 'text-[#a1a1aa] hover:text-white'
                }`}
              >
                Channels ({channelTotal})
              </button>
              <button
                type="button"
                onClick={() => setAudienceMode('all')}
                className={`py-2 px-2 rounded-md font-medium cursor-pointer transition-colors ${
                  audienceMode === 'all' ? 'bg-[#dc2626] text-white' : 'text-[#a1a1aa] hover:text-white'
                }`}
              >
                Both ({groupTotal + channelTotal})
              </button>
            </div>

            {selectedBotRecordId && activeBotName && (
              <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-xs">
                <span className="text-[#a1a1aa]">
                  Bot scope:{' '}
                  <strong className="text-white font-mono">
                    {scopeCurrentBotOnly ? `@${activeBotName} only` : 'All connected bots'}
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
                  Target Chats ({selectedIds.length} selected)
                </span>
                {activeTargets.length > 0 && (
                  <div className="flex items-center gap-3 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSelectedIds(activeTargets.map((g) => g.id))}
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

              {activeTargets.length === 0 ? (
                <div className="p-3 rounded-lg border border-[#27272a] bg-[#09090b] text-xs text-[#a1a1aa]">
                  No active Telegram chats match this filter. Register a group or channel first.
                </div>
              ) : (
                <div className="max-h-28 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2 rounded-lg border border-[#27272a] bg-[#09090b]">
                  {activeTargets.map((chatItem) => (
                    <label
                      key={chatItem.id}
                      className="flex items-center justify-between gap-2 text-xs text-[#e4e4e7] px-2 py-1.5 rounded hover:bg-[#18181b] cursor-pointer min-w-0"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(chatItem.id)}
                          onChange={() => toggleTarget(chatItem.id)}
                          className="accent-[#dc2626] shrink-0"
                        />
                        <span className="truncate">{chatItem.title}</span>
                      </span>
                      <span className="text-[10px] font-mono text-[#71717a] shrink-0">{chatItem.chatType}</span>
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
                rows={4}
                required
                maxLength={4096}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Write the announcement to publish immediately..."
                className="w-full px-3 py-2.5 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white placeholder-[#52525b] focus:outline-none focus:border-[#dc2626]"
              />
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-3 sm:gap-4">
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
                    Pin
                  </label>
                  <label className="flex items-center gap-2 text-[#e4e4e7] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={disableNotification}
                      onChange={(e) => setDisableNotification(e.target.checked)}
                      className="accent-[#dc2626]"
                    />
                    Silent
                  </label>
                </div>
                <span className="font-mono text-[#71717a]">{message.length} / 4096</span>
              </div>
            </div>

            {/* Inline URL Buttons */}
            <div className="border border-[#27272a] bg-[#09090b] rounded-lg p-3 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#d4d4d8] flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-[#dc2626]" />
                  Inline URL Buttons ({buttons.length}/6)
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_1.4fr_auto] gap-2">
                <input
                  type="text"
                  value={btnLabel}
                  onChange={(e) => setBtnLabel(e.target.value)}
                  placeholder="Button Label (e.g. Open Docs)"
                  className="px-2.5 py-2 rounded border border-[#27272a] bg-[#121215] text-xs text-white"
                />
                <input
                  type="url"
                  value={btnUrl}
                  onChange={(e) => setBtnUrl(e.target.value)}
                  placeholder="https://t.me/yourchannel"
                  className="px-2.5 py-2 rounded border border-[#27272a] bg-[#121215] text-xs font-mono text-white"
                />
                <button
                  type="button"
                  onClick={addInlineButton}
                  className="px-3 py-2 rounded border border-[#27272a] bg-[#18181b] hover:bg-[#27272a] text-xs font-medium text-white cursor-pointer flex items-center justify-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </div>
              {buttons.length > 0 && (
                <div className="space-y-1.5">
                  {buttons.map((b, idx) => (
                    <div key={`${b.url}-${idx}`} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border border-[#27272a] bg-[#121215] text-xs">
                      <span className="text-white truncate">
                        {b.text} <span className="text-[#71717a] font-mono">→ {b.url}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setButtons((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-[#a1a1aa] hover:text-red-400 cursor-pointer shrink-0"
                        aria-label={`Remove button ${b.text}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {report && (
              <div className="border border-[#27272a] bg-[#09090b] rounded-lg p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">
                    Delivery Summary: {report.sentCount} sent, {report.failedCount} failed
                  </span>
                  <span className="font-mono text-[#a1a1aa]">{report.totalTargets} targeted</span>
                </div>
                <div className="max-h-32 overflow-y-auto divide-y divide-[#27272a] text-xs">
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
                className="px-4 py-2.5 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] text-xs font-medium text-[#d4d4d8] cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={sending || activeTargets.length === 0 || selectedIds.length === 0}
                className="px-4 py-2.5 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-50 text-xs font-medium text-white cursor-pointer flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                {sending ? 'Broadcasting...' : `Send to ${selectedIds.length} Chat${selectedIds.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
