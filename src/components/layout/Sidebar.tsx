import React, { useState, useEffect, useRef } from 'react';
import toast from 'react-hot-toast';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  ShoppingCart,
  History,
  Users,
  CreditCard,
  Factory,
  Download,
  DollarSign,
  BarChart3,
  FileText,
  Settings,
  LogOut,
  Menu,
  X,
  ChevronLeft,
  ChevronRight,
  Plus,
  Moon,
  Sun,
  Home,
  Landmark,
  ChefHat,
  BookOpen,
  Boxes
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useConnectivity } from '../../hooks/useConnectivity';
import { supabase } from '../../lib/supabase';
import { cn } from '../../lib/utils';

const Sidebar: React.FC = () => {
  const { currentUser, userRole, shopId, logout } = useAuth();
  const { status: connectivityStatus } = useConnectivity();
  const [settings, setSettings] = useState<any>(null);

  useEffect(() => {
    let active = true;
    const fetchSettings = async () => {
      if (!shopId) return;
      const { data } = await supabase.from('settings').select('*').eq('shopId', shopId).maybeSingle();
      if (active && data) {
        setSettings(data);
      }
    };
    fetchSettings();
    return () => { active = false; };
  }, [shopId]);

  const [isDarkMode, setIsDarkMode] = useState(() => {
    return localStorage.getItem('theme') === 'dark' || 
      (!('theme' in localStorage) && window.matchMedia('(prefers-color-scheme: dark)').matches);
  });

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [isDarkMode]);

  const hasCheckedBackup = useRef(false);

  useEffect(() => {
    if (hasCheckedBackup.current) return;
    if (settings !== undefined && userRole === 'admin') {
      let needsBackup = false;
      if (!settings?.lastBackupDate) {
        needsBackup = true;
      } else {
        const lastBackup = new Date(settings.lastBackupDate);
          
        if (!isNaN(lastBackup.getTime())) {
          const daysSince = (Date.now() - lastBackup.getTime()) / (1000 * 60 * 60 * 24);
          if (daysSince >= 7) needsBackup = true;
        }
      }
      
      if (needsBackup) {
        // Backup reminder disabled for now (paused database backup dev)
        /*
        toast('It has been over a week since your last backup! Please download a new JSON backup from the Settings page.', {
          icon: 'âš ï¸',
          duration: 10000,
          id: 'backup-warning'
        });
        */
        hasCheckedBackup.current = true;
      } else if (settings?.lastBackupDate) {
        hasCheckedBackup.current = true;
      }
    }
  }, [settings, userRole]);

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const navigate = useNavigate();

  const shopName = settings?.shopName || 'Dawat Al-Haram – Flavour House';
  const shopLogo = settings?.shopLogo;

  const connectivityConfig = {
    online: { dot: 'bg-emerald-500', label: 'Online', bg: 'bg-emerald-100 text-emerald-700' },
    offline: { dot: 'bg-red-500', label: 'Offline', bg: 'bg-red-100 text-red-700' },
    syncing: { dot: 'bg-amber-500 animate-pulse', label: 'Syncing', bg: 'bg-amber-100 text-amber-700' },
  };

  const connConfig = connectivityConfig[connectivityStatus];

  const topNavItems = [
    { name: 'New Sale', path: '/', icon: ShoppingCart, roles: ['admin', 'cashier'] },
    { name: 'Dashboard', path: '/dashboard', icon: LayoutDashboard, roles: ['admin'] },
    { name: 'Manage Cash', path: '/cash', icon: Landmark, roles: ['admin'] },
    { name: 'Recipes', path: '/recipes', icon: ChefHat, roles: ['admin'] },
    { name: 'Chart of Accounts', path: '/chart-of-accounts', icon: BookOpen, roles: ['admin'] },
    { name: 'Inventory Items', path: '/inventory-items', icon: Boxes, roles: ['admin'] },
    { name: 'Expenses', path: '/expenses', icon: DollarSign, roles: ['admin', 'cashier'] },
    { name: 'Credit / Customers', path: '/customers', icon: Users, roles: ['admin', 'cashier'] },
  ];

  const bottomNavItems = [
    { name: 'Sales History', path: '/sales', icon: History, roles: ['admin', 'cashier'] },
    { name: 'Reports', path: '/reports/detailed', icon: FileText, roles: ['admin'] },
  ];

  const filteredTopNav = topNavItems.filter(item => item.roles.includes(userRole || ''));
  const filteredBottomNav = bottomNavItems.filter(item => item.roles.includes(userRole || ''));

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <>
      {/* Mobile Menu Button */}
      <button
        className="lg:hidden fixed top-4 left-4 z-50 p-2.5 btn-gold rounded-xl"
        onClick={() => setMobileOpen(!mobileOpen)}
      >
        {mobileOpen ? <X size={24} /> : <Menu size={24} />}
      </button>

      {/* Sidebar Overlay */}
      {mobileOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-black/50 backdrop-blur-sm z-40"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside className={cn(
        "fixed top-0 left-0 h-full premium-dark border-r border-amber-500/25 z-40 transition-all duration-300 flex flex-col text-amber-50 shadow-[24px_0_50px_-30px_rgba(0,0,0,.8)]",
        collapsed ? "w-20" : "w-64",
        mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
      )}>
        {/* Logo Section */}
        <div className="p-6 flex flex-col items-center">
          <div className="w-full flex items-center justify-between mb-6">
            {!collapsed && (
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 flex items-center justify-center bg-black rounded-lg shadow-lg shadow-black/20 overflow-hidden shrink-0">
                  {shopLogo ? (
                    <img src={shopLogo} alt="Logo" className="w-full h-full object-contain" />
                  ) : (
                    <img src="/icon.svg" alt="Dawat Al-Haram – Flavour House" className="w-full h-full object-cover" />
                  )}
                </div>
                <span className="text-base font-bold text-amber-50 tracking-tight leading-tight font-display">{shopName}</span>
              </div>
            )}
            <button
              className="hidden lg:block p-1.5 hover:bg-white/10 rounded-lg text-amber-200/70"
              onClick={() => setCollapsed(!collapsed)}
            >
              {collapsed ? <ChevronRight size={20} /> : <ChevronLeft size={20} />}
            </button>
          </div>

          {!collapsed && (
            <div className="w-full flex flex-col items-center text-center mb-6">
              <div className="w-16 h-16 rounded-full bg-gradient-to-br from-amber-300 to-yellow-600 p-0.5 mb-3 shadow-lg shadow-amber-500/20 overflow-hidden">
                <div className="w-full h-full rounded-full bg-black flex items-center justify-center overflow-hidden">
                  {shopLogo ? (
                    <img src={shopLogo} alt="Logo" className="w-full h-full object-contain" />
                  ) : (
                    <img src="/icon.svg" alt="Dawat Al-Haram – Flavour House" className="w-full h-full object-cover" />
                  )}
                </div>
              </div>
              <h3 className="text-amber-50 font-bold text-lg leading-tight font-display">{shopName}</h3>
              <p className="text-amber-200/70 text-xs mb-3 font-medium uppercase tracking-wider">Restaurant Management</p>
              <div className={cn("px-3 py-1 rounded-full text-[10px] font-bold flex items-center gap-1.5", connConfig.bg)}>
                <div className={cn("w-1.5 h-1.5 rounded-full", connConfig.dot)}></div>
                {connConfig.label}
                <span className="opacity-60 capitalize">{userRole || 'User'}</span>
              </div>
            </div>
          )}
        </div>

        {/* Navigation */}
        <div className="flex-1 overflow-y-auto px-4 py-2 space-y-1 scrollbar-none">
          {!collapsed && <p className="px-3 pt-1 pb-2 text-[10px] font-black uppercase tracking-[0.22em] text-amber-400/70">Main Menu</p>}
          {filteredTopNav.map((item) => (
            <NavLink
              key={item.path}
              to={item.path}
              end={item.path === '/'}
              className={({ isActive }) => cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all group",
                isActive
                  ? "bg-gradient-to-r from-amber-300 to-amber-500 text-[#1c1508] shadow-lg shadow-amber-500/25 border border-amber-200/60"
                  : "text-amber-100/65 hover:bg-amber-400/10 hover:text-amber-50 border border-transparent"
              )}
              onClick={() => setMobileOpen(false)}
            >
              <item.icon size={20} className={cn(
                "min-w-[20px]",
                collapsed ? "mx-auto" : ""
              )} />
              {!collapsed && <span className="text-[13px] font-bold uppercase tracking-[0.08em]">{item.name}</span>}
            </NavLink>
          ))}

          <div className="pt-4 pb-2">
            <div className="h-px bg-white/10 mx-2"></div>
          </div>

          {!collapsed && <p className="px-3 pb-2 text-[10px] font-black uppercase tracking-[0.22em] text-amber-400/70">Accounts</p>}
          {filteredBottomNav.map((item) => (
            <NavLink
              key={item.path}
              to={item.path}
              end={item.path === '/'}
              className={({ isActive }) => cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all group",
                isActive
                  ? "bg-gradient-to-r from-amber-300 to-amber-500 text-[#1c1508] shadow-lg shadow-amber-500/25 border border-amber-200/60"
                  : "text-amber-100/65 hover:bg-amber-400/10 hover:text-amber-50 border border-transparent"
              )}
              onClick={() => setMobileOpen(false)}
            >
              <item.icon size={20} className={cn(
                "min-w-[20px]",
                collapsed ? "mx-auto" : ""
              )} />
              {!collapsed && <span className="text-[13px] font-bold uppercase tracking-[0.08em]">{item.name}</span>}
            </NavLink>
          ))}

          <div className="pt-4 pb-2">
            <div className="h-px bg-white/10 mx-2"></div>
          </div>

          {/* Settings */}
          {(userRole === 'admin') && (
            <NavLink
              to="/settings"
              className={({ isActive }) => cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all group",
                isActive
                  ? "bg-gradient-to-r from-amber-300 to-amber-500 text-[#1c1508] shadow-lg shadow-amber-500/25 border border-amber-200/60"
                  : "text-amber-100/65 hover:bg-amber-400/10 hover:text-amber-50 border border-transparent"
              )}
              onClick={() => setMobileOpen(false)}
            >
              <Settings size={20} className={cn(
                "min-w-[20px]",
                collapsed ? "mx-auto" : ""
              )} />
              {!collapsed && <span className="text-[13px] font-bold uppercase tracking-[0.08em]">Settings</span>}
            </NavLink>
          )}

          <button
            onClick={() => setIsDarkMode(!isDarkMode)}
            className={cn(
              "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all text-amber-100/70 hover:bg-white/10 hover:text-amber-50 group",
              collapsed ? "justify-center" : ""
            )}
          >
            {isDarkMode ? (
              <Sun size={20} className="min-w-[20px]" />
            ) : (
              <Moon size={20} className="min-w-[20px]" />
            )}
            {!collapsed && <span className="text-[13px] font-bold uppercase tracking-[0.08em]">{isDarkMode ? 'Light Mode' : 'Dark Mode'}</span>}
          </button>

          <button
            onClick={handleLogout}
            className={cn(
              "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all text-amber-100/70 hover:bg-rose-900/40 hover:text-rose-200 group",
              collapsed ? "justify-center" : ""
            )}
          >
            <LogOut size={20} className="min-w-[20px]" />
            {!collapsed && <span className="text-[13px] font-bold uppercase tracking-[0.08em]">Logout</span>}
          </button>
        </div>
        {!collapsed && (
          <div className="mx-4 mb-4 mt-2 rounded-2xl border border-amber-500/25 bg-white/[0.04] px-4 py-3">
            <p className="truncate text-sm font-bold text-amber-50">{currentUser?.email || 'Restaurant User'}</p>
            <p className="mt-0.5 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-400/80">{userRole || 'User'} · Dawat Al-Haram</p>
          </div>
        )}
      </aside>
    </>
  );
};

export default Sidebar;
