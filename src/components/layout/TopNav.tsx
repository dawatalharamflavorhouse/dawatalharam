import React, { useState, useEffect, useRef } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  ShoppingCart,
  History,
  Users,
  DollarSign,
  FileText,
  Settings,
  LogOut,
  Menu,
  X,
  Moon,
  Sun,
  Landmark,
  ChefHat,
  BookOpen,
  Boxes,
  ChevronDown,
  Receipt,
  Repeat,
  Building2,
  UtensilsCrossed,
  Tag,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useConnectivity } from '../../hooks/useConnectivity';
import { supabase } from '../../lib/supabase';
import { cn } from '../../lib/utils';

interface NavItem {
  name: string;
  path: string;
  icon: React.ElementType;
  roles: string[];
  /** Extra paths that should also mark this item active. */
  alsoActive?: string[];
}

interface NavTab {
  name: string;
  /** Direct link tab when set; otherwise a dropdown of `items`. */
  path?: string;
  icon?: React.ElementType;
  roles?: string[];
  alsoActive?: string[];
  items?: NavItem[];
}

const TABS: NavTab[] = [
  { name: 'Dashboard', path: '/dashboard', icon: LayoutDashboard, roles: ['admin'] },
  { name: 'POS', path: '/', icon: ShoppingCart, roles: ['admin', 'cashier'], alsoActive: ['/sales/new'] },
  {
    name: 'Sales',
    items: [
      { name: 'Sales History', path: '/sales', icon: History, roles: ['admin', 'cashier'] },
      { name: 'Credit / Customers', path: '/customers', icon: Users, roles: ['admin', 'cashier'] },
      { name: 'Staff Food', path: '/staff-food', icon: UtensilsCrossed, roles: ['admin', 'cashier'] },
      { name: 'Menu Prices', path: '/menu-prices', icon: Tag, roles: ['admin'] },
    ],
  },
  {
    name: 'Purchases',
    items: [
      { name: 'Expenses', path: '/expenses', icon: DollarSign, roles: ['admin', 'cashier'] },
      { name: 'Bills', path: '/expenses?tab=bills', icon: Receipt, roles: ['admin', 'cashier'] },
      { name: 'Recurring Bills', path: '/expenses?tab=recurring', icon: Repeat, roles: ['admin', 'cashier'] },
      { name: 'Vendors', path: '/vendors', icon: Building2, roles: ['admin', 'cashier'] },
      { name: 'Inventory Items', path: '/inventory-items', icon: Boxes, roles: ['admin'] },
      { name: 'Recipes', path: '/recipes', icon: ChefHat, roles: ['admin'] },
    ],
  },
  { name: 'Finance', path: '/finance', icon: Landmark, roles: ['admin'] },
  {
    name: 'Accounting',
    items: [
      { name: 'Chart of Accounts', path: '/chart-of-accounts', icon: BookOpen, roles: ['admin'] },
      { name: 'Reports', path: '/reports/detailed', icon: FileText, roles: ['admin'] },
      { name: 'Manage Cash', path: '/cash', icon: Landmark, roles: ['admin'] },
    ],
  },
  { name: 'Settings', path: '/settings', icon: Settings, roles: ['admin'] },
];

