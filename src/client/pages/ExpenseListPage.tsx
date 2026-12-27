import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, LoaderCircle, Plus, Receipt } from 'lucide-react';
import { api } from '../api';
import type { ExpenseSummary } from '@shared/types';
import { Money, PageTop } from '../App';

interface ExpensesResponse { items: ExpenseSummary[]; page: { page: number; pageSize: number; total: number } }
const FILTERS = [
  { key: '', label: '全部' },
  { key: 'missing', label: '缺附件' },
  { key: 'noInvoice', label: '无发票' },
  { key: 'invoiced', label: '有发票' },
  { key: 'void', label: '已作废' }
];
const PAGE_SIZE = 50;

export function ExpenseListPage() {
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const query = useInfiniteQuery({
    queryKey: ['expenses', filter],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ page: String(pageParam), pageSize: String(PAGE_SIZE) });
      if (filter === 'void') params.set('status', 'void');
      else if (filter) params.set('attachment', filter);
      return api.get<ExpensesResponse>(`/expenses?${params.toString()}`);
    },
    getNextPageParam: (last) => last.page.page * last.page.pageSize < last.page.total ? last.page.page + 1 : undefined
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.page.total ?? 0;
  return (
    <div className="page">
      <PageTop title="支出" sub={query.data ? `共 ${total} 笔` : undefined} action={<button className="icon-button" onClick={() => navigate('/expenses/new')} aria-label="记一笔支出"><Plus size={21} /></button>} />
      <div className="filter-chips">
        {FILTERS.map((item) => <button key={item.key} className={`filter-chip ${filter === item.key ? 'active' : ''}`} onClick={() => setFilter(item.key)}>{item.label}</button>)}
      </div>
      {query.isLoading && <div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取支出</div>}
      {query.error && <div className="form-error">支出读取失败，请刷新重试。</div>}
      {query.data && !items.length && (
        <div className="empty-state">
          <div className="empty-icon"><Receipt size={24} /></div>
          <h3>{filter ? '这里没有支出' : '还没有支出'}</h3>
          <p>{filter ? '换一个筛选条件，或先记一笔。' : '先记下第一笔支出，附件可以稍后补。'}</p>
          <button className="btn primary" onClick={() => navigate('/expenses/new')}>记一笔支出</button>
        </div>
      )}
      <div className="expense-list">
        {items.map((expense) => (
          <button className="expense-card" key={expense.id} onClick={() => navigate(`/expenses/${expense.id}`)}>
            <div className="expense-card-top">
              <span className="category-mark">{expense.category.slice(0, 1)}</span>
              <span className="expense-card-main"><b>{expense.merchant}</b><small>{expense.projectName} · {expense.date}</small></span>
              <span className="expense-amount"><Money cents={expense.totalCents} /></span>
              <ChevronRight className="chev" size={17} />
            </div>
            <div className="expense-card-foot">
              <span className={`status-text ${expense.attachmentState === 'missing' ? 'danger' : expense.attachmentState === 'noInvoice' ? 'amber' : 'green'}`}>
                {expense.attachmentState === 'missing' ? '缺附件' : expense.attachmentState === 'noInvoice' ? '无发票' : '有发票'}
              </span>
              <span className="status-text muted">{expense.status === 'ready' ? '可报销' : expense.status === 'reimbursing' ? '报销中' : expense.status === 'settled' ? '已结算' : expense.status === 'missing' ? '待补附件' : '已作废'}</span>
            </div>
          </button>
        ))}
      </div>
      {query.hasNextPage && (
        <button className="btn secondary block field-gap" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {query.isFetchingNextPage ? '加载中…' : `加载更多（已显示 ${items.length} / 共 ${total} 笔）`}
        </button>
      )}
    </div>
  );
}
