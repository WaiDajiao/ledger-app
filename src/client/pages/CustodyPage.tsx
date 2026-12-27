import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Wallet } from 'lucide-react';
import { api } from '../api';
import { Money, PageTop } from '../App';
import { parseMoneyToCents } from '@shared/money';
import { todayLocal } from '../date';

interface CustodyData {
  totalCents: number;
  people: Array<{ id: string; name: string; isSelf: boolean; receivedCents: number; spentCents: number; returnedCents: number; balanceCents: number }>;
  transactions: Array<{ id: string; personId: string; type: string; title: string; sub: string; date: string; amountCents: number }>;
}

export function CustodyPage() {
  const query = useQuery({ queryKey: ['custody'], queryFn: () => api.get<CustodyData>('/custody') });
  const queryClient = useQueryClient();
  const [personId, setPersonId] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [method, setMethod] = useState('银行转账');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const cents = parseMoneyToCents(amount);
    if (!personId) return setError('请选择人员');
    if (!Number.isFinite(cents) || cents <= 0) return setError('请输入正确的金额');
    setBusy(true); setError('');
    try {
      await api.post('/returns', { personId, amountCents: cents, date, method, note });
      await queryClient.invalidateQueries({ queryKey: ['custody'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setAmount(''); setNote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally { setBusy(false); }
  }
  if (query.isLoading) return <div className="page"><PageTop title="可用代管资金" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取</div></div>;
  if (query.error || !query.data) return <div className="page"><PageTop title="可用代管资金" back /><div className="form-error">可用代管资金读取失败。</div></div>;
  const data = query.data;
  return (
    <div className="page">
      <PageTop title="可用代管资金" sub="手里还没用完、可继续用于项目支出的借支款" back />
      <section className="detail-hero">
        <div className="detail-hero-label">全部挂账人可用代管资金</div>
        <div className="detail-hero-amount"><span>¥</span>{(data.totalCents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        <div className="detail-hero-foot"><span>到账累计</span><span>支出 / 退还后余额</span></div>
      </section>
      <section className="section">
        <div className="section-head"><h2>按人查看</h2></div>
        <div className="project-list">
          {data.people.map((person) => <div className="project-row" key={person.id}><span className="person-mini">{person.name.slice(0, 1)}</span><span className="project-main"><b>{person.name}</b><small>到账 <Money cents={person.receivedCents} /> · 支出 <Money cents={person.spentCents} /> · 退还 <Money cents={person.returnedCents} /></small></span><span className="project-side"><b className={person.balanceCents < 0 ? 'danger-text' : ''}><Money cents={person.balanceCents} /></b><small>可用余额</small></span></div>)}
        </div>
      </section>
      <section className="section">
        <div className="section-head"><h2>资金流水 <span className="section-count">{data.transactions.length}</span></h2></div>
        {data.transactions.length ? <div className="record-list">{data.transactions.slice(0, 50).map((tx) => <div className="record-row" key={`${tx.type}-${tx.id}`}><span className="record-icon"><Wallet size={16} /></span><span className="record-main"><b>{tx.title}</b><small>{tx.sub} · {tx.date}</small></span><span className={`record-amount ${tx.amountCents > 0 ? 'green' : ''}`}>{tx.amountCents > 0 ? '+' : ''}<Money cents={tx.amountCents} /></span></div>)}</div> : <div className="plain-empty quiet"><Wallet size={20} /><div><b>还没有资金流水</b><span>登记借支到账后，这里会自动汇总。</span></div></div>}
      </section>
      <form className="clear-card" onSubmit={submit}>
        <div className="section-head"><h2>退还 / 转出</h2></div>
        <div className="field-hint">只有实际退还或转出，才减少可用代管资金。</div>
        <label className="field-label">人员</label>
        <select className="text-input" value={personId} onChange={(event) => setPersonId(event.target.value)}><option value="">请选择</option>{data.people.map((person) => <option key={person.id} value={person.id}>{person.name} · 余额 {((person.balanceCents) / 100).toFixed(2)}</option>)}</select>
        <div className="field-grid"><div><label className="field-label">金额</label><div className="money-input"><span>¥</span><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" /></div></div><div><label className="field-label">日期</label><input className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></div></div>
        <label className="field-label">方式</label><select className="text-input" value={method} onChange={(event) => setMethod(event.target.value)}>{['银行转账', '现金', '其他'].map((item) => <option key={item}>{item}</option>)}</select>
        <label className="field-label">备注</label><input className="text-input" value={note} onChange={(event) => setNote(event.target.value)} placeholder="例如：项目结束退还剩余备用金" />
        {error && <div className="form-error">{error}</div>}
        <button className="btn secondary block field-gap" disabled={busy}>{busy ? '保存中' : '确认退还 / 转出'}</button>
      </form>
    </div>
  );
}
