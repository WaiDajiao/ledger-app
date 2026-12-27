import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Wallet } from 'lucide-react';
import { api } from '../api';
import { parseMoneyToCents } from '@shared/money';
import { Money, PageTop } from '../App';
import { todayLocal } from '../date';

interface PersonalEntry {
  splitId: string; expenseId: string; merchant: string; date: string;
  projectId: string; projectName: string; amountCents: number; selfBorneCents: number; recoverableCents: number;
}
interface PersonalGroup {
  targetId: string; targetType: 'company' | 'person'; targetName: string;
  recoverableCents: number; recoveredCents: number; outstandingCents: number; entries: PersonalEntry[];
}
interface PersonalData {
  totalCents: number;
  groups: PersonalGroup[];
  recoveries: Array<{ id: string; targetId: string; targetType: string; amountCents: number; date: string; note: string | null }>;
}

export function PersonalPage() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['personal'], queryFn: () => api.get<PersonalData>('/personal') });
  const [target, setTarget] = useState<PersonalGroup | null>(null);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!target) return;
    const cents = parseMoneyToCents(amount);
    if (!Number.isFinite(cents) || cents <= 0) return setError('请输入正确的收回金额');
    setBusy(true);
    setError('');
    try {
      await api.post('/personal/recoveries', { targetId: target.targetId, amountCents: cents, date, note });
      await queryClient.invalidateQueries({ queryKey: ['personal'] });
      setTarget(null); setAmount(''); setNote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '记录收回失败');
    } finally {
      setBusy(false);
    }
  }

  if (query.isLoading) return <div className="page"><PageTop title="个人垫付" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取</div></div>;
  if (query.error || !query.data) return <div className="page"><PageTop title="个人垫付" back /><div className="form-error">个人垫付读取失败。</div></div>;
  const data = query.data;
  return (
    <div className="page">
      <PageTop title="个人垫付" sub="我用自己的钱垫付后，还要找谁收回来" back />
      <section className="detail-hero">
        <div className="detail-hero-label">待收回总额</div>
        <div className="detail-hero-amount"><span>¥</span>{(data.totalCents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        <div className="detail-hero-foot"><span>按收款对象分组</span><span>{data.groups.length} 组</span></div>
      </section>
      <section className="section">
        <div className="section-head"><h2>按收款对象</h2></div>
        {data.groups.length ? data.groups.map((group) => (
          <div className="personal-group" key={group.targetId}>
            <div className="flex-between">
              <div><b>{group.targetName}</b><div className="field-hint">{group.entries.length} 笔垫付 · 已收回 <Money cents={group.recoveredCents} /></div></div>
              <div className="right-align"><b className={group.outstandingCents ? 'amber' : 'green'}><Money cents={group.outstandingCents} /></b><small>待收回</small></div>
            </div>
            <div className="divider" />
            {group.entries.slice(0, 4).map((entry) => (
              <div className="personal-entry" key={entry.splitId}><span><b>{entry.merchant}</b><small>{entry.projectName} · {entry.date}</small></span><Money cents={entry.recoverableCents} /></div>
            ))}
            {group.outstandingCents > 0 && <button className="btn secondary compact field-gap" onClick={() => { setTarget(group); setAmount((group.outstandingCents / 100).toFixed(2)); }}>记录收回</button>}
          </div>
        )) : <div className="plain-empty quiet"><Wallet size={20} /><div><b>还没有个人垫付</b><span>用“我的钱”支付支出后，这里会自动形成待收回。</span></div></div>}
      </section>
      {target && (
        <form className="clear-card" onSubmit={submit}>
          <div className="section-head"><h2>记录收回 · {target.targetName}</h2></div>
          <label className="field-label">收回金额</label>
          <div className="money-input"><span>¥</span><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} autoFocus /></div>
          <div className="field-grid"><div><label className="field-label">日期</label><input className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></div><div><label className="field-label">备注</label><input className="text-input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="例如：组长私人转账" /></div></div>
          {error && <div className="form-error">{error}</div>}
          <div className="form-actions"><button type="button" className="btn gray" onClick={() => setTarget(null)}>取消</button><button className="btn primary" disabled={busy}>{busy ? '保存中' : '确认收回'}</button></div>
        </form>
      )}
      <section className="section">
        <div className="section-head"><h2>收回记录</h2></div>
        {data.recoveries.length ? <div className="record-list">{data.recoveries.map((item) => <div className="record-row" key={item.id}><span className="record-icon"><Wallet size={16} /></span><span className="record-main"><b>{data.groups.find((group) => group.targetId === item.targetId)?.targetName || (item.targetId === 'company' ? '公司' : item.targetId)} · 收回垫付</b><small>{item.date} · {item.note || '手动记录'}</small></span><span className="record-amount green">+<Money cents={item.amountCents} /></span></div>)}</div> : <div className="plain-empty quiet">暂无收回记录</div>}
      </section>
    </div>
  );
}
