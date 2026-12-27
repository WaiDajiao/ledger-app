import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { LoaderCircle } from 'lucide-react';
import { api } from '../api';
import type { AdvanceDetail } from '@shared/types';
import { parseMoneyToCents } from '@shared/money';
import { PageTop } from '../App';
import { todayLocal } from '../date';

const METHODS = ['公司直转我', '组长转我', '现金', '其他'];

export function ReceiptFormPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['advance', id], queryFn: () => api.get<AdvanceDetail>(`/advances/${id}`), enabled: Boolean(id) });
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [method, setMethod] = useState(METHODS[0]);
  const [account, setAccount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const remaining = query.data ? Math.max(0, query.data.amountCents - query.data.receivedCents) : 0;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const cents = parseMoneyToCents(amount);
    if (!Number.isFinite(cents) || cents <= 0) return setError('请输入正确的到账金额');
    setBusy(true);
    setError('');
    try {
      await api.post(`/advances/${id}/receipts`, { amountCents: cents, date, method, account, deposited: true, note });
      await queryClient.invalidateQueries({ queryKey: ['advance', id] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      navigate(`/advances/${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存到账失败');
    } finally {
      setBusy(false);
    }
  }

  if (query.isLoading) return <div className="page"><PageTop title="登记到账" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取</div></div>;
  if (!query.data) return <div className="page"><PageTop title="登记到账" back /><div className="form-error">借支单不存在。</div></div>;
  return (
    <div className="page">
      <PageTop title="登记到账" sub={`${query.data.purpose} · 未收到账 ${(remaining / 100).toFixed(2)} 元`} back />
      <form className="form-sheet" onSubmit={submit}>
        <label className="field-label" htmlFor="receipt-amount">到账金额 <span>*</span></label>
        <div className="money-input"><span>¥</span><input id="receipt-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder={(remaining / 100).toFixed(2)} autoFocus /></div>
        <div className="field-grid">
          <div><label className="field-label" htmlFor="receipt-date">到账日期</label><input id="receipt-date" className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></div>
          <div><label className="field-label" htmlFor="receipt-method">到账方式</label><select id="receipt-method" className="text-input" value={method} onChange={(event) => setMethod(event.target.value)}>{METHODS.map((item) => <option key={item}>{item}</option>)}</select></div>
        </div>
        <label className="field-label" htmlFor="receipt-account">收款账户</label>
        <input id="receipt-account" className="text-input" value={account} onChange={(event) => setAccount(event.target.value)} placeholder="例如：招商银行 · 尾号 8821" />
        <label className="field-label" htmlFor="receipt-note">备注</label>
        <textarea id="receipt-note" className="text-input textarea" rows={3} value={note} onChange={(event) => setNote(event.target.value)} placeholder="选填，例如：组长先借后转" />
        {error && <div className="form-error">{error}</div>}
        <div className="form-actions"><button type="button" className="btn gray" onClick={() => navigate(-1)}>取消</button><button className="btn primary" disabled={busy}>{busy ? <><LoaderCircle className="spin" size={18} /> 保存中</> : '保存到账记录'}</button></div>
      </form>
    </div>
  );
}
