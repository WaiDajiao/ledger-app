import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  CircleDollarSign,
  FileWarning,
  Folder,
  LoaderCircle,
  Receipt,
  Settings,
  Wallet
} from 'lucide-react';
import { api } from '../api';
import type { DashboardData, Project } from '@shared/types';
import { Money, PageTop } from '../App';

const formatDate = () => new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());

export function HomePage() {
  const navigate = useNavigate();
  const { data, isLoading, error } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api.get<DashboardData>('/dashboard')
  });

  if (isLoading) return <div className="page"><PageTop title="首页" /><div className="loading-block"><LoaderCircle className="spin" size={22} /> 正在汇总</div></div>;
  if (error || !data) return <div className="page"><PageTop title="首页" /><div className="form-error">首页读取失败，请刷新重试。</div></div>;

  return (
    <div className="page home-page">
      <PageTop
        title="首页"
        sub={formatDate()}
        action={<button className="icon-button" onClick={() => navigate('/settings')} aria-label="设置"><Settings size={20} /></button>}
      />
      <section className="home-intro">
        <div className="home-intro-kicker">工作台 · 全部挂账</div>
        <h1>把每一笔<br />来去记清楚。</h1>
        <p>项目、借支、支出、报销，先在本地稳稳落地。</p>
      </section>

      <button type="button" className="ledger-hero ledger-hero-action" onClick={() => navigate('/custody')} aria-label="查看可用代管资金">
        <div className="ledger-hero-label"><Wallet size={16} /> 可用代管资金</div>
        <div className="ledger-hero-amount"><span>¥</span>{(data.metrics.custodyCents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        <div className="ledger-hero-foot"><span>手里还没用完的借支款</span><span>本地 · 实时</span></div>
      </button>

      <section className="metric-ledger" aria-label="核心指标">
        <Metric label="未清借支" amount={data.metrics.outstandingCents} icon={<CircleDollarSign size={15} />} />
        <Metric label="个人垫付" amount={data.metrics.personalCents} icon={<ArrowUpRight size={15} />} onClick={() => navigate('/personal')} />
        <Metric label="缺附件" amount={data.metrics.missingCents} tone={data.metrics.missingCents ? 'danger' : ''} icon={<FileWarning size={15} />} />
        <Metric label="无发票" amount={data.metrics.noInvoiceCents} tone={data.metrics.noInvoiceCents ? 'amber' : ''} icon={<AlertTriangle size={15} />} />
        <Metric label="报销中" amount={data.metrics.reimbursingCents} icon={<Receipt size={15} />} />
        <Metric label="项目数" amount={data.projects.length} count icon={<Folder size={15} />} />
      </section>

      <section className="section">
        <SectionHead title="待办" count={data.todos.reduce((sum, item) => sum + item.count, 0)} />
        <div className="todo-ledger">
          {data.todos.map((todo) => (
            <button key={todo.key} className={`todo-cell ${todo.count ? 'has-count' : ''}`} onClick={() => navigate(`/todos/${todo.key}`)}>
              <span className="todo-cell-label">{todo.label}</span>
              <span className={`todo-cell-count ${todo.tone}`}>{todo.count}<small>项</small></span>
            </button>
          ))}
        </div>
      </section>

      <section className="section">
        <SectionHead title="项目" action="全部项目" onAction={() => navigate('/projects')} />
        {data.projects.length ? (
          <div className="project-list">
            {data.projects.slice(0, 4).map((project) => <ProjectRow key={project.id} project={project} onClick={() => navigate(`/projects/${project.id}`)} />)}
          </div>
        ) : (
          <div className="plain-empty">
            <Folder size={20} />
            <div><b>还没有项目</b><span>先建一个项目，后面所有借支和支出才有归处。</span></div>
            <button className="btn secondary compact" onClick={() => navigate('/projects/new')}>新建</button>
          </div>
        )}
      </section>

      <section className="section">
        <SectionHead title="最近支出" action="记一笔" onAction={() => navigate('/expenses')} />
        {data.recentExpenses.length ? (
          <div className="record-list">
            {data.recentExpenses.map((expense) => (
              <div className="record-row" key={expense.id}>
                <span className="record-icon"><ArrowDownLeft size={16} /></span>
                <span className="record-main"><b>{expense.merchant}</b><small>{expense.projectName} · {expense.date}</small></span>
                <span className="record-amount"><Money cents={expense.amountCents} /></span>
              </div>
            ))}
          </div>
        ) : (
          <div className="plain-empty quiet"><Receipt size={20} /><div><b>还没有支出</b><span>先用上面的“项目”把项目建起来，再记第一笔。</span></div></div>
        )}
      </section>

      <div className="page-foot"><CheckCircle2 size={13} /> 数据保存在本机 · 当前为 P2 本地版</div>
    </div>
  );
}

function Metric({ label, amount, tone = '', count = false, icon, onClick }: { label: string; amount: number; tone?: string; count?: boolean; icon: React.ReactNode; onClick?: () => void }) {
  const content = <><div className="metric-label">{icon}{label}</div><div className="metric-value">{count ? amount : <Money cents={amount} />}</div></>;
  if (onClick) return <button type="button" className={`metric action-metric ${tone}`} onClick={onClick}>{content}</button>;
  return (
    <div className={`metric ${tone}`}>{content}</div>
  );
}

function SectionHead({ title, count, action, onAction }: { title: string; count?: number; action?: string; onAction?: () => void }) {
  return (
    <div className="section-head">
      <h2>{title}{count !== undefined && <span className="section-count">{count}</span>}</h2>
      {action && <button className="section-link" onClick={onAction}>{action}</button>}
    </div>
  );
}

function ProjectRow({ project, onClick }: { project: DashboardData['projects'][number] & { summary?: { outstandingCents: number; totalExpenseCents: number } }; onClick: () => void }) {
  const summary = project.summary;
  return (
    <button className="project-row" onClick={onClick}>
      <span className="project-mark">{project.name.slice(0, 1)}</span>
      <span className="project-main"><b>{project.name}</b><small>{project.status} · 计划借款人 {project.plannedBorrowerName || '—'}</small></span>
      <span className="project-side"><b>{summary ? <Money cents={summary.outstandingCents} /> : '—'}</b><small>未清</small></span>
    </button>
  );
}
