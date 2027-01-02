import { useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bot,
  Database,
  HelpCircle,
  Languages,
  LayoutDashboard,
  Link2,
  Lock,
  Menu,
  Megaphone,
  Plug,
  Settings,
  Shield,
  ShieldCheck,
  Smile,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { BotConnectionWizard } from './components/BotConnectionWizard.tsx';
import { BroadcastModal } from './components/BroadcastModal.tsx';
import {
  AiAssistantPanel,
  AutomationPanel,
  ChatsManagementPanel,
  ModerationPanel,
  OverviewPanel,
  ReactionsPanel,
  TranslationPanel,
} from './components/DashboardPanelsA.tsx';
import {
  ActivityLogsPanel,
  AdminManagementPanel,
  AnalyticsPanel,
  BackupPanel,
  HelpDocsPanel,
  IntegrationsPanel,
  SecurityCenterPanel,
  SettingsPanel,
} from './components/DashboardPanelsB.tsx';
import { apiFetch } from './lib/apiClient.ts';
import type { ConnectedBot, DbUser, NavSection, OverviewData, SupportedLanguage, TelegramChat } from './types/afx.ts';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'connect-bot', label: 'Connect Bot', icon: Link2 },
  { id: 'groups', label: 'My Groups', icon: Users },
  { id: 'channels', label: 'My Channels', icon: Megaphone },
  { id: 'moderation', label: 'Moderation', icon: Shield },
  { id: 'translation', label: 'Translation', icon: Languages },
  { id: 'automation', label: 'Automation', icon: Bot },
  { id: 'ai', label: 'AI Assistant', icon: Sparkles },
  { id: 'reactions', label: 'Reactions', icon: Smile },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'admins', label: 'Admin Management', icon: ShieldCheck },
  { id: 'security', label: 'Security Center', icon: Lock },
  { id: 'logs', label: 'Activity Logs', icon: Activity },
  { id: 'backup', label: 'Database & Backup', icon: Database },
  { id: 'integrations', label: 'Integrations', icon: Plug },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'help', label: 'Help & Docs', icon: HelpCircle },
];

