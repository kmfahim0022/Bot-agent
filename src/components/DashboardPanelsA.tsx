import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Languages,
  Megaphone,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Smile,
  Sparkles,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../lib/apiClient.ts';
import type {
  ChatSettingsItem,
  ModerationEventItem,
  ModerationRulesItem,
  OverviewData,
  ReactionSettingsItem,
  SupportedLanguage,
  TelegramChat,
  TranslationSettingsItem,
  TranslationUsageStats,
  TranslationVerificationResult,
  UserRestrictionItem,
} from '../types/afx.ts';

interface SharedProps {
  chats: TelegramChat[];
  selectedChatId: number | null;
  onSelectChat: (id: number) => void;
  onRefreshChats: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

function EmptyChatPrompt({ onGoToGroups }: { onGoToGroups: () => void }) {
  return (
    <div className="border border-[#27272a] bg-[#121215] rounded-xl p-8 text-center">
      <ShieldAlert className="w-8 h-8 text-[#dc2626] mx-auto mb-3" />
      <h3 className="text-base font-semibold text-white mb-1">No Telegram Chat Selected</h3>
      <p className="text-sm text-[#a1a1aa] max-w-md mx-auto mb-4">
        Register a Telegram group or channel in My Groups or My Channels, or add the public bot directly in Telegram to auto-initialize.
      </p>
      <button
        type="button"
        onClick={onGoToGroups}
        className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
      >
        Register First Chat
      </button>
    </div>
  );
}

/* 1. OVERVIEW */
export function OverviewPanel({
  overview,
  chats,
  selectedChat,
  onSelectChat,
  onNavigate,
  onRefresh,
  onOpenBroadcast,
  onNotify,
}: {
  overview: OverviewData | null;
  chats: TelegramChat[];
  selectedChat: TelegramChat | null;
  onSelectChat: (id: number) => void;
  onNavigate: (sec: 'connect-bot' | 'groups' | 'channels' | 'moderation' | 'security') => void;
  onRefresh: () => void;
  onOpenBroadcast: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}) {
  const [busyAction, setBusyAction] = useState<'sync' | 'queue' | null>(null);
  const kpis = overview?.kpis;
  const stats = [
    { label: 'Active Groups', value: kpis?.activeGroups ?? 0, sub: 'Monitored supergroups & groups' },
    { label: 'Active Channels', value: kpis?.activeChannels ?? 0, sub: 'Connected broadcast channels' },
    { label: 'Protected Members', value: kpis?.protectedMembers ?? 0, sub: 'Reported by Telegram API' },
    { label: 'Moderation Events', value: kpis?.moderationEvents ?? 0, sub: 'Warnings, mutes, bans & reviews' },
    { label: 'Connected Bots / Queue', value: kpis?.connectedBots ?? 0, sub: `${kpis?.pendingJobs ?? 0} pending/retrying jobs` },
    { label: 'Active Automations', value: kpis?.activeAutomations ?? 0, sub: 'Scheduled & recurring jobs' },
  ];

  async function runQuickSync() {
    if (!selectedChat) return;
    setBusyAction('sync');
    try {
      const res = await apiFetch(`/api/chats/${selectedChat.id}/sync`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        onNotify(`Synced ${selectedChat.title} with Telegram`);
        onRefresh();
      } else {
        onNotify(data.error || 'Sync failed', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Sync failed', true);
    } finally {
      setBusyAction(null);
    }
  }

  async function runQuickQueue() {
    setBusyAction('queue');
    try {
      const res = await apiFetch('/api/queue/process', { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        onNotify(`Queue run finished: ${data.completed ?? 0} completed, ${data.failed ?? 0} failed`);
        onRefresh();
      } else {
        onNotify(data.error || 'Queue processing failed', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Queue processing failed', true);
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Platform Overview</h2>
          <p className="text-sm text-[#a1a1aa]">
            Centralized command across all connected bots, groups, channels, and moderation queues.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onRefresh}
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-[#27272a] bg-[#121215] hover:bg-[#18181b] text-xs font-medium text-[#e4e4e7] cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => onNavigate('connect-bot')}
            className="flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#27272a] bg-[#121215] hover:bg-[#18181b] text-xs font-medium text-white cursor-pointer whitespace-nowrap"
          >
            Connect Bot
          </button>
          <button
            type="button"
            onClick={() => onNavigate('groups')}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-xs font-medium text-white cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Register Chat
          </button>
        </div>
      </div>

      {/* Mobile-First Quick Controls */}
      <div className="border border-[#27272a] bg-[#121215] rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-medium uppercase tracking-wider text-[#a1a1aa]">
            Quick Controls
          </div>
          {selectedChat && (
            <div className="text-xs text-[#71717a] truncate max-w-[200px] sm:max-w-xs">
              Active: <span className="text-[#e4e4e7]">{selectedChat.title}</span>
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <button
            type="button"
            onClick={onOpenBroadcast}
            className="flex items-center justify-center gap-2 px-3 py-3 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-white text-xs font-medium transition-colors cursor-pointer"
          >
            <Megaphone className="w-4 h-4 shrink-0" />
            <span>Broadcast</span>
          </button>
          <button
            type="button"
            disabled={!selectedChat || busyAction === 'sync'}
            onClick={() => void runQuickSync()}
            className="flex items-center justify-center gap-2 px-3 py-3 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 shrink-0 ${busyAction === 'sync' ? 'animate-spin' : ''}`} />
            <span>{busyAction === 'sync' ? 'Syncing...' : 'Sync Chat'}</span>
          </button>
          <button
            type="button"
            disabled={busyAction === 'queue'}
            onClick={() => void runQuickQueue()}
            className="flex items-center justify-center gap-2 px-3 py-3 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] disabled:opacity-50 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            <Zap className="w-4 h-4 shrink-0 text-amber-400" />
            <span>{busyAction === 'queue' ? 'Running...' : 'Process Queue'}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('moderation')}
            className="flex items-center justify-center gap-2 px-3 py-3 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] text-white text-xs font-medium transition-colors cursor-pointer"
          >
            <ShieldAlert className="w-4 h-4 shrink-0 text-[#dc2626]" />
            <span>Moderation</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {stats.map((s) => (
          <div key={s.label} className="border border-[#27272a] bg-[#121215] rounded-xl p-5">
            <div className="text-xs text-[#a1a1aa] mb-2">{s.label}</div>
            <div className="text-3xl font-semibold font-mono tabular-nums text-white mb-1">{s.value.toLocaleString()}</div>
            <div className="text-xs text-[#71717a]">{s.sub}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-[#27272a] bg-[#121215] rounded-xl">
          <div className="px-5 py-4 border-b border-[#27272a] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Registered Chats</h3>
            <span className="text-xs font-mono tabular-nums text-[#71717a]">{chats.length} total</span>
          </div>
          {chats.length === 0 ? (
            <div className="p-6 text-sm text-[#a1a1aa]">
              No chats connected yet. Register a group or channel to configure protection.
            </div>
          ) : (
            <div className="divide-y divide-[#27272a]">
              {chats.slice(0, 6).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    onSelectChat(c.id);
                    onNavigate(c.chatType === 'channel' ? 'channels' : 'groups');
                  }}
                  className="w-full px-5 py-3.5 flex items-center justify-between hover:bg-[#18181b] text-left transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate">{c.title}</div>
                    <div className="text-xs text-[#a1a1aa] font-mono tabular-nums">
                      {c.chatType} · {c.telegramChatId} · {c.botStatus}
                    </div>
                  </div>
                  <div className="text-xs font-mono tabular-nums text-[#d4d4d8] shrink-0 ml-4">
                    {c.memberCount !== null ? `${c.memberCount.toLocaleString()} members` : c.status}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="border border-[#27272a] bg-[#121215] rounded-xl">
          <div className="px-5 py-4 border-b border-[#27272a] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Recent Moderation &amp; Security</h3>
            <button
              type="button"
              onClick={() => onNavigate('moderation')}
              className="text-xs text-[#dc2626] hover:underline cursor-pointer"
            >
              Open Queue
            </button>
          </div>
          {(!overview?.recentEvents || overview.recentEvents.length === 0) &&
          (!overview?.recentSecurity || overview.recentSecurity.length === 0) ? (
            <div className="p-6 text-sm text-[#a1a1aa]">No recent moderation or security alerts recorded.</div>
          ) : (
            <div className="divide-y divide-[#27272a]">
              {overview?.recentEvents.slice(0, 5).map((ev) => (
                <div key={ev.id} className="px-5 py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-sm text-white truncate">{ev.reason}</div>
                    <div className="text-xs text-[#a1a1aa] font-mono tabular-nums">
                      {ev.action} · {ev.category} · user {ev.telegramUserId}
                    </div>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-[#71717a] shrink-0">
                    {new Date(ev.createdAt).toLocaleDateString()}
                  </span>
                </div>
              ))}
              {overview?.recentSecurity.slice(0, 3).map((se) => (
                <div key={`sec-${se.id}`} className="px-5 py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-sm text-amber-300 truncate">{se.description}</div>
                    <div className="text-xs text-[#a1a1aa] font-mono">
                      {se.eventType} · {se.severity}
                    </div>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-[#71717a] shrink-0">
                    {new Date(se.createdAt).toLocaleDateString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* 2. MY GROUPS & 3. MY CHANNELS */
export function ChatsManagementPanel({
  mode,
  chats,
  selectedChatId,
  activeBotRecordId,
  onSelectChat,
  onRefreshChats,
  onNotify,
}: SharedProps & { mode: 'group' | 'channel'; activeBotRecordId?: number | null }) {
  const [search, setSearch] = useState('');
  const [tgIdInput, setTgIdInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [registering, setRegistering] = useState(false);

  const [settings, setSettings] = useState<ChatSettingsItem | null>(null);
  const [notes, setNotes] = useState<Array<{ id: number; telegramUserId: string; note: string; createdAt: string }>>([]);
  const [noteUserId, setNoteUserId] = useState('');
  const [noteText, setNoteText] = useState('');

  // Polls (Groups)
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState('Yes\nNo');
  const [pollType, setPollType] = useState<'regular' | 'quiz'>('regular');

  // Channel Posts
  const [posts, setPosts] = useState<
    Array<{ id: number; title: string; content: string; status: string; scheduledFor: string | null; errorMessage: string | null }>
  >([]);
  const [postTitle, setPostTitle] = useState('');
  const [postContent, setPostContent] = useState('');
  const [postStatus, setPostStatus] = useState<'draft' | 'pending_approval' | 'scheduled' | 'publish_now'>('draft');
  const [postSchedule, setPostSchedule] = useState('');
  const [pinAfter, setPinAfter] = useState(false);
  const [crossIds, setCrossIds] = useState<number[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const filteredChats = chats
    .filter((c) => (mode === 'channel' ? c.chatType === 'channel' : c.chatType !== 'channel'))
    .filter(
      (c) =>
        !search.trim() ||
        c.title.toLowerCase().includes(search.toLowerCase()) ||
        c.telegramChatId.includes(search),
    );

  const activeChat = filteredChats.find((c) => c.id === selectedChatId) || filteredChats[0] || null;

  useEffect(() => {
    if (!activeChat) {
      setSettings(null);
      return;
    }
    if (activeChat.id !== selectedChatId) {
      onSelectChat(activeChat.id);
    }
    void loadChatDetails(activeChat.id);
  }, [activeChat?.id]);

  async function loadChatDetails(chatId: number) {
    try {
      const res = await apiFetch(`/api/chats/${chatId}`);
      if (res.ok) {
        const data = await res.json();
        setSettings(data.settings);
      }
      if (mode === 'group') {
        const nr = await apiFetch(`/api/chats/${chatId}/notes`);
        if (nr.ok) setNotes((await nr.json()).notes || []);
      } else {
        const ar = await apiFetch(`/api/chats/${chatId}/automation`);
        if (ar.ok) setPosts((await ar.json()).posts || []);
      }
    } catch {
      // handled cleanly
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    if (!tgIdInput.trim()) return;
    setRegistering(true);
    try {
      const res = await apiFetch('/api/chats/register', {
        method: 'POST',
        body: JSON.stringify({
          telegramChatId: tgIdInput.trim(),
          title: titleInput.trim() || undefined,
          chatType: mode === 'channel' ? 'channel' : 'supergroup',
          botRecordId: activeBotRecordId ?? undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Registration failed');
      setTgIdInput('');
      setTitleInput('');
      onNotify(`Registered ${data.chat.title}`);
      onRefreshChats();
      onSelectChat(data.chat.id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Registration failed', true);
    } finally {
      setRegistering(false);
    }
  }

  async function handleSaveSettings() {
    if (!activeChat || !settings) return;
    try {
      const res = await apiFetch(`/api/chats/${activeChat.id}/settings`, {
        method: 'PATCH',
        body: JSON.stringify({
          welcomeEnabled: settings.welcomeEnabled,
          welcomeMessage: settings.welcomeMessage,
          goodbyeEnabled: settings.goodbyeEnabled,
          goodbyeMessage: settings.goodbyeMessage,
          captchaEnabled: settings.captchaEnabled,
          joinRequestAutoApprove: settings.joinRequestAutoApprove,
          newMemberRestrictMinutes: settings.newMemberRestrictMinutes,
          rulesText: settings.rulesText,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');
      onNotify('Chat settings saved to PostgreSQL');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Save failed', true);
    }
  }

  async function handleSyncTelegram() {
    if (!activeChat) return;
    try {
      const res = await apiFetch(`/api/chats/${activeChat.id}/sync`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sync failed');
      onNotify(`Synced live Telegram metadata for ${data.chat.title}`);
      onRefreshChats();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Sync failed', true);
    }
  }

  async function handleDisconnect(purge: boolean) {
    if (!activeChat) return;
    try {
      const res = await apiFetch(`/api/chats/${activeChat.id}/disconnect`, {
        method: 'POST',
        body: JSON.stringify({ purge }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      setConfirmDelete(false);
      onNotify(purge ? 'Chat data permanently removed' : 'Chat disconnected');
      onRefreshChats();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Operation failed', true);
    }
  }

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!activeChat || !noteUserId.trim() || !noteText.trim()) return;
    try {
      const res = await apiFetch(`/api/chats/${activeChat.id}/notes`, {
        method: 'POST',
        body: JSON.stringify({ telegramUserId: noteUserId.trim(), note: noteText.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setNotes([data.note, ...notes]);
      setNoteUserId('');
      setNoteText('');
      onNotify('Member note saved');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save note', true);
    }
  }

  async function handleSendPoll(e: React.FormEvent) {
    e.preventDefault();
    if (!activeChat || !pollQuestion.trim()) return;
    const opts = pollOptions
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (opts.length < 2) {
      onNotify('Enter at least 2 poll options (one per line).', true);
      return;
    }
    try {
      const res = await apiFetch(`/api/chats/${activeChat.id}/polls`, {
        method: 'POST',
        body: JSON.stringify({ question: pollQuestion.trim(), options: opts, pollType }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setPollQuestion('');
      onNotify(data.dispatchedToTelegram ? 'Poll sent to Telegram group' : 'Poll saved in database (connect bot token to broadcast)');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create poll', true);
    }
  }

  async function handleCreatePost(e: React.FormEvent) {
    e.preventDefault();
    if (!activeChat || !postTitle.trim() || !postContent.trim()) return;
    try {
      const res = await apiFetch(`/api/chats/${activeChat.id}/posts`, {
        method: 'POST',
        body: JSON.stringify({
          title: postTitle.trim(),
          content: postContent.trim(),
          status: postStatus,
          scheduledFor: postSchedule || undefined,
          crossPublishChatIds: crossIds,
          pinAfterPublish: pinAfter,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setPosts([data.post, ...posts]);
      setPostTitle('');
      setPostContent('');
      onNotify(`Channel post saved (${data.post.status})`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create post', true);
    }
  }

  async function handlePublishPost(postId: number) {
    if (!activeChat) return;
    const res = await apiFetch(`/api/chats/${activeChat.id}/posts/${postId}/publish`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      setPosts(posts.map((p) => (p.id === postId ? data.post : p)));
      onNotify(data.outcome?.ok ? 'Published to Telegram channel' : data.outcome?.error || 'Queued', !data.outcome?.ok);
    }
  }

  async function handleDeletePost(postId: number) {
    if (!activeChat) return;
    const res = await apiFetch(`/api/chats/${activeChat.id}/posts/${postId}`, { method: 'DELETE' });
    if (res.ok) setPosts(posts.filter((p) => p.id !== postId));
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">
            {mode === 'channel' ? 'My Channels' : 'My Groups'}
          </h2>
          <p className="text-sm text-[#a1a1aa]">
            {mode === 'channel'
              ? 'Manage channels, scheduled posts, approval workflows, and cross-channel publishing.'
              : 'Configure group onboarding, rules, CAPTCHA verification, polls, and moderator notes.'}
          </p>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-[#71717a] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${mode}s...`}
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-[#27272a] bg-[#121215] text-sm text-white placeholder-[#71717a] focus:outline-none focus:border-[#dc2626]"
          />
        </div>
      </div>

      {/* Register Form */}
      <form onSubmit={handleRegister} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
        <div>
          <label className="block text-xs text-[#a1a1aa] mb-1.5">Telegram Chat ID or @username</label>
          <input
            type="text"
            required
            value={tgIdInput}
            onChange={(e) => setTgIdInput(e.target.value)}
            placeholder={mode === 'channel' ? '-1001234567890 or @mychannel' : '-1001234567890'}
            className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm font-mono text-white"
          />
        </div>
        <div className="md:col-span-2">
          <label className="block text-xs text-[#a1a1aa] mb-1.5">Display Title (auto-synced if bot is active)</label>
          <input
            type="text"
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            placeholder={mode === 'channel' ? 'AFX Announcements' : 'AFX Community Support'}
            className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
          />
        </div>
        <button
          type="submit"
          disabled={registering}
          className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-60 text-white text-sm font-medium cursor-pointer whitespace-nowrap"
        >
          {registering ? 'Registering...' : `Register ${mode === 'channel' ? 'Channel' : 'Group'}`}
        </button>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Chat List */}
        <div className="border border-[#27272a] bg-[#121215] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#27272a] text-xs font-medium text-[#a1a1aa]">
            Registered {mode === 'channel' ? 'Channels' : 'Groups'} ({filteredChats.length})
          </div>
          {filteredChats.length === 0 ? (
            <div className="p-6 text-sm text-[#a1a1aa]">No {mode}s registered yet.</div>
          ) : (
            <div className="divide-y divide-[#27272a]">
              {filteredChats.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onSelectChat(c.id)}
                  className={`w-full px-4 py-3.5 text-left transition-colors cursor-pointer ${
                    activeChat?.id === c.id ? 'bg-[#dc2626]/10' : 'hover:bg-[#18181b]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-white truncate">{c.title}</span>
                    <span className="text-xs font-mono text-[#a1a1aa] shrink-0">{c.status}</span>
                  </div>
                  <div className="text-xs font-mono tabular-nums text-[#71717a] mt-1">
                    {c.telegramChatId} · bot: {c.botStatus}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Active Chat Workspace */}
        <div className="lg:col-span-2 space-y-6">
          {!activeChat ? (
            <div className="border border-[#27272a] bg-[#121215] rounded-xl p-8 text-sm text-[#a1a1aa]">
              Select or register a {mode} to configure its settings.
            </div>
          ) : (
            <>
              <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#27272a]">
                  <div>
                    <h3 className="text-base font-semibold text-white">{activeChat.title}</h3>
                    <p className="text-xs font-mono tabular-nums text-[#a1a1aa]">
                      ID {activeChat.telegramChatId} · Bot {activeChat.botStatus} ·{' '}
                      {activeChat.memberCount !== null ? `${activeChat.memberCount} members` : 'Member count pending sync'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSyncTelegram}
                      className="px-3 py-1.5 rounded-lg border border-[#27272a] hover:bg-[#18181b] text-xs text-white cursor-pointer whitespace-nowrap"
                    >
                      Sync Telegram
                    </button>
                    {!confirmDelete ? (
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(true)}
                        className="px-3 py-1.5 rounded-lg border border-[#dc2626]/40 text-xs text-red-300 hover:bg-[#dc2626]/10 cursor-pointer whitespace-nowrap"
                      >
                        Disconnect
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleDisconnect(false)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#27272a] text-xs text-white cursor-pointer"
                        >
                          Disconnect Only
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDisconnect(true)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#dc2626] text-xs text-white cursor-pointer"
                        >
                          Purge Data
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Permission Matrix */}
                <div className="py-3 border-b border-[#27272a] flex flex-wrap gap-x-5 gap-y-1 text-xs text-[#a1a1aa]">
                  <span>
                    Delete Messages: <strong className="text-white">{activeChat.botPermissions['can_delete_messages'] ? 'Yes' : 'No'}</strong>
                  </span>
                  <span>
                    Restrict/Ban: <strong className="text-white">{activeChat.botPermissions['can_restrict_members'] ? 'Yes' : 'No'}</strong>
                  </span>
                  <span>
                    Pin Messages: <strong className="text-white">{activeChat.botPermissions['can_pin_messages'] ? 'Yes' : 'No'}</strong>
                  </span>
                  <span>
                    Post Messages: <strong className="text-white">{activeChat.botPermissions['can_post_messages'] ? 'Yes' : 'No'}</strong>
                  </span>
                </div>

                {mode === 'group' && settings && (
                  <div className="pt-4 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="flex items-center gap-2.5 text-sm text-[#e4e4e7]">
                        <input
                          type="checkbox"
                          checked={settings.welcomeEnabled}
                          onChange={(e) => setSettings({ ...settings, welcomeEnabled: e.target.checked })}
                          className="accent-[#dc2626]"
                        />
                        Welcome New Members
                      </label>
                      <label className="flex items-center gap-2.5 text-sm text-[#e4e4e7]">
                        <input
                          type="checkbox"
                          checked={settings.goodbyeEnabled}
                          onChange={(e) => setSettings({ ...settings, goodbyeEnabled: e.target.checked })}
                          className="accent-[#dc2626]"
                        />
                        Goodbye Message
                      </label>
                      <label className="flex items-center gap-2.5 text-sm text-[#e4e4e7]">
                        <input
                          type="checkbox"
                          checked={settings.captchaEnabled}
                          onChange={(e) => setSettings({ ...settings, captchaEnabled: e.target.checked })}
                          className="accent-[#dc2626]"
                        />
                        Button CAPTCHA Verification
                      </label>
                      <label className="flex items-center gap-2.5 text-sm text-[#e4e4e7]">
                        <input
                          type="checkbox"
                          checked={settings.joinRequestAutoApprove}
                          onChange={(e) => setSettings({ ...settings, joinRequestAutoApprove: e.target.checked })}
                          className="accent-[#dc2626]"
                        />
                        Auto-Approve Join Requests
                      </label>
                    </div>

                    <div>
                      <label className="block text-xs text-[#a1a1aa] mb-1">Welcome Message Template ({`{user}`}, {`{chat}`})</label>
                      <textarea
                        rows={2}
                        value={settings.welcomeMessage}
                        onChange={(e) => setSettings({ ...settings, welcomeMessage: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-xs text-[#a1a1aa] mb-1">Community Rules (/rules)</label>
                      <textarea
                        rows={3}
                        value={settings.rulesText}
                        onChange={(e) => setSettings({ ...settings, rulesText: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={handleSaveSettings}
                      className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-white text-sm font-medium cursor-pointer"
                    >
                      Save Group Settings
                    </button>
                  </div>
                )}
              </div>

              {mode === 'group' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {/* Polls / Quizzes */}
                  <form onSubmit={handleSendPoll} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-3">
                    <h4 className="text-sm font-semibold text-white">Send Poll or Quiz</h4>
                    <input
                      type="text"
                      value={pollQuestion}
                      onChange={(e) => setPollQuestion(e.target.value)}
                      placeholder="Poll question..."
                      className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
                    />
                    <textarea
                      rows={3}
                      value={pollOptions}
                      onChange={(e) => setPollOptions(e.target.value)}
                      placeholder="One option per line"
                      className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
                    />
                    <div className="flex items-center justify-between gap-3">
                      <select
                        value={pollType}
                        onChange={(e) => setPollType(e.target.value as 'regular' | 'quiz')}
                        className="px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-xs text-white"
                      >
                        <option value="regular">Standard Poll</option>
                        <option value="quiz">Quiz Mode</option>
                      </select>
                      <button type="submit" className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-xs font-medium text-white cursor-pointer">
                        Send Poll
                      </button>
                    </div>
                  </form>

                  {/* Member Notes */}
                  <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-3">
                    <h4 className="text-sm font-semibold text-white">Moderator Member Notes</h4>
                    <form onSubmit={handleAddNote} className="space-y-2">
                      <input
                        type="text"
                        value={noteUserId}
                        onChange={(e) => setNoteUserId(e.target.value)}
                        placeholder="Telegram User ID"
                        className="w-full px-3 py-1.5 rounded-lg border border-[#27272a] bg-[#09090b] text-xs font-mono text-white"
                      />
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={noteText}
                          onChange={(e) => setNoteText(e.target.value)}
                          placeholder="Internal moderator note..."
                          className="flex-1 px-3 py-1.5 rounded-lg border border-[#27272a] bg-[#09090b] text-xs text-white"
                        />
                        <button type="submit" className="px-3 py-1.5 rounded-lg bg-[#27272a] hover:bg-[#3f3f46] text-xs text-white cursor-pointer">
                          Add
                        </button>
                      </div>
                    </form>
                    <div className="max-h-36 overflow-y-auto divide-y divide-[#27272a]">
                      {notes.map((n) => (
                        <div key={n.id} className="py-2 text-xs">
                          <span className="font-mono text-[#dc2626]">{n.telegramUserId}</span> — <span className="text-[#d4d4d8]">{n.note}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                /* Channel Publisher */
                <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-4">
                  <h4 className="text-sm font-semibold text-white">Channel Post Composer &amp; Cross-Publishing</h4>
                  <form onSubmit={handleCreatePost} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="text"
                        required
                        value={postTitle}
                        onChange={(e) => setPostTitle(e.target.value)}
                        placeholder="Internal post title / template name"
                        className="px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
                      />
                      <select
                        value={postStatus}
                        onChange={(e) => setPostStatus(e.target.value as typeof postStatus)}
                        className="px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
                      >
                        <option value="draft">Save as Draft</option>
                        <option value="pending_approval">Submit for Approval</option>
                        <option value="scheduled">Schedule Post</option>
                        <option value="publish_now">Publish Immediately</option>
                      </select>
                    </div>
                    <textarea
                      rows={4}
                      required
                      value={postContent}
                      onChange={(e) => setPostContent(e.target.value)}
                      placeholder="Write HTML-formatted Telegram channel post..."
                      className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
                    />
                    <div className="flex flex-wrap items-center gap-4 text-xs text-[#d4d4d8]">
                      {postStatus === 'scheduled' && (
                        <input
                          type="datetime-local"
                          value={postSchedule}
                          onChange={(e) => setPostSchedule(e.target.value)}
                          className="px-2.5 py-1.5 rounded-lg border border-[#27272a] bg-[#09090b] text-white"
                        />
                      )}
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={pinAfter} onChange={(e) => setPinAfter(e.target.checked)} className="accent-[#dc2626]" />
                        Pin after publish
                      </label>
                      {chats.filter((c) => c.id !== activeChat.id).length > 0 && (
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[#a1a1aa]">Cross-publish:</span>
                          {chats
                            .filter((c) => c.id !== activeChat.id)
                            .map((other) => (
                              <label key={other.id} className="flex items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={crossIds.includes(other.id)}
                                  onChange={(e) =>
                                    setCrossIds(
                                      e.target.checked ? [...crossIds, other.id] : crossIds.filter((id) => id !== other.id),
                                    )
                                  }
                                  className="accent-[#dc2626]"
                                />
                                {other.title}
                              </label>
                            ))}
                        </div>
                      )}
                    </div>
                    <button type="submit" className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-sm font-medium text-white cursor-pointer">
                      Submit Post
                    </button>
                  </form>

                  <div className="border-t border-[#27272a] pt-4 divide-y divide-[#27272a]">
                    {posts.map((p) => (
                      <div key={p.id} className="py-3 flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-white truncate">{p.title}</div>
                          <div className="text-xs font-mono text-[#a1a1aa]">
                            status: {p.status} {p.errorMessage ? `· ${p.errorMessage}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {p.status !== 'published' && (
                            <button
                              type="button"
                              onClick={() => handlePublishPost(p.id)}
                              className="px-2.5 py-1 rounded bg-[#dc2626] text-xs text-white cursor-pointer"
                            >
                              Publish
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeletePost(p.id)}
                            className="p-1.5 rounded border border-[#27272a] text-[#a1a1aa] hover:text-white cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* 4. MODERATION PANEL */
export function ModerationPanel({
  selectedChatId,
  onNotify,
  onGoToGroups,
}: {
  selectedChatId: number | null;
  onNotify: (m: string, err?: boolean) => void;
  onGoToGroups: () => void;
}) {
  const [rules, setRules] = useState<ModerationRulesItem | null>(null);
  const [events, setEvents] = useState<ModerationEventItem[]>([]);
  const [restrictions, setRestrictions] = useState<UserRestrictionItem[]>([]);
  const [blocked, setBlocked] = useState<Array<{ id: number; domain: string }>>([]);
  const [allowed, setAllowed] = useState<Array<{ id: number; domain: string }>>([]);
  const [domainInput, setDomainInput] = useState('');
  const [domainType, setDomainType] = useState<'blocked' | 'allowed'>('blocked');
  const [blockedWordInput, setBlockedWordInput] = useState('');
  const [eventFilter, setEventFilter] = useState<'all' | 'pending_review'>('all');
  const [selectedEventIds, setSelectedEventIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [resolvingId, setResolvingId] = useState<number | null>(null);

  // Simulator & Manual Action
  const [simText, setSimText] = useState('');
  const [simResult, setSimResult] = useState<{ flagged: boolean; action: string; reason: string; category: string } | null>(null);
  const [targetUserId, setTargetUserId] = useState('');
  const [manualAction, setManualAction] = useState<'warn' | 'mute' | 'unmute' | 'ban' | 'unban'>('warn');
  const [manualReason, setManualReason] = useState('');
  const [durationMins, setDurationMins] = useState(60);

  useEffect(() => {
    if (selectedChatId) {
      setSelectedEventIds([]);
      void loadModeration();
    }
  }, [selectedChatId]);

  async function loadModeration() {
    if (!selectedChatId) return;
    const res = await apiFetch(`/api/chats/${selectedChatId}/moderation`);
    if (res.ok) {
      const data = await res.json();
      setRules(data.rules);
      setEvents(data.events || []);
      setRestrictions(data.restrictions || []);
      setBlocked(data.blockedDomains || []);
      setAllowed(data.allowedDomains || []);
      setBlockedWordInput((data.rules?.blockedWords || []).join(', '));
      setSelectedEventIds([]);
    }
  }

  if (!selectedChatId) return <EmptyChatPrompt onGoToGroups={onGoToGroups} />;

  async function saveRules() {
    if (!rules || !selectedChatId) return;
    const words = blockedWordInput
      .split(',')
      .map((w) => w.trim())
      .filter(Boolean);
    const res = await apiFetch(`/api/chats/${selectedChatId}/moderation/rules`, {
      method: 'PUT',
      body: JSON.stringify({ ...rules, blockedWords: words }),
    });
    if (res.ok) {
      onNotify('Moderation rules updated');
      void loadModeration();
    } else {
      const d = await res.json();
      onNotify(d.error || 'Failed to update rules', true);
    }
  }

  async function addDomain(e: React.FormEvent) {
    e.preventDefault();
    if (!domainInput.trim() || !selectedChatId) return;
    const res = await apiFetch(`/api/chats/${selectedChatId}/moderation/domains`, {
      method: 'POST',
      body: JSON.stringify({ listType: domainType, domain: domainInput.trim() }),
    });
    if (res.ok) {
      setDomainInput('');
      void loadModeration();
      onNotify(`Added domain to ${domainType} list`);
    }
  }

  async function removeDomain(listType: 'blocked' | 'allowed', id: number) {
    if (!selectedChatId) return;
    await apiFetch(`/api/chats/${selectedChatId}/moderation/domains/${listType}/${id}`, { method: 'DELETE' });
    void loadModeration();
  }

  async function runSimulator(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedChatId || !simText.trim()) return;
    const res = await apiFetch(`/api/chats/${selectedChatId}/moderation/test`, {
      method: 'POST',
      body: JSON.stringify({ text: simText }),
    });
    if (res.ok) setSimResult((await res.json()).verdict);
  }

  async function executeManualAction(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedChatId || !targetUserId.trim() || !manualReason.trim()) return;
    const res = await apiFetch(`/api/chats/${selectedChatId}/moderation/actions`, {
      method: 'POST',
      body: JSON.stringify({
        telegramUserId: targetUserId.trim(),
        action: manualAction,
        durationMinutes: durationMins,
        reason: manualReason.trim(),
      }),
    });
    const data = await res.json();
    if (res.ok) {
      onNotify(`Action ${manualAction} applied${data.telegramSynced ? ' & synced to Telegram' : ''}`);
      setTargetUserId('');
      setManualReason('');
      void loadModeration();
    } else {
      onNotify(data.error || 'Action failed', true);
    }
  }

  async function handleReview(eventId: number, decision: 'approved' | 'dismissed') {
    if (!selectedChatId) return;
    await apiFetch(`/api/chats/${selectedChatId}/moderation/events/${eventId}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    });
    void loadModeration();
    onNotify(`Moderation case ${decision}`);
  }

  async function handleBulkReview(decision: 'approved' | 'dismissed') {
    if (!selectedChatId || selectedEventIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch(`/api/chats/${selectedChatId}/moderation/events/bulk-review`, {
        method: 'POST',
        body: JSON.stringify({ eventIds: selectedEventIds, decision }),
      });
      const data = await res.json();
      if (res.ok) {
        onNotify(`Marked ${data.updatedCount ?? selectedEventIds.length} case(s) as ${decision}`);
        void loadModeration();
      } else {
        onNotify(data.error || 'Bulk review failed', true);
      }
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleResolveRestriction(
    restrictionId: number,
    decision: 'lift' | 'approve_appeal' | 'reject_appeal',
  ) {
    if (!selectedChatId) return;
    setResolvingId(restrictionId);
    try {
      const res = await apiFetch(
        `/api/chats/${selectedChatId}/moderation/restrictions/${restrictionId}/resolve`,
        {
          method: 'POST',
          body: JSON.stringify({ decision }),
        },
      );
      const data = await res.json();
      if (res.ok) {
        onNotify(
          decision === 'reject_appeal'
            ? 'Appeal rejected; restriction remains active'
            : `Restriction lifted${data.telegramSynced ? ' & synced to Telegram' : ''}`,
        );
        void loadModeration();
      } else {
        onNotify(data.error || 'Failed to update restriction', true);
      }
    } finally {
      setResolvingId(null);
    }
  }

  const pendingEvents = events.filter((ev) => ev.reviewStatus === 'pending_review');
  const visibleEvents = eventFilter === 'pending_review' ? pendingEvents : events;
  const pendingAppealsCount = restrictions.filter((r) => r.appealStatus === 'pending').length;
  const allVisiblePendingSelected =
    pendingEvents.length > 0 && pendingEvents.every((ev) => selectedEventIds.includes(ev.id));

  function toggleEventSelection(id: number) {
    setSelectedEventIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleSelectAllPending() {
    if (allVisiblePendingSelected) {
      setSelectedEventIds([]);
    } else {
      setSelectedEventIds(pendingEvents.map((ev) => ev.id));
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Moderation Engine</h2>
          <p className="text-sm text-[#a1a1aa]">
            Anti-spam, flood thresholds, link protection, domain lists, and violence human-review queue.
          </p>
        </div>
        <button
          type="button"
          onClick={saveRules}
          className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-sm font-medium text-white cursor-pointer"
        >
          Save Moderation Policy
        </button>
      </div>

      {rules && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-semibold text-white">Anti-Spam &amp; Flood</h3>
            <label className="flex items-center gap-2 text-sm text-[#e4e4e7]">
              <input
                type="checkbox"
                checked={rules.antiSpamEnabled}
                onChange={(e) => setRules({ ...rules, antiSpamEnabled: e.target.checked })}
                className="accent-[#dc2626]"
              />
              Enable Anti-Spam &amp; Flood Control
            </label>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-[#a1a1aa] block mb-1">Max Msgs / Window</span>
                <input
                  type="number"
                  value={rules.floodMaxMessages}
                  onChange={(e) => setRules({ ...rules, floodMaxMessages: Number(e.target.value) })}
                  className="w-full px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] font-mono text-white"
                />
              </div>
              <div>
                <span className="text-[#a1a1aa] block mb-1">Flood Window (sec)</span>
                <input
                  type="number"
                  value={rules.floodWindowSec}
                  onChange={(e) => setRules({ ...rules, floodWindowSec: Number(e.target.value) })}
                  className="w-full px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] font-mono text-white"
                />
              </div>
              <div>
                <span className="text-[#a1a1aa] block mb-1">Warns before Mute</span>
                <input
                  type="number"
                  value={rules.warnThresholdForMute}
                  onChange={(e) => setRules({ ...rules, warnThresholdForMute: Number(e.target.value) })}
                  className="w-full px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] font-mono text-white"
                />
              </div>
              <div>
                <span className="text-[#a1a1aa] block mb-1">Warns before Ban</span>
                <input
                  type="number"
                  value={rules.warnThresholdForBan}
                  onChange={(e) => setRules({ ...rules, warnThresholdForBan: Number(e.target.value) })}
                  className="w-full px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] font-mono text-white"
                />
              </div>
            </div>
            <div>
              <span className="text-xs text-[#a1a1aa] block mb-1">Blocked Words (comma-separated)</span>
              <input
                type="text"
                value={blockedWordInput}
                onChange={(e) => setBlockedWordInput(e.target.value)}
                placeholder="scam, airdrop, giveaway"
                className="w-full px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] text-xs text-white"
              />
            </div>
          </div>

          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-semibold text-white">Link &amp; Threat Protection</h3>
            <label className="flex items-center gap-2 text-sm text-[#e4e4e7]">
              <input
                type="checkbox"
                checked={rules.linkProtectionEnabled}
                onChange={(e) => setRules({ ...rules, linkProtectionEnabled: e.target.checked })}
                className="accent-[#dc2626]"
              />
              Delete Unauthorized Links &amp; Entities
            </label>
            <label className="flex items-center gap-2 text-sm text-[#e4e4e7]">
              <input
                type="checkbox"
                checked={rules.allowAdminLinks}
                onChange={(e) => setRules({ ...rules, allowAdminLinks: e.target.checked })}
                className="accent-[#dc2626]"
              />
              Allow Approved Admin Links
            </label>
            <label className="flex items-center gap-2 text-sm text-[#e4e4e7]">
              <input
                type="checkbox"
                checked={rules.blockShorteners}
                onChange={(e) => setRules({ ...rules, blockShorteners: e.target.checked })}
                className="accent-[#dc2626]"
              />
              Block URL Shorteners (bit.ly, t.co...)
            </label>
            <label className="flex items-center gap-2 text-sm text-[#e4e4e7]">
              <input
                type="checkbox"
                checked={rules.violenceFilterEnabled}
                onChange={(e) => setRules({ ...rules, violenceFilterEnabled: e.target.checked })}
                className="accent-[#dc2626]"
              />
              Violence &amp; Credible Threat Filter
            </label>
            <label className="flex items-center gap-2 text-sm text-[#e4e4e7]">
              <input
                type="checkbox"
                checked={rules.requireHumanReviewForViolence}
                onChange={(e) => setRules({ ...rules, requireHumanReviewForViolence: e.target.checked })}
                className="accent-[#dc2626]"
              />
              Route Uncertain Threats to Human Review
            </label>
          </div>

          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-semibold text-white">Domain Whitelist &amp; Blacklist</h3>
            <form onSubmit={addDomain} className="flex gap-2">
              <select
                value={domainType}
                onChange={(e) => setDomainType(e.target.value as 'blocked' | 'allowed')}
                className="px-2 py-1.5 rounded border border-[#27272a] bg-[#09090b] text-xs text-white"
              >
                <option value="blocked">Block</option>
                <option value="allowed">Allow</option>
              </select>
              <input
                type="text"
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                placeholder="example.com"
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] text-xs font-mono text-white"
              />
              <button type="submit" className="px-3 py-1.5 rounded bg-[#27272a] text-xs text-white cursor-pointer">
                Add
              </button>
            </form>
            <div className="text-xs space-y-2 max-h-40 overflow-y-auto">
              {blocked.map((d) => (
                <div key={`b-${d.id}`} className="flex items-center justify-between text-red-300 font-mono">
                  <span>BLOCK: {d.domain}</span>
                  <button type="button" onClick={() => removeDomain('blocked', d.id)} className="text-[#71717a] hover:text-white cursor-pointer">
                    Remove
                  </button>
                </div>
              ))}
              {allowed.map((d) => (
                <div key={`a-${d.id}`} className="flex items-center justify-between text-emerald-300 font-mono">
                  <span>ALLOW: {d.domain}</span>
                  <button type="button" onClick={() => removeDomain('allowed', d.id)} className="text-[#71717a] hover:text-white cursor-pointer">
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form onSubmit={runSimulator} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">Rule Evaluation Tester</h3>
          <textarea
            rows={2}
            value={simText}
            onChange={(e) => setSimText(e.target.value)}
            placeholder="Test a message (e.g. 'Check out bit.ly/promo' or news headline)..."
            className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
          />
          <div className="flex items-center justify-between">
            <button type="submit" className="px-3.5 py-1.5 rounded-lg bg-[#27272a] hover:bg-[#3f3f46] text-xs text-white cursor-pointer">
              Test Rules
            </button>
            {simResult && (
              <span className={`text-xs font-mono ${simResult.flagged ? 'text-[#dc2626]' : 'text-emerald-400'}`}>
                {simResult.action} · {simResult.reason}
              </span>
            )}
          </div>
        </form>

        <form onSubmit={executeManualAction} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">Manual Moderator Enforcement</h3>
          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              required
              value={targetUserId}
              onChange={(e) => setTargetUserId(e.target.value)}
              placeholder="Telegram User ID"
              className="px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] text-xs font-mono text-white"
            />
            <select
              value={manualAction}
              onChange={(e) => setManualAction(e.target.value as typeof manualAction)}
              className="px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] text-xs text-white"
            >
              <option value="warn">Warn</option>
              <option value="mute">Mute</option>
              <option value="unmute">Unmute</option>
              <option value="ban">Ban</option>
              <option value="unban">Unban</option>
            </select>
            <input
              type="number"
              value={durationMins}
              onChange={(e) => setDurationMins(Number(e.target.value))}
              placeholder="Mins"
              className="px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] text-xs font-mono text-white"
            />
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              required
              value={manualReason}
              onChange={(e) => setManualReason(e.target.value)}
              placeholder="Reason for moderation action..."
              className="flex-1 px-2.5 py-1.5 rounded border border-[#27272a] bg-[#09090b] text-xs text-white"
            />
            <button type="submit" className="px-4 py-1.5 rounded bg-[#dc2626] hover:bg-[#b91c1c] text-xs font-medium text-white cursor-pointer">
              Apply
            </button>
          </div>
        </form>
      </div>

      {/* Active Mutes, Bans & Member Appeals */}
      <div className="border border-[#27272a] bg-[#121215] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#27272a] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Active Mutes, Bans &amp; Appeals ({restrictions.length})
            </h3>
            <p className="text-xs text-[#71717a]">
              {pendingAppealsCount} pending appeal{pendingAppealsCount === 1 ? '' : 's'} · One-tap unmute, unban, or appeal review
            </p>
          </div>
        </div>
        {restrictions.length === 0 ? (
          <div className="p-6 text-sm text-[#a1a1aa]">
            No active mutes, bans, or member appeals in this chat right now.
          </div>
        ) : (
          <div className="divide-y divide-[#27272a]">
            {restrictions.map((r) => (
              <div
                key={r.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#18181b]"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono font-medium text-white">
                      {r.telegramUsername ? `@${r.telegramUsername}` : `User ${r.telegramUserId}`}
                    </span>
                    <span className="font-mono text-[#71717a]">#{r.telegramUserId}</span>
                    <span
                      className={`font-mono uppercase px-1.5 py-0.5 rounded border ${
                        r.restrictionType === 'ban'
                          ? 'border-[#dc2626]/40 bg-[#dc2626]/10 text-red-300'
                          : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      }`}
                    >
                      {r.restrictionType}
                    </span>
                    <span className="text-[#a1a1aa] font-mono">
                      {r.isPermanent
                        ? 'Permanent'
                        : r.expiresAt
                          ? `Until ${new Date(r.expiresAt).toLocaleString()}`
                          : 'Temporary'}
                    </span>
                    {r.appealStatus !== 'none' && (
                      <span
                        className={`font-mono px-1.5 py-0.5 rounded border ${
                          r.appealStatus === 'pending'
                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                            : 'border-[#27272a] bg-[#09090b] text-[#a1a1aa]'
                        }`}
                      >
                        Appeal: {r.appealStatus}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[#d4d4d8]">{r.reason}</div>
                  {r.appealText && (
                    <div className="text-xs text-amber-200 bg-[#09090b] border border-[#27272a] rounded px-2.5 py-1.5 mt-1">
                      Appeal message: {r.appealText}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {r.appealStatus === 'pending' && (
                    <>
                      <button
                        type="button"
                        disabled={resolvingId === r.id}
                        onClick={() => void handleResolveRestriction(r.id, 'approve_appeal')}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/30 text-emerald-300 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        Approve Appeal
                      </button>
                      <button
                        type="button"
                        disabled={resolvingId === r.id}
                        onClick={() => void handleResolveRestriction(r.id, 'reject_appeal')}
                        className="px-3 py-1.5 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] text-[#a1a1aa] text-xs cursor-pointer disabled:opacity-50"
                      >
                        Reject Appeal
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={resolvingId === r.id}
                    onClick={() => void handleResolveRestriction(r.id, 'lift')}
                    className="px-3 py-1.5 rounded-lg border border-[#27272a] bg-[#09090b] hover:bg-[#18181b] text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    {resolvingId === r.id
                      ? 'Updating...'
                      : r.restrictionType === 'ban'
                        ? 'Unban'
                        : 'Unmute'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Review Queue & Event History */}
      <div className="border border-[#27272a] bg-[#121215] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#27272a] flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm font-semibold text-white">
            Moderation Events &amp; Human Review Queue ({visibleEvents.length})
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setEventFilter('all')}
              className={`px-2.5 py-1 rounded text-xs cursor-pointer border ${
                eventFilter === 'all'
                  ? 'border-[#dc2626] bg-[#dc2626]/15 text-white'
                  : 'border-[#27272a] bg-[#09090b] text-[#a1a1aa]'
              }`}
            >
              All ({events.length})
            </button>
            <button
              type="button"
              onClick={() => setEventFilter('pending_review')}
              className={`px-2.5 py-1 rounded text-xs cursor-pointer border ${
                eventFilter === 'pending_review'
                  ? 'border-[#dc2626] bg-[#dc2626]/15 text-white'
                  : 'border-[#27272a] bg-[#09090b] text-[#a1a1aa]'
              }`}
            >
              Pending Review ({pendingEvents.length})
            </button>
          </div>
        </div>

        {selectedEventIds.length > 0 && (
          <div className="px-5 py-2.5 border-b border-[#27272a] bg-[#18181b] flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-white font-mono">
              {selectedEventIds.length} pending case(s) selected
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void handleBulkReview('approved')}
                className="px-3 py-1.5 rounded bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                Approve Selected
              </button>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void handleBulkReview('dismissed')}
                className="px-3 py-1.5 rounded border border-[#27272a] bg-[#09090b] text-[#d4d4d8] text-xs cursor-pointer disabled:opacity-50"
              >
                Dismiss Selected
              </button>
              <button
                type="button"
                onClick={() => setSelectedEventIds([])}
                className="px-2 py-1 text-xs text-[#71717a] hover:text-white cursor-pointer"
              >
                Clear
              </button>
            </div>
          </div>
        )}

        {visibleEvents.length === 0 ? (
          <div className="p-6 text-sm text-[#a1a1aa]">
            {eventFilter === 'pending_review'
              ? 'No pending AI or human-review moderation cases.'
              : 'No moderation events recorded for this chat yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#27272a] text-[#a1a1aa]">
                <tr>
                  <th className="py-3 px-4 w-8">
                    <input
                      type="checkbox"
                      aria-label="Select all pending review cases"
                      disabled={pendingEvents.length === 0}
                      checked={allVisiblePendingSelected}
                      onChange={toggleSelectAllPending}
                      className="accent-[#dc2626]"
                    />
                  </th>
                  <th className="py-3 px-4 font-medium">User</th>
                  <th className="py-3 px-4 font-medium">Action / Category</th>
                  <th className="py-3 px-4 font-medium">Reason &amp; Evidence</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Review</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#27272a]">
                {visibleEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-[#18181b]">
                    <td className="py-3 px-4">
                      {ev.reviewStatus === 'pending_review' && (
                        <input
                          type="checkbox"
                          aria-label={`Select moderation event ${ev.id}`}
                          checked={selectedEventIds.includes(ev.id)}
                          onChange={() => toggleEventSelection(ev.id)}
                          className="accent-[#dc2626]"
                        />
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-white">{ev.telegramUserId}</td>
                    <td className="py-3 px-4 font-mono text-[#d4d4d8]">
                      {ev.action} · {ev.category}
                    </td>
                    <td className="py-3 px-4 text-[#d4d4d8] max-w-md">
                      <div>{ev.reason}</div>
                      {ev.evidenceExcerpt && <div className="text-[#71717a] truncate mt-0.5">{ev.evidenceExcerpt}</div>}
                    </td>
                    <td className="py-3 px-4 font-mono text-[#a1a1aa]">{ev.reviewStatus}</td>
                    <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                      {ev.reviewStatus === 'pending_review' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleReview(ev.id, 'approved')}
                            className="text-emerald-400 hover:underline cursor-pointer"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReview(ev.id, 'dismissed')}
                            className="text-[#a1a1aa] hover:underline cursor-pointer"
                          >
                            Dismiss
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* 5. TRANSLATION PANEL */
export function TranslationPanel({
  selectedChatId,
  onNotify,
  onGoToGroups,
}: {
  selectedChatId: number | null;
  onNotify: (m: string, err?: boolean) => void;
  onGoToGroups: () => void;
}) {
  const [settings, setSettings] = useState<TranslationSettingsItem | null>(null);
  const [languages, setLanguages] = useState<SupportedLanguage[]>([]);
  const [providerStatus, setProviderStatus] = useState<{
    gemini?: string;
    endpoint?: string;
    model?: string;
    keySource?: string;
    endpointError?: string;
  }>({});
  const [usageStats, setUsageStats] = useState<TranslationUsageStats | null>(null);
  const [history, setHistory] = useState<
    Array<{ id: number; sourceLanguage: string; targetLanguage: string; sourceText: string; translatedText: string; cachedHit: boolean; createdAt: string }>
  >([]);
  const [customTargetMode, setCustomTargetMode] = useState(false);
  const [testTargetLang, setTestTargetLang] = useState('');
  const [sampleText, setSampleText] = useState('');
  const [sampleOutput, setSampleOutput] = useState('');
  const [translating, setTranslating] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verification, setVerification] = useState<TranslationVerificationResult | null>(null);

  useEffect(() => {
    if (selectedChatId) void loadTranslation();
  }, [selectedChatId]);

  async function loadTranslation() {
    if (!selectedChatId) return;
    const res = await apiFetch(`/api/chats/${selectedChatId}/translation`);
    if (res.ok) {
      const data = await res.json();
      const loadedLangs: SupportedLanguage[] = data.supportedLanguages || [];
      setSettings(data.settings);
      setLanguages(loadedLangs);
      setProviderStatus(data.providerStatus || {});
      setUsageStats(data.usageStats || null);
      setHistory(data.history || []);
      if (data.settings?.targetLanguage) {
        const isPreset = loadedLangs.some((l) => l.code === data.settings.targetLanguage);
        setCustomTargetMode(!isPreset);
      }
    }
  }

  if (!selectedChatId) return <EmptyChatPrompt onGoToGroups={onGoToGroups} />;

  async function saveSettings() {
    if (!selectedChatId || !settings) return;
    const res = await apiFetch(`/api/chats/${selectedChatId}/translation/settings`, {
      method: 'PUT',
      body: JSON.stringify({ ...settings, provider: 'gemini' }),
    });
    const data = await res.json();
    if (res.ok) {
      if (data.settings) setSettings(data.settings);
      onNotify('Google Gemini translation configuration saved');
    } else {
      onNotify(data.error || 'Failed to update translation settings', true);
    }
  }

  async function verifyGeminiIntegration() {
    setVerifying(true);
    try {
      const res = await apiFetch('/api/translation/verify', { method: 'POST' });
      const data = await res.json();
      const result: TranslationVerificationResult | undefined = data.verification;
      if (result) {
        setVerification(result);
        if (result.ok) {
          onNotify(`Google Gemini translation verified (${result.latencyMs}ms)`);
        } else {
          onNotify(result.error || 'Gemini verification failed', true);
        }
      } else {
        onNotify(data.error || 'Verification failed', true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Verification request failed', true);
    } finally {
      setVerifying(false);
    }
  }

  async function runTranslate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedChatId || !sampleText.trim()) return;
    setTranslating(true);
    try {
      const res = await apiFetch(`/api/chats/${selectedChatId}/translation/translate`, {
        method: 'POST',
        body: JSON.stringify({
          text: sampleText,
          ...(testTargetLang.trim() ? { targetLanguage: testTargetLang.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Translation failed');
      setSampleOutput(data.result.formattedOutput);
      void loadTranslation();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Translation failed', true);
    } finally {
      setTranslating(false);
    }
  }

  const isPresetSelected = Boolean(settings && languages.some((l) => l.code === settings.targetLanguage));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Google Gemini Translation Engine</h2>
          <p className="text-sm text-[#a1a1aa]">
            Official Google Gemini API ({providerStatus.model || 'gemini-helium'}) · Status:{' '}
            <span className={providerStatus.gemini === 'ready' ? 'text-emerald-400 font-mono' : 'text-amber-400 font-mono'}>
              {providerStatus.gemini || 'checking'}
            </span>
            {providerStatus.endpoint ? ` · Endpoint: ${providerStatus.endpoint}` : ''}
          </p>
          {providerStatus.endpointError && (
            <p className="text-xs text-red-400 mt-1">{providerStatus.endpointError}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={verifyGeminiIntegration}
            disabled={verifying}
            className="px-3.5 py-2 rounded-lg border border-[#27272a] bg-[#121215] hover:bg-[#18181b] text-sm font-medium text-white cursor-pointer flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${verifying ? 'animate-spin' : ''}`} />
            {verifying ? 'Verifying...' : 'Verify Gemini API'}
          </button>
          <button type="button" onClick={saveSettings} className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-sm font-medium text-white cursor-pointer">
            Save Translation Config
          </button>
        </div>
      </div>

      {verification && (
        <div
          className={`border rounded-xl p-4 text-xs flex flex-wrap items-center justify-between gap-3 ${
            verification.ok ? 'border-emerald-800/60 bg-emerald-950/30 text-emerald-200' : 'border-red-800/60 bg-red-950/30 text-red-200'
          }`}
        >
          <div className="space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              {verification.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertTriangle className="w-4 h-4 text-red-400" />}
              {verification.ok
                ? `Gemini API Verified (${verification.latencyMs}ms · key source: ${verification.keySource})`
                : `Gemini API Verification Failed (${verification.errorCode || 'ERROR'})`}
            </div>
            <div className="font-mono opacity-90">
              {verification.ok
                ? `Detected: ${verification.detectedLanguage || 'auto'} · Sample: ${verification.sampleTranslatedText}`
                : verification.error}
            </div>
          </div>
          <span className="font-mono opacity-80">{verification.endpoint}</span>
        </div>
      )}

      {usageStats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-3.5">
            <div className="text-[11px] text-[#a1a1aa]">Live Gemini Calls</div>
            <div className="text-lg font-semibold text-white font-mono mt-0.5">{usageStats.liveApiCalls}</div>
          </div>
          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-3.5">
            <div className="text-[11px] text-[#a1a1aa]">Cache Hits</div>
            <div className="text-lg font-semibold text-white font-mono mt-0.5">{usageStats.cacheHits}</div>
          </div>
          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-3.5">
            <div className="text-[11px] text-[#a1a1aa]">Characters Processed</div>
            <div className="text-lg font-semibold text-white font-mono mt-0.5">{usageStats.totalCharacters.toLocaleString()}</div>
          </div>
          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-3.5">
            <div className="text-[11px] text-[#a1a1aa]">Avg API Latency</div>
            <div className="text-lg font-semibold text-white font-mono mt-0.5">{usageStats.avgLatencyMs} ms</div>
          </div>
          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-3.5">
            <div className="text-[11px] text-[#a1a1aa]">Failed Requests</div>
            <div className={`text-lg font-semibold font-mono mt-0.5 ${usageStats.failedCalls > 0 ? 'text-red-400' : 'text-white'}`}>
              {usageStats.failedCalls}
            </div>
          </div>
        </div>
      )}

      {settings && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-4">
            <div className="grid grid-cols-2 gap-3 text-sm">
              <label className="flex items-center gap-2 text-[#e4e4e7]">
                <input type="checkbox" checked={settings.enabled} onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })} className="accent-[#dc2626]" />
                Translation Enabled
              </label>
              <label className="flex items-center gap-2 text-[#e4e4e7]">
                <input type="checkbox" checked={settings.autoDetect} onChange={(e) => setSettings({ ...settings, autoDetect: e.target.checked })} className="accent-[#dc2626]" />
                Auto-Detect Source Language
              </label>
              <label className="flex items-center gap-2 text-[#e4e4e7]">
                <input type="checkbox" checked={settings.autoTranslateMessages} onChange={(e) => setSettings({ ...settings, autoTranslateMessages: e.target.checked })} className="accent-[#dc2626]" />
                Auto-Translate Group
              </label>
              <label className="flex items-center gap-2 text-[#e4e4e7]">
                <input type="checkbox" checked={settings.autoTranslateChannelPosts} onChange={(e) => setSettings({ ...settings, autoTranslateChannelPosts: e.target.checked })} className="accent-[#dc2626]" />
                Auto-Translate Channel
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-[#a1a1aa] block mb-1">Target Language (All Languages Supported)</span>
                <select
                  value={!customTargetMode && isPresetSelected ? settings.targetLanguage : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value === '__custom__') {
                      setCustomTargetMode(true);
                    } else {
                      setCustomTargetMode(false);
                      setSettings({ ...settings, targetLanguage: e.target.value });
                    }
                  }}
                  className="w-full px-2.5 py-2 rounded border border-[#27272a] bg-[#09090b] text-white"
                >
                  {languages.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.name} ({l.nativeName})
                    </option>
                  ))}
                  <option value="__custom__">Other language (custom ISO code / name)...</option>
                </select>
                {customTargetMode && (
                  <input
                    type="text"
                    value={settings.targetLanguage}
                    onChange={(e) => setSettings({ ...settings, targetLanguage: e.target.value })}
                    placeholder="e.g. it, nl, sw, uk, Italian..."
                    className="mt-2 w-full px-2.5 py-2 rounded border border-[#27272a] bg-[#09090b] text-white font-mono"
                  />
                )}
              </div>
              <div>
                <span className="text-[#a1a1aa] block mb-1">Display Mode</span>
                <select
                  value={settings.displayMode}
                  onChange={(e) => setSettings({ ...settings, displayMode: e.target.value as 'bilingual' | 'translation_only' })}
                  className="w-full px-2.5 py-2 rounded border border-[#27272a] bg-[#09090b] text-white"
                >
                  <option value="bilingual">Original + Translated</option>
                  <option value="translation_only">Translation Only</option>
                </select>
                <div className="mt-2 text-[11px] text-[#71717a]">
                  Provider: <span className="font-mono text-[#d4d4d8]">Google Gemini API ({providerStatus.keySource || 'server env'})</span>
                </div>
              </div>
            </div>
            {usageStats?.lastError && (
              <div className="text-xs text-amber-300 bg-amber-950/30 border border-amber-800/40 rounded-lg px-3 py-2">
                Last recorded API error: {usageStats.lastError}
              </div>
            )}
          </div>

          <form onSubmit={runTranslate} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Languages className="w-4 h-4 text-[#dc2626]" />
                Live Gemini Translation Console
              </h3>
              <input
                type="text"
                value={testTargetLang}
                onChange={(e) => setTestTargetLang(e.target.value)}
                placeholder={`Target (${settings.targetLanguage})`}
                className="w-36 px-2.5 py-1 rounded border border-[#27272a] bg-[#09090b] text-xs font-mono text-white"
              />
            </div>
            <textarea
              rows={3}
              value={sampleText}
              onChange={(e) => setSampleText(e.target.value)}
              placeholder="Enter any message (emojis, @usernames, URLs, and <b>Telegram formatting</b> are preserved)..."
              className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
            />
            <button type="submit" disabled={translating} className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-xs font-medium text-white cursor-pointer">
              {translating ? 'Translating via Gemini...' : 'Translate Now'}
            </button>
            {sampleOutput && (
              <pre className="p-3 rounded-lg bg-[#09090b] border border-[#27272a] text-xs text-[#e4e4e7] whitespace-pre-wrap">
                {sampleOutput}
              </pre>
            )}
          </form>
        </div>
      )}

      <div className="border border-[#27272a] bg-[#121215] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#27272a] text-sm font-semibold text-white">
          Translation History &amp; Cache ({history.length} entries)
        </div>
        <div className="divide-y divide-[#27272a]">
          {history.map((h) => (
            <div key={h.id} className="px-5 py-3 text-xs flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-white truncate">{h.translatedText}</div>
                <div className="text-[#71717a] truncate">{h.sourceText}</div>
              </div>
              <div className="font-mono text-[#a1a1aa] shrink-0">
                {h.sourceLanguage} → {h.targetLanguage}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* 6. AUTOMATION PANEL */
export function AutomationPanel({
  selectedChatId,
  onNotify,
  onGoToGroups,
}: {
  selectedChatId: number | null;
  onNotify: (m: string, err?: boolean) => void;
  onGoToGroups: () => void;
}) {
  const [jobs, setJobs] = useState<Array<{ id: number; name: string; jobType: string; intervalMinutes: number; enabled: boolean; lastStatus: string; lastError: string | null; nextRunAt: string }>>([]);
  const [logs, setLogs] = useState<Array<{ id: number; status: string; message: string; durationMs: number; createdAt: string }>>([]);
  const [name, setName] = useState('');
  const [jobType, setJobType] = useState<'recurring_announcement' | 'scheduled_cleanup' | 'daily_report'>('recurring_announcement');
  const [interval, setIntervalVal] = useState(60);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (selectedChatId) void loadAutomation();
  }, [selectedChatId]);

  async function loadAutomation() {
    if (!selectedChatId) return;
    const res = await apiFetch(`/api/chats/${selectedChatId}/automation`);
    if (res.ok) {
      const data = await res.json();
      setJobs(data.jobs || []);
      setLogs(data.logs || []);
    }
  }

  if (!selectedChatId) return <EmptyChatPrompt onGoToGroups={onGoToGroups} />;

  async function createJob(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedChatId || !name.trim()) return;
    const res = await apiFetch(`/api/chats/${selectedChatId}/automation/jobs`, {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        jobType,
        intervalMinutes: interval,
        config: message ? { message } : {},
      }),
    });
    if (res.ok) {
      setName('');
      setMessage('');
      onNotify('Automation rule created');
      void loadAutomation();
    }
  }

  async function toggleJob(jobId: number, enabled: boolean) {
    if (!selectedChatId) return;
    await apiFetch(`/api/chats/${selectedChatId}/automation/jobs/${jobId}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    });
    void loadAutomation();
  }

  async function deleteJob(jobId: number) {
    if (!selectedChatId) return;
    await apiFetch(`/api/chats/${selectedChatId}/automation/jobs/${jobId}`, { method: 'DELETE' });
    void loadAutomation();
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">Automation Engine</h2>
        <p className="text-sm text-[#a1a1aa]">Schedule recurring announcements, cleanup retention sweeps, and automated reports with retry recovery.</p>
      </div>

      <form onSubmit={createJob} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
        <div>
          <label className="block text-xs text-[#a1a1aa] mb-1">Rule Name</label>
          <input type="text" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Daily Rules Reminder" className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white" />
        </div>
        <div>
          <label className="block text-xs text-[#a1a1aa] mb-1">Automation Type</label>
          <select value={jobType} onChange={(e) => setJobType(e.target.value as typeof jobType)} className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white">
            <option value="recurring_announcement">Recurring Announcement</option>
            <option value="scheduled_cleanup">Scheduled Log Cleanup</option>
            <option value="daily_report">Daily Moderation Summary</option>
          </select>
        </div>
        <div>
          <label className="block text-xs text-[#a1a1aa] mb-1">Interval (minutes)</label>
          <input type="number" min={5} value={interval} onChange={(e) => setIntervalVal(Number(e.target.value))} className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm font-mono text-white" />
        </div>
        <button type="submit" className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-sm font-medium text-white cursor-pointer">
          Add Automation
        </button>
        {jobType === 'recurring_announcement' && (
          <div className="md:col-span-4">
            <input type="text" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Announcement text to broadcast on each run..." className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white" />
          </div>
        )}
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border border-[#27272a] bg-[#121215] rounded-xl divide-y divide-[#27272a]">
          <div className="px-5 py-3.5 text-sm font-semibold text-white">Configured Rules ({jobs.length})</div>
          {jobs.map((j) => (
            <div key={j.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-white">{j.name}</div>
                <div className="text-xs font-mono text-[#a1a1aa]">
                  {j.jobType} · every {j.intervalMinutes}m · {j.lastStatus}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleJob(j.id, !j.enabled)}
                  className={`px-2.5 py-1 rounded text-xs cursor-pointer ${j.enabled ? 'bg-[#dc2626]/20 text-red-200' : 'bg-[#27272a] text-[#a1a1aa]'}`}
                >
                  {j.enabled ? 'Enabled' : 'Paused'}
                </button>
                <button type="button" onClick={() => deleteJob(j.id)} className="text-[#71717a] hover:text-white cursor-pointer">
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="border border-[#27272a] bg-[#121215] rounded-xl divide-y divide-[#27272a]">
          <div className="px-5 py-3.5 text-sm font-semibold text-white">Execution History</div>
          {logs.length === 0 ? (
            <div className="p-5 text-sm text-[#a1a1aa]">No execution logs yet.</div>
          ) : (
            logs.map((l) => (
              <div key={l.id} className="px-5 py-3 text-xs flex justify-between gap-3">
                <div>
                  <span className="font-mono text-white">{l.status}</span> — <span className="text-[#d4d4d8]">{l.message}</span>
                </div>
                <span className="font-mono tabular-nums text-[#71717a] shrink-0">{l.durationMs}ms</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/* 7. AI ASSISTANT PANEL */
export function AiAssistantPanel({
  selectedChatId,
  onNotify,
  onGoToGroups,
}: {
  selectedChatId: number | null;
  onNotify: (m: string, err?: boolean) => void;
  onGoToGroups: () => void;
}) {
  const [task, setTask] = useState<'rewrite_content' | 'correct_grammar' | 'generate_caption' | 'generate_hashtags' | 'generate_welcome' | 'summarize_messages' | 'answer_faq' | 'summarize_report' | 'explain_moderation'>('rewrite_content');
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [loading, setLoading] = useState(false);

  if (!selectedChatId) return <EmptyChatPrompt onGoToGroups={onGoToGroups} />;

  async function runAi(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedChatId || !input.trim()) return;
    setLoading(true);
    try {
      const res = await apiFetch('/api/ai/assist', {
        method: 'POST',
        body: JSON.stringify({ chatId: selectedChatId, task, input }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setOutput(data.output);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'AI request failed', true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">AI Assistance Console</h2>
        <p className="text-sm text-[#a1a1aa]">
          Optional Gemini-powered drafting, summarization, grammar correction, and moderation explanations (enable AI per chat in Security Center / Settings).
        </p>
      </div>

      <form onSubmit={runAi} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <select value={task} onChange={(e) => setTask(e.target.value as typeof task)} className="px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white">
            <option value="rewrite_content">Rewrite Channel Post</option>
            <option value="correct_grammar">Correct Grammar</option>
            <option value="generate_caption">Generate Post Caption</option>
            <option value="generate_hashtags">Generate Hashtags</option>
            <option value="generate_welcome">Generate Welcome Message</option>
            <option value="summarize_messages">Summarize Messages</option>
            <option value="answer_faq">Answer Member FAQ</option>
            <option value="summarize_report">Summarize Moderation Report</option>
            <option value="explain_moderation">Explain Moderation Decision</option>
          </select>
          <button type="submit" disabled={loading} className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-sm font-medium text-white cursor-pointer flex items-center justify-center gap-2">
            <Sparkles className="w-4 h-4" />
            {loading ? 'Processing...' : 'Run AI Assistant'}
          </button>
        </div>

        <textarea
          rows={4}
          required
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Paste draft message, moderation context, or prompt..."
          className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
        />

        {output && (
          <div className="p-4 rounded-lg border border-[#27272a] bg-[#09090b]">
            <div className="text-xs text-[#a1a1aa] mb-2">Generated Result</div>
            <div className="text-sm text-white whitespace-pre-wrap">{output}</div>
          </div>
        )}
      </form>
    </div>
  );
}

/* 8. REACTIONS PANEL */
export function ReactionsPanel({
  selectedChatId,
  onNotify,
  onGoToGroups,
}: {
  selectedChatId: number | null;
  onNotify: (m: string, err?: boolean) => void;
  onGoToGroups: () => void;
}) {
  const [settings, setSettings] = useState<ReactionSettingsItem | null>(null);
  const [emojiText, setEmojiText] = useState('👍, 🔥, ❤️');

  useEffect(() => {
    if (selectedChatId) void loadReactions();
  }, [selectedChatId]);

  async function loadReactions() {
    if (!selectedChatId) return;
    const res = await apiFetch(`/api/chats/${selectedChatId}/reactions`);
    if (res.ok) {
      const data = await res.json();
      setSettings(data.settings);
      if (data.settings?.emojis) setEmojiText(data.settings.emojis.join(', '));
    }
  }

  if (!selectedChatId) return <EmptyChatPrompt onGoToGroups={onGoToGroups} />;

  async function saveReactions(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedChatId || !settings) return;
    const emojis = emojiText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await apiFetch(`/api/chats/${selectedChatId}/reactions`, {
      method: 'PUT',
      body: JSON.stringify({
        enabled: settings.enabled,
        emojis: emojis.length > 0 ? emojis : ['👍'],
        selectionMode: settings.selectionMode,
      }),
    });
    if (res.ok) {
      onNotify('Reaction settings saved');
      void loadReactions();
    } else {
      onNotify('Failed to save reaction settings', true);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-white">Automatic Reaction Engine</h2>
        <p className="text-sm text-[#a1a1aa]">
          Uses the official Telegram <span className="font-mono">setMessageReaction</span> API for channel posts with rate-limit handling.
        </p>
      </div>

      {settings && (
        <form onSubmit={saveReactions} className="border border-[#27272a] bg-[#121215] rounded-xl p-5 space-y-4 max-w-2xl">
          <label className="flex items-center gap-2.5 text-sm text-white">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
              className="accent-[#dc2626]"
            />
            Enable Official Automatic Reactions on Channel Posts
          </label>

          <div>
            <label className="block text-xs text-[#a1a1aa] mb-1">Approved Emoji Pool (comma-separated)</label>
            <input
              type="text"
              value={emojiText}
              onChange={(e) => setEmojiText(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
            />
          </div>

          <div>
            <label className="block text-xs text-[#a1a1aa] mb-1">Selection Mode</label>
            <select
              value={settings.selectionMode}
              onChange={(e) => setSettings({ ...settings, selectionMode: e.target.value as 'random' | 'first' | 'rotate' })}
              className="w-full px-3 py-2 rounded-lg border border-[#27272a] bg-[#09090b] text-sm text-white"
            >
              <option value="random">Random from Approved Pool</option>
              <option value="rotate">Rotate Sequentially</option>
              <option value="first">Always Use First Emoji</option>
            </select>
          </div>

          <div className="pt-2 border-t border-[#27272a] flex items-center justify-between text-xs text-[#a1a1aa]">
            <span className="font-mono tabular-nums">Total reactions sent: {settings.totalReactionsSent}</span>
            {settings.lastError && <span className="text-amber-300">Last error: {settings.lastError}</span>}
          </div>

          <button type="submit" className="px-4 py-2 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-sm font-medium text-white cursor-pointer flex items-center gap-2">
            <Smile className="w-4 h-4" />
            Save Reaction Settings
          </button>
        </form>
      )}
    </div>
  );
}
