import { BellRing, Compass, Home, ShieldCheck, User, Users } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';

const NAV_ITEMS = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'group', label: 'My Group', icon: Users },
  { id: 'profile', label: 'Profile', icon: User },
];

export function AppShell({
  activeTab,
  onNavigate,
  hasActiveSearch = false,
  hasActiveGroup = false,
  pendingRequestCount = 0,
  onReviewPending,
  children,
}) {
  const { isVerified, user, openAuthModal } = useAuth();

  return (
    <div className="flex min-h-screen flex-col overflow-x-hidden pb-20 sm:pb-0">
      {/* Top Navbar — Bright Frosted White + Emerald-Teal Accent Strip */}
      <header className="sticky top-0 z-30 border-b border-emerald-950/10 bg-white/90 backdrop-blur-md">
        <div className="h-[3px] w-full bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500" />
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-4">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="flex items-center gap-2.5 text-left"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-sm shadow-emerald-600/25">
              <Compass className="h-4 w-4" />
            </span>
            <span className="text-base font-extrabold tracking-tight text-[#0b1f16]">
              Rideshare
            </span>
          </button>

          {/* Desktop Navigation */}
          <nav className="hidden items-center gap-1 sm:flex">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive =
                activeTab === item.id || (item.id === 'home' && activeTab === 'matching');
              const showBadgeCount = item.id === 'group' && pendingRequestCount > 0;
              const showDot =
                !showBadgeCount &&
                ((item.id === 'home' && hasActiveSearch) ||
                  (item.id === 'group' && hasActiveGroup));
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`relative inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-semibold transition-all ${
                    isActive
                      ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200/80'
                      : 'text-slate-600 hover:bg-emerald-50/60 hover:text-[#0b1f16]'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                  {showBadgeCount && (
                    <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-600 px-1.5 text-[11px] font-bold text-white">
                      {pendingRequestCount}
                    </span>
                  )}
                  {showDot && <span className="h-2 w-2 rounded-full bg-teal-500" />}
                </button>
              );
            })}
          </nav>

          {/* Session Status Pill */}
          <div>
            {isVerified ? (
              <button
                type="button"
                onClick={() => onNavigate('profile')}
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-teal-600" />
                {user?.name ? user.name.split(' ')[0] : 'Verified'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  openAuthModal({
                    reason: 'Sign in with your email to create requests or join groups.',
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-emerald-600 to-teal-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs shadow-emerald-600/20 transition-all hover:from-emerald-700 hover:to-teal-700"
              >
                <span>Sign In</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-4xl min-w-0 flex-1 px-4 pt-4 pb-6 sm:pt-6">
        {isVerified && pendingRequestCount > 0 && activeTab !== 'group' && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/90 px-3.5 py-2.5 text-xs shadow-xs">
            <div className="flex min-w-0 items-center gap-2 text-emerald-950">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
                <BellRing className="h-3.5 w-3.5" />
              </span>
              <p className="truncate font-semibold">
                {pendingRequestCount === 1
                  ? '1 incoming ride request waiting for your response'
                  : `${pendingRequestCount} ride requests waiting for your response`}
              </p>
            </div>
            <button
              type="button"
              onClick={onReviewPending}
              className="shrink-0 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              Review
            </button>
          </div>
        )}

        {children}
      </main>

      {/* Minimal Light Footer */}
      <footer className="hidden border-t border-emerald-950/10 bg-white/75 py-4 text-xs text-slate-500 backdrop-blur-xs sm:block">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4">
          <span className="font-bold text-[#0b1f16]">Rideshare</span>
          <span>Live route matching · Group chat · Verified pickup coordination</span>
        </div>
      </footer>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Primary navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-emerald-950/10 bg-white/95 backdrop-blur-md sm:hidden"
      >
        <div className="mx-auto grid h-16 max-w-md grid-cols-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive =
              activeTab === item.id || (item.id === 'home' && activeTab === 'matching');
            const showBadgeCount = item.id === 'group' && pendingRequestCount > 0;
            const showDot =
              !showBadgeCount &&
              ((item.id === 'home' && hasActiveSearch) ||
                (item.id === 'group' && hasActiveGroup));
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors ${
                  isActive ? 'text-emerald-700' : 'text-slate-500 hover:text-[#0b1f16]'
                }`}
              >
                <span className="relative">
                  <Icon className="h-5 w-5" />
                  {showBadgeCount && (
                    <span className="absolute -right-2.5 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-bold text-white ring-2 ring-white">
                      {pendingRequestCount}
                    </span>
                  )}
                  {showDot && (
                    <span className="absolute -right-1 -top-0.5 h-2 w-2 rounded-full bg-emerald-600 ring-2 ring-white" />
                  )}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