export default function App() {
  const [dbUser, setDbUser] = useState<DbUser | null>(null);
  const [languages, setLanguages] = useState<SupportedLanguage[]>([]);
  const [section, setSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [bots, setBots] = useState<ConnectedBot[]>([]);
  const [selectedBotRecordId, setSelectedBotRecordId] = useState<number | null>(null);
  const [chats, setChats] = useState<TelegramChat[]>([]);
  const [selectedChatId, setSelectedChatId] = useState<number | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [toast, setToast] = useState<{ msg: string; isError: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [broadcastOpen, setBroadcastOpen] = useState(false);

  useEffect(() => {
    void bootstrapSession();
  }, []);

  useEffect(() => {
    if (dbUser) {
      void refreshChats(selectedBotRecordId);
    }
  }, [selectedBotRecordId]);

  function notify(msg: string, isError = false) {
    setToast({ msg, isError });
    setTimeout(() => setToast(null), 4000);
  }

  async function bootstrapSession() {
    setLoading(true);
    try {
      const [meRes, botsRes, chatsRes, ovRes] = await Promise.all([
        apiFetch('/api/auth/me'),
        apiFetch('/api/bots'),
        apiFetch('/api/chats'),
        apiFetch('/api/overview'),
      ]);
      if (meRes.ok) {
        const me = await meRes.json();
        setDbUser(me.user);
        setLanguages(me.capabilities?.supportedLanguages || []);
      }
      if (botsRes.ok) {
        setBots((await botsRes.json()).bots || []);
      }
      if (chatsRes.ok) {
        const cData = await chatsRes.json();
        const loaded: TelegramChat[] = cData.chats || [];
        setChats(loaded);
        if (loaded.length > 0 && !selectedChatId) setSelectedChatId(loaded[0].id);
      }
      if (ovRes.ok) {
        setOverview(await ovRes.json());
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load workspace', true);
    } finally {
      setLoading(false);
    }
  }

  async function refreshChats(botIdFilter: number | null = selectedBotRecordId) {
    const qs = botIdFilter ? `?botRecordId=${botIdFilter}` : '';
    const [botsRes, chatsRes, ovRes] = await Promise.all([
      apiFetch('/api/bots'),
      apiFetch(`/api/chats${qs}`),
      apiFetch(`/api/overview${qs}`),
    ]);
    if (botsRes.ok) {
      setBots((await botsRes.json()).bots || []);
    }
    if (chatsRes.ok) {
      const loaded: TelegramChat[] = (await chatsRes.json()).chats || [];
      setChats(loaded);
      if (loaded.length > 0 && (!selectedChatId || !loaded.some((c) => c.id === selectedChatId))) {
        setSelectedChatId(loaded[0].id);
      } else if (loaded.length === 0) {
        setSelectedChatId(null);
      }
    }
    if (ovRes.ok) setOverview(await ovRes.json());
  }

  const currentNav = NAV_ITEMS.find((n) => n.id === section) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#09090b] text-[#f4f4f5] flex">
      {/* Mobile Drawer Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/70 z-40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-50 w-64 bg-[#121215] border-r border-[#27272a] flex flex-col transition-transform duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-14 px-5 border-b border-[#27272a] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Shield className="w-5 h-5 text-[#dc2626]" />
            <span className="font-display font-semibold text-base tracking-tight text-white">AFX GUARD</span>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1 text-[#a1a1aa] hover:text-white cursor-pointer"
            aria-label="Close navigation"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#dc2626]/15 text-white font-medium'
                    : 'text-[#a1a1aa] hover:text-white hover:bg-[#18181b]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#dc2626]' : ''}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#27272a]">
          <div className="min-w-0">
            <div className="text-xs font-medium text-white truncate">{dbUser?.displayName || 'AFX Operator'}</div>
            <div className="text-[11px] text-[#71717a] truncate">Direct Control Workspace</div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-4 lg:px-8 border-b border-[#27272a] bg-[#09090b] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-[#a1a1aa] hover:text-white cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm text-[#a1a1aa] truncate">
              AFX GUARD <span className="mx-1.5 text-[#52525b]">/</span>{' '}
              <span className="text-white font-medium">{currentNav.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setBroadcastOpen(true)}
              title="Broadcast announcement across connected Telegram groups and channels"
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Megaphone className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Broadcast</span>
              <span className="font-mono text-[11px] bg-black/25 px-1.5 py-0.5 rounded">
                {chats.filter((c) => c.status !== 'disconnected').length}
              </span>
            </button>
            {bots.length > 0 && (
              <select
                value={selectedBotRecordId ?? ''}
                onChange={(e) => setSelectedBotRecordId(e.target.value ? Number(e.target.value) : null)}
                aria-label="Active Bot Workspace"
                className="max-w-[140px] sm:max-w-[160px] px-2.5 py-1.5 rounded-lg border border-[#27272a] bg-[#121215] text-xs text-white truncate"
              >
                <option value="">All Connected Bots</option>
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    @{b.botUsername}
                  </option>
                ))}
              </select>
            )}
            {chats.length > 0 && (
              <select
                value={selectedChatId ?? ''}
                onChange={(e) => setSelectedChatId(Number(e.target.value))}
                aria-label="Active Telegram Chat"
                className="max-w-[160px] sm:max-w-[240px] px-3 py-1.5 rounded-lg border border-[#27272a] bg-[#121215] text-xs text-white truncate"
              >
                {chats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} ({c.chatType})
                  </option>
                ))}
              </select>
            )}
          </div>
        </header>

        {toast && (
          <div
            className={`mx-4 lg:mx-8 mt-4 px-4 py-2.5 rounded-lg border text-xs ${
              toast.isError
                ? 'border-[#dc2626]/50 bg-[#dc2626]/10 text-red-200'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
            }`}
          >
            {toast.msg}
          </div>
        )}

        <main className="flex-1 p-4 pb-24 lg:p-8 lg:pb-8 max-w-7xl w-full mx-auto">
          {loading && !overview ? (
            <div className="space-y-4">
              <div className="h-8 w-48 bg-[#121215] rounded animate-pulse" />
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="h-28 bg-[#121215] border border-[#27272a] rounded-xl" />
                <div className="h-28 bg-[#121215] border border-[#27272a] rounded-xl" />
                <div className="h-28 bg-[#121215] border border-[#27272a] rounded-xl" />
              </div>
            </div>
          ) : (
            <>
              {section === 'overview' && (
                <OverviewPanel
                  overview={overview}
                  chats={chats}
                  selectedChat={chats.find((c) => c.id === selectedChatId) || chats[0] || null}
                  onSelectChat={setSelectedChatId}
                  onNavigate={(s) => setSection(s)}
                  onRefresh={() => void refreshChats()}
                  onOpenBroadcast={() => setBroadcastOpen(true)}
                  onNotify={notify}
                />
              )}
              {section === 'connect-bot' && (
                <BotConnectionWizard
                  bots={bots}
                  selectedBotRecordId={selectedBotRecordId}
                  onSelectBotRecordId={setSelectedBotRecordId}
                  onBotsUpdated={() => void refreshChats()}
                  onNotify={notify}
                />
              )}
              {section === 'groups' && (
                <ChatsManagementPanel
                  mode="group"
                  chats={chats}
                  selectedChatId={selectedChatId}
                  activeBotRecordId={selectedBotRecordId}
                  onSelectChat={setSelectedChatId}
                  onRefreshChats={() => void refreshChats()}
                  onNotify={notify}
                />
              )}
              {section === 'channels' && (
                <ChatsManagementPanel
                  mode="channel"
                  chats={chats}
                  selectedChatId={selectedChatId}
                  activeBotRecordId={selectedBotRecordId}
                  onSelectChat={setSelectedChatId}
                  onRefreshChats={() => void refreshChats()}
                  onNotify={notify}
                />
              )}
              {section === 'moderation' && (
                <ModerationPanel
                  selectedChatId={selectedChatId}
                  onNotify={notify}
                  onGoToGroups={() => setSection('groups')}
                />
              )}
              {section === 'translation' && (
                <TranslationPanel
                  selectedChatId={selectedChatId}
                  onNotify={notify}
                  onGoToGroups={() => setSection('groups')}
                />
              )}
              {section === 'automation' && (
                <AutomationPanel
                  selectedChatId={selectedChatId}
                  onNotify={notify}
                  onGoToGroups={() => setSection('groups')}
                />
              )}
              {section === 'ai' && (
                <AiAssistantPanel
                  selectedChatId={selectedChatId}
                  onNotify={notify}
                  onGoToGroups={() => setSection('groups')}
                />
              )}
              {section === 'reactions' && (
                <ReactionsPanel
                  selectedChatId={selectedChatId}
                  onNotify={notify}
                  onGoToGroups={() => setSection('groups')}
                />
              )}
              {section === 'analytics' && <AnalyticsPanel selectedChatId={selectedChatId} onNotify={notify} />}
              {section === 'admins' && <AdminManagementPanel selectedChatId={selectedChatId} onNotify={notify} />}
              {section === 'security' && <SecurityCenterPanel selectedChatId={selectedChatId} onNotify={notify} />}
              {section === 'logs' && <ActivityLogsPanel />}
              {section === 'backup' && <BackupPanel selectedChatId={selectedChatId} onNotify={notify} />}
              {section === 'integrations' && <IntegrationsPanel onNotify={notify} />}
              {section === 'settings' && dbUser && (
                <SettingsPanel user={dbUser} languages={languages} onUserUpdated={setDbUser} onNotify={notify} />
              )}
              {section === 'help' && <HelpDocsPanel />}
            </>
          )}
        </main>
      </div>

      <BroadcastModal
        open={broadcastOpen}
        onClose={() => setBroadcastOpen(false)}
        chats={chats}
        bots={bots}
        selectedBotRecordId={selectedBotRecordId}
        onNotify={notify}
        onBroadcastComplete={() => void refreshChats()}
      />

      {/* Mobile Android Bottom Navigation Bar */}
      <nav
        aria-label="Mobile quick navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-[#27272a] bg-[#121215]/95 backdrop-blur grid grid-cols-5 h-16 px-1"
      >
        <button
          type="button"
          onClick={() => setSection('overview')}
          className={`flex flex-col items-center justify-center gap-1 text-[11px] cursor-pointer ${
            section === 'overview' ? 'text-white font-medium' : 'text-[#a1a1aa]'
          }`}
        >
          <LayoutDashboard className={`w-4 h-4 ${section === 'overview' ? 'text-[#dc2626]' : ''}`} />
          <span>Overview</span>
        </button>
        <button
          type="button"
          onClick={() => setSection('groups')}
          className={`flex flex-col items-center justify-center gap-1 text-[11px] cursor-pointer ${
            section === 'groups' ? 'text-white font-medium' : 'text-[#a1a1aa]'
          }`}
        >
          <Users className={`w-4 h-4 ${section === 'groups' ? 'text-[#dc2626]' : ''}`} />
          <span>Groups</span>
        </button>
        <button
          type="button"
          onClick={() => setBroadcastOpen(true)}
          className="flex flex-col items-center justify-center gap-1 text-[11px] text-white font-medium cursor-pointer"
        >
          <span className="w-8 h-6 rounded-md bg-[#dc2626] flex items-center justify-center">
            <Megaphone className="w-3.5 h-3.5 text-white" />
          </span>
          <span>Broadcast</span>
        </button>
        <button
          type="button"
          onClick={() => setSection('moderation')}
          className={`flex flex-col items-center justify-center gap-1 text-[11px] cursor-pointer ${
            section === 'moderation' ? 'text-white font-medium' : 'text-[#a1a1aa]'
          }`}
        >
          <Shield className={`w-4 h-4 ${section === 'moderation' ? 'text-[#dc2626]' : ''}`} />
          <span>Moderation</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          className="flex flex-col items-center justify-center gap-1 text-[11px] text-[#a1a1aa] hover:text-white cursor-pointer"
        >
          <Menu className="w-4 h-4" />
          <span>Menu</span>
        </button>
      </nav>
    </div>
  );
}
