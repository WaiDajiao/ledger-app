import { FormEvent, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { LoaderCircle, Plus } from 'lucide-react';
import { api } from '../api';
import { ApiError } from '@shared/api';
import type { Advance, AdvanceDetail, Person, Project } from '@shared/types';
import { parseMoneyToCents } from '@shared/money';
import { PageTop } from '../App';
import { todayLocal } from '../date';

interface ProjectsResponse { items: Project[] }

export function AdvanceFormPage() {
  const { id } = useParams();
  const editing = Boolean(id);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectsResponse>('/projects') });
  const people = useQuery({ queryKey: ['people'], queryFn: () => api.get<Person[]>('/people') });
  const detail = useQuery({
    queryKey: ['advance', id],
    queryFn: () => api.get<AdvanceDetail>(`/advances/${id}`),
    enabled: editing
  });
  const [initialized, setInitialized] = useState(!editing);
  const [projectId, setProjectId] = useState(params.get('project') || '');
  const [debtorId, setDebtorId] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [purpose, setPurpose] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const versionRef = useRef<number | undefined>(undefined);
  const selectedProject = projects.data?.items.find((project) => project.id === projectId);
  const selectedDebtor = debtorId || selectedProject?.plannedBorrowerId || people.data?.find((person) => person.isSelf)?.id || '';

  useEffect(() => {
    if (editing) window.scrollTo(0, 0);
  }, [editing]);

  useEffect(() => {
    if (!editing || initialized || !detail.data) return;
    const data = detail.data;
    versionRef.current = data.version;
    setProjectId(data.projectId);
    setDebtorId(data.debtorId);
    setAmount((data.amountCents / 100).toFixed(2));
    setDate(data.date);
    setPurpose(data.purpose);
    setNote(data.note ?? '');
    setInitialized(true);
  }, [editing, initialized, detail.data]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    const cents = parseMoneyToCents(amount);
    if (!projectId) return setError('请选择项目');
    if (!date) return setError('请选择借支日期');
    if (!Number.isFinite(cents) || cents <= 0) return setError('请输入正确的借支金额');
    if (!selectedDebtor) return setError('请选择挂账人');
    setBusy(true);
    try {
      if (editing) {
        const updated = await api.patch<Advance>(`/advances/${id}`, {
          amountCents: cents, date, purpose, note, expectedVersion: versionRef.current
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['advance', id] }),
          queryClient.invalidateQueries({ queryKey: ['advances'] }),
          queryClient.invalidateQueries({ queryKey: ['projects'] }),
          queryClient.invalidateQueries({ queryKey: ['project'] }),
          queryClient.invalidateQueries({ queryKey: ['project-advances'] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
          queryClient.invalidateQueries({ queryKey: ['custody'] }),
          queryClient.invalidateQueries({ queryKey: ['todos'] })
        ]);
        navigate(`/advances/${updated.id}`);
        return;
      }
      const advance = await api.post<Advance>('/advances', {
        projectId, debtorId: selectedDebtor, amountCents: cents, date, purpose, note
      });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      navigate(`/advances/${advance.id}`);
    } catch (err) {
      if (editing && err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        await queryClient.invalidateQueries({ queryKey: ['advance', id] });
        const latest = queryClient.getQueryData<AdvanceDetail>(['advance', id]);
        if (latest) versionRef.current = latest.version;
        setError('借支信息已被其他操作修改，已读取最新版本，请确认内容后再点一次保存');
      } else {
        if (editing && err instanceof ApiError && ['ADVANCE_VOIDED', 'NOT_FOUND'].includes(err.code)) {
          await queryClient.invalidateQueries({ queryKey: ['advance', id] });
        }
        setError(err instanceof Error ? err.message : editing ? '保存借支修改失败' : '创建借支失败');
      }
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    if (detail.isLoading) return <div className="page"><PageTop title="编辑借支" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取借支</div></div>;
    if (detail.error || !detail.data) return <div className="page"><PageTop title="编辑借支" back /><div className="form-error">借支单不存在或读取失败。</div></div>;
    if (detail.data.status === 'void') return <div className="page"><PageTop title="编辑借支" back /><div className="form-error">这笔借支已作废，不能修改。</div></div>;
    if (!initialized) return <div className="page"><PageTop title="编辑借支" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取借支</div></div>;
  }

  const projectMissingFromList = editing && projectId && !projects.data?.items.some((project) => project.id === projectId);
  const debtorMissingFromList = editing && selectedDebtor && !people.data?.some((person) => person.id === selectedDebtor);
  const received = detail.data?.receivedCents ?? 0;
  const cleared = detail.data?.clearedCents ?? 0;

  return (
    <div className="page">
      <PageTop
        title={editing ? '编辑借支' : '新增借支'}
        sub={editing ? '可修改金额、日期、用途和备注；项目和挂账人不可改' : '借支是公司挂账，不是收入'}
        back
      />
      <form className="form-sheet" onSubmit={submit}>
        <label className="field-label" htmlFor="advance-project">项目 <span>*</span></label>
        <select id="advance-project" className="text-input" value={projectId} disabled={editing} onChange={(event) => { setProjectId(event.target.value); setDebtorId(''); }}>
          <option value="">请选择项目</option>
          {projectMissingFromList && <option value={projectId}>{detail.data?.projectName || projectId}</option>}
          {projects.data?.items.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>

        <label className="field-label" htmlFor="advance-debtor">挂账人 <span>*</span></label>
        <select id="advance-debtor" className="text-input" value={selectedDebtor} disabled={editing} onChange={(event) => setDebtorId(event.target.value)}>
          {debtorMissingFromList && <option value={selectedDebtor}>{detail.data?.debtorName || selectedDebtor}</option>}
          {people.data?.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
        <div className="field-hint">{editing ? '项目和挂账人不可修改。' : '公司账上记谁欠钱，清账时就冲谁。'}</div>

        <div className="field-grid">
          <div>
            <label className="field-label" htmlFor="advance-amount">借支金额 <span>*</span></label>
            <div className="money-input"><span>¥</span><input id="advance-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" autoFocus={!editing} /></div>
          </div>
          <div>
            <label className="field-label" htmlFor="advance-date">借支日期</label>
            <input id="advance-date" className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </div>
        </div>
        {editing && (received > 0 || cleared > 0) && (
          <div className="field-hint">
            {received > 0 && cleared > 0
              ? `已到账 ${(received / 100).toFixed(2)} 元，已清账 ${(cleared / 100).toFixed(2)} 元；借支金额不能低于这两个数。`
              : received > 0
                ? `已到账 ${(received / 100).toFixed(2)} 元；借支金额不能低于已到账金额。`
                : `已清账 ${(cleared / 100).toFixed(2)} 元；借支金额不能低于已清账金额。`}
          </div>
        )}

        <label className="field-label" htmlFor="advance-purpose">用途</label>
        <input id="advance-purpose" className="text-input" value={purpose} onChange={(event) => setPurpose(event.target.value)} placeholder="例如：项目备用金" maxLength={120} />

        <label className="field-label" htmlFor="advance-note">备注</label>
        <textarea id="advance-note" className="text-input textarea" rows={3} value={note} onChange={(event) => setNote(event.target.value)} placeholder="选填" maxLength={500} />

        {error && <div className="form-error">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn gray" onClick={() => (editing ? navigate(`/advances/${id}`) : navigate(-1))} disabled={busy}>取消</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? <><LoaderCircle className="spin" size={18} /> 保存中</> : editing ? '保存修改' : <><Plus size={18} /> 保存借支单</>}</button>
        </div>
      </form>
    </div>
  );
}
