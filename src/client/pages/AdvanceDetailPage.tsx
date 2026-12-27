import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowDownLeft, LoaderCircle, Plus, Wallet } from 'lucide-react';
import { api } from '../api';
import type { AdvanceDetail } from '@shared/types';
import { Money, PageTop } from '../App';

const STATUS_LABEL: Record<string, string> = {
  waiting: '待放款', partial: '部分到账', using: '使用中', cleared: '已清账', refund: '待退余款', void: '已作废'
};

export function AdvanceDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const query = useQuery({ queryKey: ['advance', id], queryFn: () => api.get<AdvanceDetail>(`/advances/${id}`), enabled: Boolean(id) });
  if (query.isLoading) return <div className="page"><PageTop title="借支详情" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取</div></div>;
  if (query.error || !query.data) return <div className="page"><PageTop title="借支详情" back /><div className="form-error">借支单不存在或读取失败。</div></div>;
  const advance = query.data;
  const remaining = Math.max(0, advance.amountCents - advance.receivedCents);
  const voided = advance.status === 'void';
  const canVoidAdvance = !voided && advance.receipts.length === 0 && advance.clearances.length === 0;

  async function invalidateAll() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['advance', id] }),
      queryClient.invalidateQueries({ queryKey: ['advances'] }),
      queryClient.invalidateQueries({ queryKey: ['project', advance.projectId] }),
      queryClient.invalidateQueries({ queryKey: ['project-advances', advance.projectId] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      queryClient.invalidateQueries({ queryKey: ['custody'] }),
      queryClient.invalidateQueries({ queryKey: ['todos'] })
    ]);
  }
  async function voidAdvance() {
    if (!window.confirm('确认作废这笔借支？作废后不再计入未清借支和代管资金，记录会保留备查。')) return;
    setBusyId('advance');
    setError('');
    try {
      await api.post(`/advances/${advance.id}/void`, {});
      await invalidateAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '作废失败');
    } finally {
      setBusyId('');
    }
  }
  async function voidReceipt(receiptId: string, amountCents: number) {
    if (!window.confirm(`确认作废这笔 ${(amountCents / 100).toFixed(2)} 元的到账记录？作废后会扣回对应可用代管资金，记录会保留备查。`)) return;
    setBusyId(receiptId);
    setError('');
    try {
      await api.post(`/advances/${advance.id}/receipts/${receiptId}/void`, {});
      await invalidateAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : '作废到账记录失败');
    } finally {
      setBusyId('');
    }
  }

  return (
    <div className="page">
      <PageTop title="借支详情" sub={advance.purpose} back />
      <section className="detail-hero">
        <div className="detail-hero-label">挂账人 · {advance.debtorName}　<span className="inline-badge">{STATUS_LABEL[advance.status] || advance.status}</span></div>
        <div className="detail-hero-amount"><span>¥</span>{(advance.amountCents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        {advance.note && <div className="detail-hero-subtitle">备注：{advance.note}</div>}
        <div className="detail-hero-foot"><span>已到账 <b><Money cents={advance.receivedCents} /></b></span><span>未清 <b><Money cents={advance.outstandingCents} /></b></span></div>
      </section>
      {voided && <div className="notice danger">这笔借支已作废，不再计入未清借支和可用代管资金，记录保留备查。</div>}
      <section className="stat-grid">
        <div className="stat-cell"><div className="stat-label">已清账</div><div className="stat-value"><Money cents={advance.clearedCents} /></div></div>
        <div className="stat-cell"><div className="stat-label">该人可用代管资金</div><div className={`stat-value ${advance.custodyBalanceCents < 0 ? 'danger' : ''}`}><Money cents={advance.custodyBalanceCents} /></div></div>
      </section>
      <section className="section">
        <div className="section-head"><h2>到账记录 <span className="section-count">{advance.receipts.length}</span></h2>{!voided && <button className="section-link" onClick={() => navigate(`/advances/${advance.id}/receipts/new`)}>登记到账</button>}</div>
        {advance.receipts.length ? (
          <div className="record-list">
            {advance.receipts.map((receipt) => (
              <div className="record-row" key={receipt.id}>
                <span className="record-icon"><ArrowDownLeft size={16} /></span>
                <span className="record-main"><b>{receipt.method} · <Money cents={receipt.amountCents} /></b><small>{receipt.date} · {receipt.account || '未填账户'}</small></span>
                {!voided && <button className="btn gray compact" onClick={() => voidReceipt(receipt.id, receipt.amountCents)} disabled={Boolean(busyId)}>{busyId === receipt.id ? '作废中…' : '作废'}</button>}
              </div>
            ))}
          </div>
        ) : <div className="plain-empty quiet"><Wallet size={20} /><div><b>还没有到账记录</b><span>可以分多笔登记，系统按挂账人汇总可用代管资金。</span></div></div>}
      </section>
      <section className="section">
        <div className="section-head"><h2>清账记录</h2></div>
        {advance.clearances.length ? <div className="record-list">{advance.clearances.map((clearance) => (
          <div className="record-row" key={clearance.id}><span className="record-icon"><CheckIcon /></span><span className="record-main"><b>冲借支 <Money cents={clearance.offsetCents} /></b><small>{clearance.date} · {clearance.note || '财务清账'}</small></span></div>
        ))}</div> : <div className="plain-empty quiet"><Wallet size={20} /><div><b>暂无清账记录</b><span>报销单财务处理后，会从这里冲减借支。</span></div></div>}
      </section>
      {error && <div className="form-error">{error}</div>}
      <div className="form-actions wrap">
        <button className="btn gray" onClick={() => navigate(`/custody`)}>查看可用余额</button>
        {!voided && <button className="btn secondary" onClick={() => navigate(`/advances/${advance.id}/edit`)}>编辑借支</button>}
        {canVoidAdvance && <button className="btn gray" onClick={voidAdvance} disabled={Boolean(busyId)}>{busyId === 'advance' ? '作废中…' : '作废借支'}</button>}
        {!voided && <button className="btn primary" onClick={() => navigate(`/advances/${advance.id}/receipts/new`)}><Plus size={18} /> 登记到账</button>}
      </div>
    </div>
  );
}

function CheckIcon() {
  return <span className="check-dot">✓</span>;
}
