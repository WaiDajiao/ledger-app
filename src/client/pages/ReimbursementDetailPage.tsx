import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, useParams } from 'react-router-dom';
import { CheckCircle2, LoaderCircle, RotateCcw, XCircle } from 'lucide-react';
import { api } from '../api';
import type { Person, ReimbursementSummary } from '@shared/types';
import { Money, PageTop } from '../App';
import { formatLocalDate, formatLocalDateTime, todayLocal } from '../date';

interface Detail extends ReimbursementSummary {
  items: Array<Record<string, unknown>>;
  expenses: Array<{ id: string; merchant: string; date: string; totalCents: number; splits: Array<Record<string, unknown>> }>;
  timeline: Array<{ id: string; status: string; note: string | null; createdAt: string }>;
  internal: Array<Record<string, unknown>>;
  settlement: { offsetCents: number; paymentCents: number; method: string; date: string; note: string | null } | null;
}

const FLOW = [
  ['draft', '草稿'], ['approving', '审批中'], ['approved', '已批准'], ['paper', '已交纸质'], ['cleared', '已清账']
];

const ROLLBACK: Record<string, { target: string; hint: string }> = {
  approving: { target: '草稿', hint: '将撤回本次提交，报销单回到草稿状态。' },
  approved: { target: '审批中', hint: '将撤销审批通过记录，报销单回到审批中。' },
  paper: { target: '已批准', hint: '将撤销纸质确认（含“无需纸质”标记），报销单回到已批准。' },
  cleared: { target: '已交纸质', hint: '即反清账：会撤销清账记录、冲借支和待结算。' }
};