const TopNav: React.FC = () => {
  const { userRole, shopId, logout } = useAuth();
  const { status: connectivityStatus } = useConnectivity();
  const [settings, setSettings] = useState<any>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    let active = true;
    const fetchSettings = async () => {
      if (!shopId) return;
      const { data } = await supabase.from('settings').select('*').eq('shopId', shopId).maybeSingle();
      if (active && data) setSettings(data);
    };
    fetchSettings();
    return () => { active = false; };
  }, [shopId]);

  // Default light; dark only when the user saved it on this device.
  const [isDarkMode, setIsDarkMode] = useState(
    () => localStorage.getItem('theme') === 'dark');

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDarkMode]);

  // Close dropdown / mobile menu on route change, outside click, or Escape.
  useEffect(() => {
    setOpenMenu(null);
    setMobileOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpenMenu(null); setMobileOpen(false); }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const shopName = settings?.shopName || 'Dawat Al-Haram – Flavour House';
  const shopLogo = settings?.shopLogo;

  const connectivityConfig = {
    online: { dot: 'bg-emerald-400', label: 'Online' },
    offline: { dot: 'bg-red-400', label: 'Offline' },
    syncing: { dot: 'bg-amber-400 animate-pulse', label: 'Syncing' },
  };
  const connConfig = connectivityConfig[connectivityStatus];

  const role = userRole || '';
  const visibleTabs = TABS
    .map((tab) => tab.items
      ? { ...tab, items: tab.items.filter((i) => i.roles.includes(role)) }
      : tab)
    .filter((tab) => tab.items ? tab.items.length > 0 : (tab.roles || []).includes(role));

  const isPathActive = (path: string, alsoActive?: string[]) => {
    const [pathname, query] = path.split('?');
    if ((alsoActive || []).includes(location.pathname)) return true;
    if (location.pathname !== pathname) return false;
    // Deep links like /expenses?tab=bills highlight only on that tab;
    // the plain /expenses item highlights when no tab param is set.
    return query ? location.search === `?${query}` : !location.search.includes('tab=');
  };
  const isTabActive = (tab: NavTab) =>
    tab.items
      ? tab.items.some((i) => isPathActive(i.path, i.alsoActive))
      : isPathActive(tab.path!, tab.alsoActive);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const tabClass = (active: boolean) => cn(
    'relative flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-bold uppercase tracking-[0.08em] rounded-t-lg transition-colors whitespace-nowrap',
    active
      ? 'text-amber-300 after:absolute after:left-3 after:right-3 after:-bottom-[13px] after:h-[3px] after:rounded-full after:bg-gradient-to-r after:from-amber-300 after:to-amber-500'
      : 'text-[#fef3c7]/85 hover:text-[#fffbeb] hover:bg-amber-400/10'
  );

  return (
    <header ref={navRef} className="sticky top-0 z-40 premium-dark border-b border-amber-500/25 text-[#fffbeb] shadow-[0_18px_40px_-24px_rgba(0,0,0,.85)]">
      <div className="max-w-[1600px] mx-auto px-4 lg:px-8">
        <div className="flex items-center gap-3 h-16">
          {/* Logo + name */}
          <div className="flex items-center gap-2.5 shrink-0 min-w-0">
            <div className="w-10 h-10 rounded-full bg-gradient-to-br from-amber-300 to-yellow-600 p-0.5 shadow-lg shadow-amber-500/20 overflow-hidden shrink-0">
              <div className="w-full h-full rounded-full bg-black flex items-center justify-center overflow-hidden">
                {shopLogo ? (
                  <img src={shopLogo} alt="Logo" className="w-full h-full object-contain" />
                ) : (
                  <img src="/icon.svg" alt="Dawat Al-Haram – Flavour House" className="w-full h-full object-cover" />
                )}
              </div>
            </div>
            <span className="text-base font-bold text-[#fffbeb] tracking-tight leading-tight font-display truncate max-w-[180px] xl:max-w-none">
              {shopName}
            </span>
          </div>

          {/* Desktop tabs row (Xero style) */}
          <nav className="hidden lg:flex items-center gap-1 ml-4 flex-1" aria-label="Main">
            {visibleTabs.map((tab) => tab.items ? (
              <div key={tab.name} className="relative">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={openMenu === tab.name}
                  onClick={() => setOpenMenu(openMenu === tab.name ? null : tab.name)}
                  className={tabClass(isTabActive(tab))}
                >
                  {tab.name}
                  <ChevronDown size={14} className={cn('transition-transform', openMenu === tab.name && 'rotate-180')} />
                </button>
                {openMenu === tab.name && (
                  <div role="menu" className="absolute left-0 top-full mt-3 w-60 rounded-2xl border border-amber-500/30 bg-[#fffaf0] dark:bg-[#241c14] text-stone-800 dark:text-[#fffbeb] shadow-2xl shadow-black/40 p-1.5 z-50">
                    {tab.items.map((item) => (
                      <NavLink
                        key={item.path}
                        to={item.path}
                        role="menuitem"
                        className={cn(
                          'flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors',
                          isPathActive(item.path, item.alsoActive)
                            ? 'bg-amber-100 text-amber-900'
                            : 'hover:bg-amber-100/80 hover:text-amber-900'
                        )}
                      >
                        <item.icon size={18} className="text-amber-700 shrink-0" />
                        {item.name}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <NavLink key={tab.name} to={tab.path!} end={tab.path === '/'} className={tabClass(isTabActive(tab))}>
                {tab.name}
              </NavLink>
            ))}
          </nav>

          {/* Right side: connectivity, theme, sign out, mobile toggle */}
          <div className="flex items-center gap-2 ml-auto shrink-0">
            <span className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.06] border border-amber-500/20 text-[10px] font-bold uppercase tracking-wider text-[#fef3c7]/80">
              <span className={cn('w-1.5 h-1.5 rounded-full', connConfig.dot)} />
              {connConfig.label}
            </span>
            <button
              type="button"
              onClick={() => setIsDarkMode(!isDarkMode)}
              aria-label={isDarkMode ? 'Light Mode' : 'Dark Mode'}
              title={isDarkMode ? 'Light Mode' : 'Dark Mode'}
              className="p-2 rounded-lg text-[#fef3c7]/70 hover:bg-white/10 hover:text-[#fffbeb] transition-colors"
            >
              {isDarkMode ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-2 px-3 py-2 rounded-xl border border-amber-400/50 text-[#fde68a] text-[12px] font-bold uppercase tracking-[0.08em] hover:bg-amber-400/15 hover:text-[#fef3c7] transition-colors"
            >
              <LogOut size={16} />
              <span className="hidden sm:inline">Sign out</span>
            </button>
            <button
              type="button"
              onClick={() => setMobileOpen(!mobileOpen)}
              aria-label="Menu"
              aria-expanded={mobileOpen}
              className="lg:hidden p-2 rounded-lg btn-gold"
            >
              {mobileOpen ? <X size={22} /> : <Menu size={22} />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile menu: same grouped items */}
      {mobileOpen && (
        <nav className="lg:hidden border-t border-amber-500/20 px-4 py-3 space-y-3 max-h-[calc(100vh-4rem)] overflow-y-auto" aria-label="Mobile">
          {visibleTabs.map((tab) => tab.items ? (
            <div key={tab.name}>
              <p className="px-2 pb-1.5 text-[10px] font-black uppercase tracking-[0.22em] text-amber-400/70">{tab.name}</p>
              <div className="space-y-1">
                {tab.items.map((item) => (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    className={cn(
                      'flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13px] font-bold uppercase tracking-[0.08em] transition-colors',
                      isPathActive(item.path, item.alsoActive)
                        ? 'bg-gradient-to-r from-amber-300 to-amber-500 text-[#1c1508]'
                        : 'text-[#fef3c7]/90 hover:bg-amber-400/10 hover:text-[#fffbeb]'
                    )}
                  >
                    <item.icon size={18} className="shrink-0" />
                    {item.name}
                  </NavLink>
                ))}
              </div>
            </div>
          ) : (
            <NavLink
              key={tab.name}
              to={tab.path!}
              end={tab.path === '/'}
              className={cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13px] font-bold uppercase tracking-[0.08em] transition-colors',
                isTabActive(tab)
                  ? 'bg-gradient-to-r from-amber-300 to-amber-500 text-[#1c1508]'
                  : 'text-[#fef3c7]/90 hover:bg-amber-400/10 hover:text-[#fffbeb]'
              )}
            >
              {tab.icon && <tab.icon size={18} className="shrink-0" />}
              {tab.name}
            </NavLink>
          ))}
        </nav>
      )}
    </header>
  );
};

export default TopNav;
