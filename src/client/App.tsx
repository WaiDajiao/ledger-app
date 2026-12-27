import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  ChevronLeft,
  ChevronRight,
  Folder,
  Home,
  LoaderCircle,
  Plus,
  Receipt,
  Wallet,
  Paperclip
} from 'lucide-react';
import { api } from './api';
import { ApiError } from '@shared/api';
import type { SessionInfo } from '@shared/types';
import { LoginPage } from './pages/LoginPage';
import { HomePage } from './pages/HomePage';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectFormPage } from './pages/ProjectFormPage';
import { ProjectDetailPage } from './pages/ProjectDetailPage';
import { SettingsPage } from './pages/SettingsPage';
import { AdvanceFormPage } from './pages/AdvanceFormPage';
import { AdvanceDetailPage } from './pages/AdvanceDetailPage';
import { ReceiptFormPage } from './pages/ReceiptFormPage';
import { ExpenseListPage } from './pages/ExpenseListPage';
import { ExpenseFormPage } from './pages/ExpenseFormPage';
import { ExpenseDetailPage } from './pages/ExpenseDetailPage';
import { ReimbursementListPage } from './pages/ReimbursementListPage';
import { ReimbursementFormPage } from './pages/ReimbursementFormPage';
import { ReimbursementDetailPage } from './pages/ReimbursementDetailPage';
import { CustodyPage } from './pages/CustodyPage';
import { PersonalPage } from './pages/PersonalPage';
import { VouchersPage } from './pages/VouchersPage';
import { TodosPage } from './pages/TodosPage';

export function App() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get<SessionInfo>('/auth/me')
  });

  const [authExpired, setAuthExpired] = useState(false);
  useEffect(() => {
    const onUnauthorized = () => {
      setAuthExpired(true);
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'me' });
    };
    window.addEventListener('ledger:unauthorized', onUnauthorized);
    return () => window.removeEventListener('ledger:unauthorized', onUnauthorized);
  }, [queryClient]);

  if (!authExpired && me.isLoading) {
    return <div className="boot-screen"><LoaderCircle className="spin" size={22} /> 正在打开账本</div>;
  }

  const loggedOut = authExpired || (!me.data && me.error instanceof ApiError && me.error.status === 401);
  if (loggedOut || !me.data) {
    return (
      <LoginPage
        onLoggedIn={(session) => {
          setAuthExpired(false);
          queryClient.setQueryData(['me'], session);
          queryClient.invalidateQueries();
          navigate(location.pathname === '/login' ? '/' : location.pathname, { replace: true });
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      <div className="app-scroll">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/new" element={<ProjectFormPage />} />
          <Route path="/projects/:id/edit" element={<ProjectFormPage />} />
          <Route path="/projects/:id" element={<ProjectDetailPage />} />
          <Route path="/advances/new" element={<AdvanceFormPage />} />
          <Route path="/advances/:id/edit" element={<AdvanceFormPage />} />
          <Route path="/advances/:id" element={<AdvanceDetailPage />} />
          <Route path="/advances/:id/receipts/new" element={<ReceiptFormPage />} />
          <Route path="/expenses" element={<ExpenseListPage />} />
          <Route path="/expenses/new" element={<ExpenseFormPage />} />
          <Route path="/expenses/:id/edit" element={<ExpenseFormPage />} />
          <Route path="/expenses/:id" element={<ExpenseDetailPage />} />
          <Route path="/reimbursements" element={<ReimbursementListPage />} />
          <Route path="/reimbursements/new" element={<ReimbursementFormPage />} />
          <Route path="/reimbursements/:id/edit" element={<ReimbursementFormPage />} />
          <Route path="/reimbursements/:id" element={<ReimbursementDetailPage />} />
          <Route path="/custody" element={<CustodyPage />} />
          <Route path="/personal" element={<PersonalPage />} />
          <Route path="/vouchers" element={<VouchersPage />} />
          <Route path="/todos/:type" element={<TodosPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
      <BottomNav path={location.pathname} onNavigate={navigate} />
    </div>
  );
}

function BottomNav({ path, onNavigate }: { path: string; onNavigate: (path: string) => void }) {
  const active = path === '/' ? 'home'
    : path.startsWith('/projects') ? 'projects'
      : path.startsWith('/reimbursements') ? 'reimbursements'
        : path.startsWith('/vouchers') ? 'vouchers'
          : path === '/settings' ? 'settings' : '';
  return (
    <nav className="tabbar" aria-label="主导航">
      <button className={`tab-item ${active === 'home' ? 'active' : ''}`} onClick={() => onNavigate('/')}>
        <Home size={21} /><span>首页</span>
      </button>
      <button className={`tab-item ${active === 'projects' ? 'active' : ''}`} onClick={() => onNavigate('/projects')}>
        <Folder size={21} /><span>项目</span>
      </button>
      <button className="tab-fab" onClick={() => onNavigate('/expenses/new')} aria-label="记一笔支出">
        <Plus size={24} />
      </button>
      <button className={`tab-item ${active === 'reimbursements' ? 'active' : ''}`} onClick={() => onNavigate('/reimbursements')}>
        <Receipt size={21} /><span>报销</span>
      </button>
      <button className={`tab-item ${active === 'vouchers' ? 'active' : ''}`} onClick={() => onNavigate('/vouchers')}>
        <Paperclip size={21} /><span>凭证</span>
      </button>
    </nav>
  );
}

export function PageTop({ title, sub, back = false, action }: { title: string; sub?: string; back?: boolean; action?: React.ReactNode }) {
  const navigate = useNavigate();
  return (
    <header className="page-top">
      {back && (
        <button className="icon-button" onClick={() => navigate(-1)} aria-label="返回">
          <ChevronLeft size={21} />
        </button>
      )}
      <div className="page-top-main">
        <div className="page-title">{title}</div>
        {sub && <div className="page-sub">{sub}</div>}
      </div>
      {action}
    </header>
  );
}

export function EmptyAction({ icon, title, description, actionText, onAction }: {
  icon: React.ReactNode; title: string; description: string; actionText?: string; onAction?: () => void;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      <p>{description}</p>
      {actionText && onAction && <button className="btn secondary" onClick={onAction}>{actionText}<ChevronRight size={15} /></button>}
    </div>
  );
}

export function Money({ cents, plain = false }: { cents: number; plain?: boolean }) {
  return <span className="money">{plain ? '' : '¥'}{(cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>;
}
