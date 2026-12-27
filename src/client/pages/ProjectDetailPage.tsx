import { useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { ChevronRight, LoaderCircle, Plus, Receipt, Wallet } from 'lucide-react';
import { api } from '../api';
import type { Advance, ExpenseSummary, Project, ReimbursementSummary } from '@shared/types';
import { Money, PageTop } from '../App';

interface ProjectDetail extends Project {
  summary: {
    totalAdvanceCents: number;
    totalExpenseCents: number;
    outstandingCents: number;
    missingCents: number;
    noInvoiceCents: number;
    invoiceCents: number;
    reimbursingCents: number;
  };
}
interface Paged<T> { items: T[]; page: { page: number; pageSize: number; total: number } }
const PAGE_SIZE = 50;
const ADVANCE_STATUS: Record<string, string> = { waiting: '待放款', partial: '部分到账', using: '使用中', cleared: '已清账', refund: '待退余款', void: '已作废' };
const EXPENSE_STATUS: Record<string, string> = { missing: '缺附件', ready: '可报销', reimbursing: '报销中', settled: '已结算', void: '已作废' };
const nextPage = <T,>(last: Paged<T>) => last.page.page * last.page.pageSize < last.page.total ? last.page.page + 1 : undefined;

export function ProjectDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const { data, isLoading, error } = useQuery({ queryKey: ['project', id], queryFn: () => api.get<ProjectDetail>(`/projects/${id}`), enabled: Boolean(id) });
  const advances = useInfiniteQuery({
    queryKey: ['project-advances', id],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.get<Paged<Advance>>(`/advances?projectId=${id}&page=${pageParam}&pageSize=${PAGE_SIZE}`),
    enabled: Boolean(id),
    getNextPageParam: nextPage
  });
  const expenses = useInfiniteQuery({
    queryKey: ['project-expenses', id],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.get<Paged<ExpenseSummary>>(`/expenses?projectId=${id}&page=${pageParam}&pageSize=${PAGE_SIZE}`),
    enabled: Boolean(id),
    getNextPageParam: nextPage
  });
  const reimbursements = useInfiniteQuery({
    queryKey: ['project-reimbursements', id],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.get<Paged<ReimbursementSummary>>(`/reimbursements?projectId=${id}&page=${pageParam}&pageSize=${PAGE_SIZE}`),
    enabled: Boolean(id),
    getNextPageParam: nextPage
  });

  if (isLoading) return <div className="page"><PageTop title="项目详情" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取</div></div>;
  if (error || !data) return <div className="page"><PageTop title="项目详情" back /><div className="form-error">项目不存在或读取失败。</div></div>;
  const summary = data.summary;
  const archived = data.status === '已归档';
  const advanceItems = advances.data?.pages.flatMap((page) => page.items) ?? [];
  const expenseItems = expenses.data?.pages.flatMap((page) => page.items) ?? [];
  const reimbursementItems = reimbursements.data?.pages.flatMap((page) => page.items) ?? [];
  const advanceTotal = advances.data?.pages[0]?.page.total ?? advanceItems.length;
  const expenseTotal = expenses.data?.pages[0]?.page.total ?? expenseItems.length;
  const reimbursementTotal = reimbursements.data?.pages[0]?.page.total ?? reimbursementItems.length;

  async function toggleArchive() {
    if (!window.confirm(archived
      ? '确认恢复该项目？恢复后状态变为「进行中」，可以继续新增借支和支出。'
      : '确认归档该项目？归档后首页不再显示，也不能新增借支和支出，历史记录会保留。')) return;
    setBusy(true);
    setActionError('');
    try {
      await api.patch(`/projects/${data!.id}`, { status: archived ? '进行中' : '已归档', expectedVersion: data!.version });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['project', id] }),
        queryClient.invalidateQueries({ queryKey: ['projects'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['todos'] })
      ]);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <PageTop title={data.name} sub={`${data.status} · 计划借款人 ${data.plannedBorrowerName || '—'}`} back action={<button className="icon-button" onClick={() => navigate('/projects/new')} aria-label="新增项目"><Plus size={20} /></button>} />
      {archived && <div className="notice">项目已归档，可查看和编辑项目信息；恢复后才可继续新增借支、支出和报销。</div>}
      <section className="detail-hero">
        <div className="detail-hero-label">项目未清借支</div>
        <div className="detail-hero-amount"><span>¥</span>{(summary.outstandingCents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        <div className="detail-hero-foot"><span>借支 <b><Money cents={summary.totalAdvanceCents} /></b></span><span>支出 <b><Money cents={summary.totalExpenseCents} /></b></span></div>
      </section>
      <section className="stat-grid">
        <Stat label="有发票金额" cents={summary.invoiceCents} />
        <Stat label="无发票金额" cents={summary.noInvoiceCents} tone={summary.noInvoiceCents ? 'amber' : ''} />
        <Stat label="缺附件金额" cents={summary.missingCents} tone={summary.missingCents ? 'danger' : ''} />
        <Stat label="报销中金额" cents={summary.reimbursingCents} />
      </section>
      {data.note && <div className="muted-line"><b>备注：</b>{data.note}</div>}

      <section className="section">
        <div className="section-head"><h2>借支 <span className="section-count">{advanceTotal}</span></h2>{!archived && <button className="section-link" onClick={() => navigate(`/advances/new?project=${data.id}`)}>新增借支</button>}</div>
        {advanceItems.length ? <div className="record-list">{advanceItems.map((advance) => <button className="record-row record-button" key={advance.id} onClick={() => navigate(`/advances/${advance.id}`)}><span className="record-icon"><Wallet size={16} /></span><span className="record-main"><b>{advance.purpose} · <Money cents={advance.amountCents} /></b><small>{advance.debtorName} · {ADVANCE_STATUS[advance.status] || advance.status} · 未清 <Money cents={advance.outstandingCents} /></small></span><ChevronRight className="chev" size={16} /></button>)}</div> : <EmptyLine text="还没有借支" />}
        {advances.hasNextPage && <button className="btn secondary block field-gap" onClick={() => advances.fetchNextPage()} disabled={advances.isFetchingNextPage}>{advances.isFetchingNextPage ? '加载中…' : `加载更多借支（${advanceItems.length} / ${advanceTotal}）`}</button>}
      </section>

      <section className="section">
        <div className="section-head"><h2>支出 <span className="section-count">{expenseTotal}</span></h2>{!archived && <button className="section-link" onClick={() => navigate(`/expenses/new?project=${data.id}`)}>记支出</button>}</div>
        {expenseItems.length ? <div className="record-list">{expenseItems.map((expense) => <button className="record-row record-button" key={expense.id} onClick={() => navigate(`/expenses/${expense.id}`)}><span className="record-icon"><Receipt size={16} /></span><span className="record-main"><b>{expense.merchant} · <Money cents={expense.totalCents} /></b><small>{expense.date} · {EXPENSE_STATUS[expense.status] || expense.status} · {expense.attachmentState === 'missing' ? '缺附件' : expense.attachmentState === 'noInvoice' ? '无发票' : '有发票'}</small></span><ChevronRight className="chev" size={16} /></button>)}</div> : <EmptyLine text="还没有支出" />}
        {expenses.hasNextPage && <button className="btn secondary block field-gap" onClick={() => expenses.fetchNextPage()} disabled={expenses.isFetchingNextPage}>{expenses.isFetchingNextPage ? '加载中…' : `加载更多支出（${expenseItems.length} / ${expenseTotal}）`}</button>}
      </section>

      <section className="section">
        <div className="section-head"><h2>报销 <span className="section-count">{reimbursementTotal}</span></h2>{!archived && <button className="section-link" onClick={() => navigate(`/reimbursements/new?project=${data.id}`)}>新建报销</button>}</div>
        {reimbursementItems.length ? <div className="record-list">{reimbursementItems.map((item) => <button className="record-row record-button" key={item.id} onClick={() => navigate(`/reimbursements/${item.id}`)}><span className="record-icon"><Receipt size={16} /></span><span className="record-main"><b>{item.number} · <Money cents={item.claimAmountCents} /></b><small>{item.subjectName} · {item.statusLabel}</small></span><ChevronRight className="chev" size={16} /></button>)}</div> : <EmptyLine text="还没有报销" />}
        {reimbursements.hasNextPage && <button className="btn secondary block field-gap" onClick={() => reimbursements.fetchNextPage()} disabled={reimbursements.isFetchingNextPage}>{reimbursements.isFetchingNextPage ? '加载中…' : `加载更多报销（${reimbursementItems.length} / ${reimbursementTotal}）`}</button>}
      </section>
      {actionError && <div className="form-error">{actionError}</div>}
      <div className="form-actions stack">
        <button className="btn secondary" onClick={() => navigate(`/projects/${data.id}/edit`)}>编辑项目</button>
        <button className="btn gray" onClick={toggleArchive} disabled={busy}>{busy ? '处理中…' : archived ? '恢复项目' : '归档项目'}</button>
      </div>
      <div className="page-foot">项目汇总实时计算 · 数据保存在本机</div>
    </div>
  );
}

function Stat({ label, cents, tone = '' }: { label: string; cents: number; tone?: string }) {
  return <div className="stat-cell"><div className="stat-label">{label}</div><div className={`stat-value ${tone}`}><Money cents={cents} /></div></div>;
}

function EmptyLine({ text }: { text: string }) {
  return <div className="plain-empty quiet">{text}</div>;
}