export function ReimbursementDetailPage() {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['reimbursement', id], queryFn: () => api.get<Detail>(`/reimbursements/${id}`), enabled: Boolean(id) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offset, setOffset] = useState('');
  const [payment, setPayment] = useState('0');
  const [payeeId, setPayeeId] = useState('');
  const [clearNote, setClearNote] = useState('');
  const people = useQuery({ queryKey: ['people'], queryFn: () => api.get<Person[]>('/people') });

  async function action(path: string, body: unknown = {}) {
    setBusy(true);
    setError('');
    try {
      await api.post(`/reimbursements/${id}/${path}`, body);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reimbursement', id] }),
        queryClient.invalidateQueries({ queryKey: ['reimbursements'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['expense'] }),
        queryClient.invalidateQueries({ queryKey: ['expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['eligible-expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['project'] }),
        queryClient.invalidateQueries({ queryKey: ['project-expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['project-reimbursements'] }),
        queryClient.invalidateQueries({ queryKey: ['custody'] }),
        queryClient.invalidateQueries({ queryKey: ['personal'] }),
        queryClient.invalidateQueries({ queryKey: ['todos'] })
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  if (query.isLoading) return <div className="page"><PageTop title="报销详情" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取</div></div>;
  if (query.error || !query.data) return <div className="page"><PageTop title="报销详情" back /><div className="form-error">报销单不存在或读取失败。</div></div>;
  const item = query.data;
  if (item.status === 'draft') return <Navigate to={`/reimbursements/${item.id}/edit`} replace />;
  const step = item.status === 'rejected' ? -1 : Math.max(0, FLOW.findIndex(([key]) => key === item.status));
  const rollback = ROLLBACK[item.status];
  return (
    <div className="page">
      <PageTop title="报销详情" sub={item.number} back />
      <section className="detail-hero">
        <div className="detail-hero-label">{item.projectName} · 报销主体 {item.subjectName}</div>
        <div className="detail-hero-amount"><span>¥</span>{(item.claimAmountCents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        <div className="detail-hero-subtitle">公司报销金额 · 实际支出 <Money cents={item.actualCents} />{item.personalContributionCents ? ` · 个人承担 ${(item.personalContributionCents / 100).toFixed(2)}` : ''}</div>
        <div className="detail-hero-foot"><span>{item.statusLabel}</span><span>创建 {formatLocalDate(item.createdAt)}</span></div>
      </section>
      {item.rejectReason && <div className="notice danger"><XCircle size={16} /> 已驳回：{item.rejectReason}</div>}
      {item.status !== 'rejected' && (
        <div className="flow-steps">
          {FLOW.map(([key, label], index) => <div className={`flow-step ${index < step ? 'done' : index === step ? 'current' : ''}`} key={key}><span>{label}</span></div>)}
        </div>
      )}
      <section className="section">
        <div className="section-head"><h2>包含支出 <span className="section-count">{item.expenses.length}</span></h2></div>
        <div className="record-list">
          {item.expenses.map((expense) => <div className="record-row" key={expense.id}><span className="record-icon"><ReceiptIcon /></span><span className="record-main"><b>{expense.merchant}</b><small>{expense.date} · 实际支出 <Money cents={expense.totalCents} /></small></span></div>)}
        </div>
      </section>
      <section className="section">
        <div className="section-head"><h2>状态时间线</h2></div>
        <div className="timeline-list">
          {item.timeline.map((event) => <div className="timeline-row" key={event.id}><span className="timeline-dot" /><span className="timeline-main"><b>{event.note || event.status}</b><small>{formatLocalDateTime(event.createdAt)}</small></span></div>)}
        </div>
      </section>
      {item.status === 'paper' && (
        <section className="clear-card">
          <div className="section-head"><h2>财务清账</h2></div>
          <div className="field-grid"><div><label className="field-label">冲借支</label><div className="money-input compact"><span>¥</span><input inputMode="decimal" value={offset} onChange={(event) => setOffset(event.target.value)} placeholder="0.00" /></div></div><div><label className="field-label">打款</label><div className="money-input compact"><span>¥</span><input inputMode="decimal" value={payment} onChange={(event) => setPayment(event.target.value)} placeholder="0.00" /></div></div></div>
          <label className="field-label">打款收款人</label>
          <select className="text-input" value={payeeId} onChange={(event) => setPayeeId(event.target.value)}><option value="">不需要打款</option>{people.data?.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
          <label className="field-label">备注</label><input className="text-input" value={clearNote} onChange={(event) => setClearNote(event.target.value)} placeholder="例如：冲减本人借支" />
          <button className="btn primary block field-gap" onClick={() => action('clear', { method: Number(payment) > 0 ? (Number(offset) > 0 ? 'both' : 'payment') : 'offset', offsetCents: Math.round(Number(offset || 0) * 100), paymentCents: Math.round(Number(payment || 0) * 100), payeeId: payeeId || undefined, date: todayLocal(), note: clearNote })} disabled={busy || !((Number(offset) || 0) + (Number(payment) || 0) > 0)}>确认清账</button>
        </section>
      )}
      {item.settlement && <div className="notice green"><CheckCircle2 size={16} /> 已清账：冲借支 <Money cents={item.settlement.offsetCents} /> · 打款 <Money cents={item.settlement.paymentCents} /></div>}
      {error && <div className="form-error">{error}</div>}
      <div className="form-actions stack">
        {item.status === 'rejected' && <button className="btn primary" onClick={() => action('submit')} disabled={busy}>提交报销</button>}
        {item.status === 'approving' && <button className="btn primary" onClick={() => action('approve')} disabled={busy}>审批通过</button>}
        {item.status === 'approved' && <button className="btn primary" onClick={() => action('confirm-paper')} disabled={busy}>确认纸质已交</button>}
        {rollback && <button className="btn gray" onClick={() => { if (window.confirm(`确认回退到「${rollback.target}」？${rollback.hint}`)) void action('rollback', { from: item.status }); }} disabled={busy}><RotateCcw size={16} /> 回退到{rollback.target}</button>}
      </div>
    </div>
  );
}

function ReceiptIcon() {
  return <span className="receipt-glyph">收</span>;
}
