import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { ChevronRight, LoaderCircle, Wallet } from 'lucide-react';
import { api } from '../api';
import type { ExpenseSummary } from '@shared/types';
import { Money, PageTop } from '../App';

const LABELS: Record<string, { title: string; sub: string }> = {
  missing: { title: '缺附件', sub: '没有任何附件的支出，补一个凭证后才能报销。' },
  noinvoice: { title: '无发票', sub: '有凭证但没有发票，允许提交，只做提示。' },
  ready: { title: '可报销未提交', sub: '至少有 1 个附件，但还没有加入报销单。' },
  approving: { title: '审批中', sub: '已提交、等待审批的报销单。' },
  paper: { title: '待交纸质', sub: '审批已通过，下一步处理纸质凭证。' },
  clearance: { title: '待财务清账', sub: '纸质已交，等待财务处理。' },
  personal: { title: '待收个人垫付', sub: '按收款对象查看还没收回的垫付。' },
  internal: { title: '内部待结算', sub: '跨人分摊或代付产生的内部往来。' }
};

interface TodoResponse {
  type: string;
  items: Array<Record<string, unknown>>;
}

export function TodosPage() {
  const { type = 'missing' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const label = LABELS[type] || { title: '待办', sub: '' };
  const query = useQuery({ queryKey: ['todos', type], queryFn: () => api.get<TodoResponse>(`/todos/${type}`) });
  return (
    <div className="page">
      <PageTop title={label.title} sub={label.sub} back />
      {query.isLoading && <div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取</div>}
      {query.error && <div className="form-error">待办读取失败，请刷新重试。</div>}
      {query.data && !query.data.items.length && <div className="empty-state"><div className="empty-icon">✓</div><h3>这里已经清空</h3><p>暂时没有需要处理的{label.title}。</p></div>}
      {['missing', 'noinvoice', 'ready'].includes(type) && <div className="expense-list">{(query.data?.items || []).map((item) => {
        const expense = item as unknown as ExpenseSummary;
        return <button className="expense-card" key={expense.id} onClick={() => navigate(`/expenses/${expense.id}`)}><div className="expense-card-top"><span className="category-mark">{expense.category?.slice(0, 1)}</span><span className="expense-card-main"><b>{expense.merchant}</b><small>{expense.projectName} · {expense.date}</small></span><span className="expense-amount"><Money cents={expense.totalCents} /></span><ChevronRight className="chev" size={17} /></div><div className="expense-card-foot"><span className={`status-text ${expense.attachmentState === 'missing' ? 'danger' : 'amber'}`}>{expense.attachmentState === 'missing' ? '缺附件' : expense.attachmentState === 'noInvoice' ? '无发票' : '可报销'}</span></div></button>;
      })}</div>}
      {['approving', 'paper', 'clearance'].includes(type) && <div className="expense-list">{(query.data?.items || []).map((item) => <button className="expense-card" key={String(item.id)} onClick={() => navigate(`/reimbursements/${item.id}`)}><div className="expense-card-top"><span className="category-mark receipt-mark">报</span><span className="expense-card-main"><b>{String(item.number)}</b><small>{String(item.projectName)} · {String(item.subjectName)}</small></span><span className="expense-amount"><Money cents={Number(item.claimAmountCents)} /></span><ChevronRight className="chev" size={17} /></div></button>)}</div>}
      {type === 'personal' && <div className="expense-list">{(query.data?.items || []).map((item) => <button className="expense-card" key={String(item.targetId)} onClick={() => navigate('/personal')}><div className="expense-card-top"><span className="category-mark"><Wallet size={16} /></span><span className="expense-card-main"><b>{String(item.targetName)}</b><small>{String((item.entries as unknown[] | undefined)?.length || 0)} 笔垫付</small></span><span className="expense-amount"><Money cents={Number(item.outstandingCents)} /></span><ChevronRight className="chev" size={17} /></div></button>)}</div>}
      {type === 'internal' && <div className="expense-list">{(query.data?.items || []).map((item) => <div className="expense-card" key={String(item.id)}><div className="expense-card-top"><span className="category-mark">往</span><span className="expense-card-main"><b>{String(item.payerName)} → {String(item.payeeName)}</b><small>{String(item.reason || '内部往来')}</small></span><span className="expense-amount"><Money cents={Number(item.amountCents)} /></span></div><div className="inline-actions"><button className="btn secondary compact" onClick={async () => { await api.post(`/internal/${item.id}/settle`, {}); await queryClient.invalidateQueries({ queryKey: ['todos', type] }); await queryClient.invalidateQueries({ queryKey: ['personal'] }); await queryClient.invalidateQueries({ queryKey: ['dashboard'] }); await queryClient.invalidateQueries({ queryKey: ['custody'] }); }}>标记已结算</button><button className="btn gray compact" onClick={async () => { await api.post(`/internal/${item.id}/ignore`, {}); await queryClient.invalidateQueries({ queryKey: ['todos', type] }); await queryClient.invalidateQueries({ queryKey: ['personal'] }); await queryClient.invalidateQueries({ queryKey: ['dashboard'] }); }}>忽略</button></div></div>)}</div>}
    </div>
  );
}
