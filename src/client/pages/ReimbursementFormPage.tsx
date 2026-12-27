import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { LoaderCircle } from 'lucide-react';
import { api } from '../api';
import type { ExpenseSummary, Person, Project, ReimbursementSummary } from '@shared/types';
import { parseMoneyToCents } from '@shared/money';
import { Money, PageTop } from '../App';

interface ProjectsResponse { items: Project[] }
interface ReimbursementDetail extends ReimbursementSummary {
  expenses: Array<{ id: string; merchant?: string }>;
}

export function ReimbursementFormPage() {
  const params = useSearchParams()[0];
  const { id = '' } = useParams();
  const editing = Boolean(id);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectsResponse>('/projects') });
  const people = useQuery({ queryKey: ['people'], queryFn: () => api.get<Person[]>('/people') });
  const detail = useQuery({
    queryKey: ['reimbursement', id],
    queryFn: () => api.get<ReimbursementDetail>(`/reimbursements/${id}`),
    enabled: editing
  });
  const [initialized, setInitialized] = useState(!editing);
  const [projectId, setProjectId] = useState(editing ? '' : (params.get('project') || ''));
  const [subjectId, setSubjectId] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [claim, setClaim] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [checkedExisting, setCheckedExisting] = useState(false);
  const [removedExpenses, setRemovedExpenses] = useState<string[]>([]);
  const [leaving, setLeaving] = useState(false);
  const eligible = useQuery({
    queryKey: ['eligible-expenses', projectId, id],
    queryFn: () => api.get<ExpenseSummary[]>(`/expenses/eligible?projectId=${encodeURIComponent(projectId)}${editing ? `&reimbursementId=${encodeURIComponent(id)}` : ''}`),
    enabled: Boolean(projectId) && (!editing || initialized)
  });
  const project = projects.data?.items.find((item) => item.id === projectId);
  const actual = eligible.data?.filter((expense) => selected.includes(expense.id)).reduce((sum, expense) => sum + expense.totalCents, 0) || 0;
  const claimCents = claim === '' ? actual : parseMoneyToCents(claim);
  const validClaim = Number.isFinite(claimCents) && claimCents >= 0 && claimCents <= actual;
  const personal = validClaim ? actual - claimCents : 0;

  useEffect(() => {
    if (!editing || initialized || !detail.data || detail.data.status !== 'draft') return;
    setProjectId(detail.data.projectId);
    setSubjectId(detail.data.subjectId);
    setSelected([...new Set(detail.data.expenses.map((expense) => expense.id))]);
    setClaim((detail.data.claimAmountCents / 100).toFixed(2));
    setInitialized(true);
  }, [editing, initialized, detail.data]);
  useEffect(() => {
    if (!editing || !initialized || checkedExisting || !eligible.data || !detail.data) return;
    if (detail.data.projectId !== projectId) return;
    const validIds = new Set(eligible.data.map((expense) => expense.id));
    const missing = detail.data.expenses.filter((expense) => !validIds.has(expense.id));
    if (missing.length) {
      setSelected((current) => current.filter((expenseId) => validIds.has(expenseId)));
      setRemovedExpenses(missing.map((expense) => expense.merchant || expense.id));
    }
    setCheckedExisting(true);
  }, [editing, initialized, checkedExisting, eligible.data, detail.data, projectId]);
  useEffect(() => {
    if (editing) return;
    if (!projectId && projects.data?.items[0]) setProjectId(projects.data.items[0].id);
  }, [editing, projectId, projects.data]);
  useEffect(() => {
    if (editing) return;
    if (project && !subjectId) setSubjectId(project.plannedBorrowerId);
  }, [editing, project, subjectId]);
  useEffect(() => {
    if (editing) return;
    const preset = params.get('expense');
    if (preset && eligible.data?.some((expense) => expense.id === preset) && !selected.includes(preset)) {
      setSelected([preset]);
    }
  }, [editing, eligible.data, params, selected]);

  function toggle(expenseId: string) {
    setSaved('');
    setSelected((current) => current.includes(expenseId) ? current.filter((item) => item !== expenseId) : [...current, expenseId]);
  }
  async function submit(mode: 'draft' | 'submit') {
    setError('');
    setSaved('');
    if (!projectId) return setError('请选择项目');
    if (!selected.length) return setError('请至少勾选一笔支出');
    if (!validClaim) return setError('公司报销金额必须在 0 和实际支出之间');
    setBusy(true);
    try {
      const payload = {
        projectId,
        subjectId: subjectId || project?.plannedBorrowerId,
        expenseIds: selected,
        claimAmountCents: claimCents,
        mode,
        ...(editing && detail.data ? { expectedVersion: detail.data.version } : {})
      };
      const reimbursement = editing
        ? await api.patch<ReimbursementSummary>(`/reimbursements/${id}`, payload)
        : await api.post<ReimbursementSummary>('/reimbursements', payload);
      if (editing && mode === 'submit') {
        setLeaving(true);
        queryClient.removeQueries({ queryKey: ['reimbursement', id] });
        queryClient.removeQueries({ queryKey: ['eligible-expenses', projectId, id] });
        navigate(`/reimbursements/${reimbursement.id}`);
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: ['reimbursements'] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
          queryClient.invalidateQueries({ queryKey: ['expenses'] }),
          queryClient.invalidateQueries({ queryKey: ['expense'] }),
          queryClient.invalidateQueries({ queryKey: ['project'] }),
          queryClient.invalidateQueries({ queryKey: ['project-expenses'] }),
          queryClient.invalidateQueries({ queryKey: ['project-reimbursements'] }),
          queryClient.invalidateQueries({ queryKey: ['todos'] })
        ]);
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reimbursements'] }),
        queryClient.invalidateQueries({ queryKey: ['reimbursement', reimbursement.id] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['eligible-expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['expense'] }),
        queryClient.invalidateQueries({ queryKey: ['project'] }),
        queryClient.invalidateQueries({ queryKey: ['project-expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['project-reimbursements'] }),
        queryClient.invalidateQueries({ queryKey: ['todos'] })
      ]);
      if (editing && mode === 'draft') {
        setSaved('草稿已保存，可继续修改或提交报销。');
        return;
      }
      navigate(`/reimbursements/${reimbursement.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : editing ? '保存报销草稿失败' : '新建报销失败');
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    if (leaving) return <div className="page"><PageTop title="报销详情" /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在提交报销</div></div>;
    if (detail.isLoading) return <div className="page"><PageTop title="编辑报销单" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取草稿</div></div>;
    if (detail.error || !detail.data) return <div className="page"><PageTop title="编辑报销单" back /><div className="form-error">报销草稿不存在或读取失败。</div></div>;
    if (detail.data.status !== 'draft') return <div className="page"><PageTop title="编辑报销单" back /><div className="form-error">只有草稿状态的报销单可以编辑。</div></div>;
    if (!initialized) return <div className="page"><PageTop title="编辑报销单" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取草稿</div></div>;
  }

  return (
    <div className="page">
      <PageTop
        title={editing ? '编辑报销单' : '新建报销'}
        sub={editing ? `修改草稿 ${detail.data?.number ?? ''} · 可重新选择项目、支出、报销主体与金额` : '先选项目，再勾选至少有 1 个附件的支出'}
        back
      />
      <div className="form-sheet">
        <label className="field-label" htmlFor="reimb-project">项目</label>
        <select id="reimb-project" className="text-input" value={projectId} onChange={(event) => { setProjectId(event.target.value); setSelected([]); setSubjectId(''); setClaim(''); setSaved(''); setError(''); setRemovedExpenses([]); setCheckedExisting(true); }}>
          <option value="">请选择项目</option>
          {projects.data?.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>

        <div className="section-head split-heading"><h2>勾选可报销支出 <span className="section-count">{selected.length}</span></h2></div>
        {removedExpenses.length > 0 && <div className="notice danger">有支出已作废或缺附件，保存草稿时会从这张报销单移除：{removedExpenses.join('、')}</div>}
        {eligible.isLoading && <div className="loading-block"><LoaderCircle className="spin" size={19} /> 正在找可报销支出</div>}
        {eligible.error && <div className="form-error">可报销支出读取失败：{eligible.error instanceof Error ? eligible.error.message : '请刷新重试'}</div>}
        {eligible.data && !eligible.data.length && <div className="plain-empty quiet">这个项目暂时没有可报销支出。支出至少要有 1 个附件。</div>}
        <div className="eligible-list">
          {eligible.data?.map((expense) => (
            <button type="button" key={expense.id} className={`eligible-row ${selected.includes(expense.id) ? 'selected' : ''}`} onClick={() => toggle(expense.id)}>
              <span className={`check-box ${selected.includes(expense.id) ? 'checked' : ''}`}>{selected.includes(expense.id) ? '✓' : ''}</span>
              <span className="record-main"><b>{expense.merchant}</b><small>{expense.date} · {expense.attachmentState === 'noInvoice' ? '无发票（提示）' : '有发票'}</small></span>
              <Money cents={expense.totalCents} />
            </button>
          ))}
        </div>

        <label className="field-label" htmlFor="reimb-subject">报销主体</label>
        <select id="reimb-subject" className="text-input" value={subjectId || project?.plannedBorrowerId || ''} onChange={(event) => { setSubjectId(event.target.value); setSaved(''); }}>
          {people.data?.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
        <div className="field-hint">财务清账时只冲该主体在本项目的未清借支。</div>

        <div className="reimb-summary">
          <div className="flex-between"><span>实际支出总额</span><b><Money cents={actual} /></b></div>
          <label className="field-label" htmlFor="reimb-claim">公司报销金额</label>
          <div className="money-input"><span>¥</span><input id="reimb-claim" inputMode="decimal" value={claim === '' ? (actual ? (actual / 100).toFixed(2) : '') : claim} onChange={(event) => { setClaim(event.target.value); setSaved(''); }} placeholder="0.00" /></div>
          <div className="flex-between muted-line"><span>个人承担（自动）</span><b className={personal ? 'amber' : 'green'}><Money cents={personal} /></b></div>
        </div>

        {error && <div className="form-error">{error}</div>}
        {saved && <div className="form-ok">{saved}</div>}
        <div className="form-actions">
          <button type="button" className="btn gray" onClick={() => editing ? navigate('/reimbursements') : navigate(-1)} disabled={busy}>取消</button>
          <button type="button" className="btn secondary" onClick={() => submit('draft')} disabled={busy || eligible.isLoading || Boolean(eligible.error)}>{editing ? '保存修改' : '保存草稿'}</button>
          <button type="button" className="btn primary" onClick={() => submit('submit')} disabled={busy || eligible.isLoading || Boolean(eligible.error)}>提交报销</button>
        </div>
      </div>
    </div>
  );
}
