import { FormEvent, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { LoaderCircle, Plus, Trash2 } from 'lucide-react';
import { api } from '../api';
import { ApiError } from '@shared/api';
import type { ExpenseDetail, ExpenseSummary, Person, Project } from '@shared/types';
import { parseMoneyToCents } from '@shared/money';
import { PageTop } from '../App';
import { todayLocal } from '../date';
import { FilePicker, type UploadedFile } from '../components/FilePicker';

const CATEGORIES = ['采购', '餐饮', '交通', '住宿', '服务', '办公', '通讯', '其他'];
const FUNDING_LABELS: Array<{ key: 'personal' | 'custody' | 'other'; label: string }> = [
  { key: 'personal', label: '我的钱' },
  { key: 'custody', label: '可用代管资金' },
  { key: 'other', label: '其他' }
];

interface ProjectsResponse { items: Project[] }
interface SplitDraft { bearerId: string; amount: string }

export function ExpenseFormPage() {
  const { id } = useParams();
  const editing = Boolean(id);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectsResponse>('/projects') });
  const people = useQuery({ queryKey: ['people'], queryFn: () => api.get<Person[]>('/people') });
  const detail = useQuery({
    queryKey: ['expense', id],
    queryFn: () => api.get<ExpenseDetail>(`/expenses/${id}`),
    enabled: editing
  });
  const [initialized, setInitialized] = useState(!editing);
  const [projectId, setProjectId] = useState(editing ? '' : (params.get('project') || ''));
  const [amount, setAmount] = useState('');
  const [merchant, setMerchant] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [category, setCategory] = useState('办公');
  const [note, setNote] = useState('');
  const [fundingType, setFundingType] = useState<'personal' | 'custody' | 'other'>('personal');
  const [fundingPersonId, setFundingPersonId] = useState('');
  const [payerName, setPayerName] = useState('');
  const [splits, setSplits] = useState<SplitDraft[]>([]);
  const [invoiceFiles, setInvoiceFiles] = useState<UploadedFile[]>([]);
  const [voucherFiles, setVoucherFiles] = useState<UploadedFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const versionRef = useRef<number | undefined>(undefined);

  const locked = editing && Boolean(detail.data?.amountLocked);
  const selectedProject = projects.data?.items.find((project) => project.id === projectId);
  const self = people.data?.find((person) => person.isSelf);
  const effectiveSplits = splits.length ? splits : selectedProject ? [{ bearerId: selectedProject.plannedBorrowerId, amount }] : [];
  const splitTotal = effectiveSplits.reduce((sum, row) => sum + (parseMoneyToCents(row.amount) || 0), 0);
  const total = parseMoneyToCents(amount) || 0;
  const diff = total - splitTotal;
  const canSubmit = locked ? Boolean(merchant.trim()) : total > 0 && Boolean(merchant.trim()) && splitTotal === total;
  const fundingPerson = fundingPersonId ? people.data?.find((person) => person.id === fundingPersonId) : self;

  function applyDetail(data: ExpenseDetail) {
    versionRef.current = data.version;
    setProjectId(data.projectId);
    setAmount((data.totalCents / 100).toFixed(2));
    setMerchant(data.merchant);
    setDate(data.date);
    setCategory(CATEGORIES.includes(data.category) ? data.category : '其他');
    setNote(data.note ?? '');
    const first = data.splits[0];
    setFundingType(first?.payerType ?? 'personal');
    setFundingPersonId(first?.payerType === 'custody' ? (first.payerId || '') : '');
    setPayerName(first?.payerType === 'other' ? first.payerName : '');
    setSplits(data.splits.map((split) => ({ bearerId: split.bearerId, amount: (split.amountCents / 100).toFixed(2) })));
  }

  useEffect(() => {
    if (editing) window.scrollTo(0, 0);
  }, [editing]);

  useEffect(() => {
    if (!editing || initialized || !detail.data) return;
    applyDetail(detail.data);
    setInitialized(true);
  }, [editing, initialized, detail.data]);

  useEffect(() => {
    if (editing) return;
    if (!projectId && projects.data?.items[0]) {
      const first = projects.data.items[0];
      setProjectId(first.id);
      setSplits([{ bearerId: first.plannedBorrowerId, amount: '' }]);
    }
  }, [editing, projectId, projects.data]);

  function updateAmount(value: string) {
    setAmount(value);
    if (!splits.length) return;
    if (splits.length === 1) setSplits([{ ...splits[0], amount: value }]);
  }
  function setProject(nextId: string) {
    setProjectId(nextId);
    if (editing) return;
    const project = projects.data?.items.find((item) => item.id === nextId);
    if (project) setSplits([{ bearerId: project.plannedBorrowerId, amount }]);
  }
  function updateSplit(index: number, field: keyof SplitDraft, value: string) {
    setSplits(splits.map((row, i) => i === index ? { ...row, [field]: value } : row));
  }
  function addSplit() {
    const used = new Set(effectiveSplits.map((row) => row.bearerId));
    const candidate = people.data?.find((person) => !used.has(person.id)) || people.data?.[0];
    if (!candidate) return;
    setSplits([...effectiveSplits, { bearerId: candidate.id, amount: '' }]);
  }
  function removeSplit(index: number) {
    if (effectiveSplits.length <= 1) return;
    setSplits(effectiveSplits.filter((_, i) => i !== index));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (!projectId) return setError('请选择项目');
    if (!date) return setError('请选择日期');
    if (!locked && fundingType === 'custody' && !fundingPerson?.id) return setError('请选择使用谁的可用代管资金');
    if (!canSubmit) return setError(locked ? '请填写事项 / 商户' : '请填写金额、事项，并让分摊合计等于支出总额');
    setBusy(true);
    try {
      if (editing) {
        const payload: Record<string, unknown> = {
          date, category, merchant, note, expectedVersion: versionRef.current
        };
        if (!locked) {
          payload.projectId = projectId;
          payload.totalCents = total;
          payload.funding = { type: fundingType, personId: fundingType === 'custody' ? fundingPerson?.id : undefined, payerName };
          payload.splits = effectiveSplits.map((row) => ({ bearerId: row.bearerId, amountCents: parseMoneyToCents(row.amount) }));
        }
        const saved = await api.patch<ExpenseSummary>(`/expenses/${id}`, payload);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['expense', id] }),
          queryClient.invalidateQueries({ queryKey: ['expenses'] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
          queryClient.invalidateQueries({ queryKey: ['projects'] }),
          queryClient.invalidateQueries({ queryKey: ['project'] }),
          queryClient.invalidateQueries({ queryKey: ['project-expenses'] }),
          queryClient.invalidateQueries({ queryKey: ['custody'] }),
          queryClient.invalidateQueries({ queryKey: ['personal'] }),
          queryClient.invalidateQueries({ queryKey: ['vouchers'] }),
          queryClient.invalidateQueries({ queryKey: ['todos'] }),
          queryClient.invalidateQueries({ queryKey: ['eligible-expenses'] }),
          queryClient.invalidateQueries({ queryKey: ['reimbursement'] })
        ]);
        navigate(`/expenses/${saved.id}`);
        return;
      }
      const files = [
        ...invoiceFiles.map((file) => ({ fileId: file.id, kind: 'invoice' as const })),
        ...voucherFiles.map((file) => ({ fileId: file.id, kind: 'voucher' as const }))
      ];
      const expense = await api.post<ExpenseDetail>('/expenses', {
        projectId, date, totalCents: total, category, merchant, note: note.trim() || undefined,
        funding: { type: fundingType, personId: fundingType === 'custody' ? fundingPerson?.id : undefined, payerName },
        splits: effectiveSplits.map((row) => ({ bearerId: row.bearerId, amountCents: parseMoneyToCents(row.amount) })),
        files
      });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      await queryClient.invalidateQueries({ queryKey: ['expenses'] });
      navigate(`/expenses/${expense.id}`);
    } catch (err) {
      if (editing && err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        await queryClient.invalidateQueries({ queryKey: ['expense', id] });
        const latest = queryClient.getQueryData<ExpenseDetail>(['expense', id]);
        if (latest) versionRef.current = latest.version;
        setError('支出信息已被其他操作修改，已读取最新版本，请确认内容后再点一次保存');
      } else if (editing && err instanceof ApiError && err.code === 'EXPENSE_AMOUNT_LOCKED') {
        await queryClient.invalidateQueries({ queryKey: ['expense', id] });
        const latest = queryClient.getQueryData<ExpenseDetail>(['expense', id]);
        if (latest) applyDetail(latest);
        setError(err.message);
      } else {
        if (editing && err instanceof ApiError && ['EXPENSE_VOIDED', 'NOT_FOUND'].includes(err.code)) {
          await queryClient.invalidateQueries({ queryKey: ['expense', id] });
        }
        setError(err instanceof Error ? err.message : editing ? '保存支出修改失败' : '保存支出失败');
      }
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    if (detail.isLoading) return <div className="page"><PageTop title="编辑支出" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取支出</div></div>;
    if (detail.error || !detail.data) return <div className="page"><PageTop title="编辑支出" back /><div className="form-error">支出不存在或读取失败。</div></div>;
    if (detail.data.status === 'void') return <div className="page"><PageTop title="编辑支出" back /><div className="form-error">这笔支出已作废，不能修改。</div></div>;
    if (!initialized) return <div className="page"><PageTop title="编辑支出" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取支出</div></div>;
  }

  const projectMissingFromList = editing && projectId && !projects.data?.items.some((project) => project.id === projectId);

  return (
    <div className="page">
      <PageTop
        title={editing ? '编辑支出' : '记一笔支出'}
        sub={editing
          ? (locked ? '金额、项目、出资和分摊已锁定，仅可修改日期、类别、事项和备注' : '可修改金额、项目、日期、类别、事项、出资、分摊和备注')
          : '先填金额，其他可以稍后补'}
        back
      />
      {locked && <div className="notice">{detail.data?.amountLockedReason || '金额、项目、出资和分摊已锁定，不能修改。'}</div>}
      <form className="form-sheet" onSubmit={submit}>
        <div className="money-hero">
          <div className="money-hero-label">支出金额 <span>*</span></div>
          <div className="money-hero-input"><span>¥</span><input inputMode="decimal" value={amount} onChange={(event) => updateAmount(event.target.value)} placeholder="0.00" autoFocus={!editing} disabled={locked} /></div>
        </div>

        <div className="field-grid">
          <div>
            <label className="field-label" htmlFor="expense-project">项目 <span>*</span></label>
            <select id="expense-project" className="text-input" value={projectId} disabled={locked} onChange={(event) => setProject(event.target.value)}>
              {editing && <option value="">请选择项目</option>}
              {projectMissingFromList && <option value={projectId}>{selectedProject?.name || detail.data?.projectName || projectId}</option>}
              {projects.data?.items.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </div>
          <div><label className="field-label" htmlFor="expense-date">日期</label><input id="expense-date" className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></div>
        </div>
        <label className="field-label" htmlFor="expense-merchant">事项 / 商户 <span>*</span></label>
        <input id="expense-merchant" className="text-input" value={merchant} onChange={(event) => setMerchant(event.target.value)} placeholder="例如：广告制作费" maxLength={120} />

        <label className="field-label">类别</label>
        <div className="category-grid">{CATEGORIES.map((item) => <button type="button" key={item} className={`category-button ${category === item ? 'active' : ''}`} onClick={() => setCategory(item)}>{item}</button>)}</div>

        <label className="field-label">出资方式</label>
        <div className="segmented">{FUNDING_LABELS.map((item) => <button type="button" key={item.key} className={fundingType === item.key ? 'active' : ''} onClick={() => setFundingType(item.key)} disabled={locked}>{item.label}</button>)}</div>
        {fundingType === 'custody' && <select className="text-input field-gap" value={fundingPerson?.id || ''} onChange={(event) => setFundingPersonId(event.target.value)} disabled={locked}>{people.data?.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>}
        {fundingType === 'other' && <input className="text-input field-gap" value={payerName} onChange={(event) => setPayerName(event.target.value)} placeholder="例如：客户垫付、其他同事代付" disabled={locked} />}
        {fundingType === 'personal' && <div className="field-hint">用我的钱支付，会形成“个人垫付待收回”。</div>}

        <div className="section-head split-heading"><h2>成本分摊</h2><span className={`split-status ${diff === 0 && total > 0 ? 'ok' : 'bad'}`}>{total <= 0 ? '先填金额' : diff === 0 ? '合计一致' : diff > 0 ? `还差 ¥${(diff / 100).toFixed(2)}` : `超出 ¥${(-diff / 100).toFixed(2)}`}</span></div>
        <div className="split-list">
          {effectiveSplits.map((split, index) => (
            <div className="split-row" key={`${split.bearerId}-${index}`}>
              <select className="text-input" value={split.bearerId} disabled={locked} onChange={(event) => updateSplit(index, 'bearerId', event.target.value)}>{people.data?.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
              <div className="money-input compact"><span>¥</span><input inputMode="decimal" value={split.amount} disabled={locked} onChange={(event) => updateSplit(index, 'amount', event.target.value)} placeholder="0.00" /></div>
              <button type="button" className="icon-button tiny" onClick={() => removeSplit(index)} aria-label="删除分摊" disabled={locked}><Trash2 size={15} /></button>
            </div>
          ))}
        </div>
        <button type="button" className="add-line" onClick={addSplit} disabled={locked}><Plus size={15} /> 添加分摊人</button>

        <div className="section-head split-heading"><h2>附件</h2><span className="field-hint">{editing ? '在详情页管理' : '至少 1 个才能报销'}</span></div>
        {editing
          ? <div className="field-hint">附件请回到支出详情页添加、移除或改分类，这里不修改附件。</div>
          : <>
              <FilePicker label="添加发票" files={invoiceFiles} onChange={setInvoiceFiles} hint="发票会标蓝，缺少发票时只提示“无发票”，不拦截。" />
              <FilePicker label="添加凭证" files={voucherFiles} onChange={setVoucherFiles} />
            </>}

        <label className="field-label" htmlFor="expense-note">备注</label>
        <textarea id="expense-note" className="text-input textarea" rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="选填" maxLength={500} />

        {error && <div className="form-error">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn gray" onClick={() => (editing ? navigate(`/expenses/${id}`) : navigate(-1))} disabled={busy}>取消</button>
          <button type="submit" className="btn primary" disabled={busy || !canSubmit}>{busy ? <><LoaderCircle className="spin" size={18} /> 保存中</> : editing ? '保存修改' : '保存支出'}</button>
        </div>
      </form>
    </div>
  );
}
