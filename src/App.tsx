import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { AuthProvider } from './contexts/AuthContext';
import { DataProvider } from './contexts/DataContext';
import ProtectedRoute from './components/layout/ProtectedRoute';
import TopNav from './components/layout/TopNav';
import ConnectivityBadge from './components/ui/ConnectivityBadge';
import PwaUpdatePrompt from './components/ui/PwaUpdatePrompt';
import { SyncEngine } from './components/sync/SyncEngine';
import RecurringRunner from './components/bills/RecurringRunner';

// Pages
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import NewSale from './pages/NewSale';
import Sales from './pages/Sales';
import Customers from './pages/Customers';

import Expenses from './pages/Expenses';
import Reports from './pages/Reports';
import Settings from './pages/Settings';
import ManageCash from './pages/ManageCash';
import Recipes from './pages/Recipes';
import ChartOfAccounts from './pages/ChartOfAccounts';
import InventoryItems from './pages/InventoryItems';
import Finance from './pages/Finance';
import Vendors from './pages/Vendors';
import StaffFood from './pages/StaffFood';
import MenuPrices from './pages/MenuPrices';

const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return (
    <div className="flex flex-col min-h-screen">
      <TopNav />
      <main className="flex-1 w-full p-4 lg:p-8 overflow-x-hidden">
        <div className="max-w-[1600px] mx-auto">
          {children}
        </div>
      </main>
      <ConnectivityBadge />
      <SyncEngine />
      <RecurringRunner />
    </div>
  );
};

function App() {
  return (
    <AuthProvider>
      <DataProvider>
        <Router>
          <Toaster position="top-right" toastOptions={{
            style: {
              background: '#1d1710',
              color: '#f7efdb',
              border: '1px solid rgba(212,175,90,.45)',
              borderRadius: '14px',
              boxShadow: '0 18px 40px -18px rgba(0,0,0,.65)',
            },
          }} />
          <PwaUpdatePrompt />
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Login initialView="signup" />} />
            <Route path="/register" element={<Login initialView="signup" />} />
            
            {/* POS (New Sale) is the homepage */}
            <Route path="/" element={
              <ProtectedRoute>
                <Layout><NewSale /></Layout>
              </ProtectedRoute>
            } />
            
            <Route path="/dashboard" element={
              <ProtectedRoute requiredRole="admin">
                <Layout><Dashboard /></Layout>
              </ProtectedRoute>
            } />
            {/* Removed vape-shop sections (Talha, 2026-12-17): inventory is
                managed via Chart of Accounts / Recipes / Expenses.
                Old links redirect; underlying data and inventory_logs
                writes are kept for audit. */}
            <Route path="/stock" element={<Navigate to="/chart-of-accounts" replace />} />
            
            <Route path="/sales/new" element={
              <ProtectedRoute>
                <Layout><NewSale /></Layout>
              </ProtectedRoute>
            } />
            
            <Route path="/sales" element={
              <ProtectedRoute>
                <Layout><Sales /></Layout>
              </ProtectedRoute>
            } />
            
            <Route path="/customers" element={
              <ProtectedRoute>
                <Layout><Customers /></Layout>
              </ProtectedRoute>
            } />
            
            
            <Route path="/recipes" element={
              <ProtectedRoute requiredRole="admin">
                <Layout><Recipes /></Layout>
              </ProtectedRoute>
            } />
            
            <Route path="/chart-of-accounts" element={
              <ProtectedRoute requiredRole="admin">
                <Layout><ChartOfAccounts /></Layout>
              </ProtectedRoute>
            } />

            <Route path="/inventory-items" element={
              <ProtectedRoute requiredRole="admin">
                <Layout><InventoryItems /></Layout>
              </ProtectedRoute>
            } />

            <Route path="/expenses" element={
              <ProtectedRoute>
                <Layout><Expenses /></Layout>
              </ProtectedRoute>
            } />
            
            <Route path="/reports/detailed" element={
              <ProtectedRoute requiredRole="admin">
                <Layout><Reports /></Layout>
              </ProtectedRoute>
            } />
            <Route path="/inventory-logs" element={<Navigate to="/chart-of-accounts" replace />} />
            <Route path="/transfers" element={<Navigate to="/dashboard" replace />} />

            <Route path="/finance" element={
              <ProtectedRoute requiredRole="admin">
                <Layout><Finance /></Layout>
              </ProtectedRoute>
            } />

            <Route path="/staff-food" element={
              <ProtectedRoute>
                <Layout><StaffFood /></Layout>
              </ProtectedRoute>
            } />

            <Route path="/menu-prices" element={
              <ProtectedRoute requiredRole="admin">
                <Layout><MenuPrices /></Layout>
              </ProtectedRoute>
            } />

            <Route path="/vendors" element={
              <ProtectedRoute>
                <Layout><Vendors /></Layout>
              </ProtectedRoute>
            } />

            <Route path="/cash" element={
              <ProtectedRoute requiredRole="admin">
                <Layout><ManageCash /></Layout>
              </ProtectedRoute>
            } />

            <Route path="/settings" element={
              <ProtectedRoute requiredRole="admin">
                <Layout><Settings /></Layout>
              </ProtectedRoute>
            } />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Router>
      </DataProvider>
    </AuthProvider>
  );
}

export default App;
