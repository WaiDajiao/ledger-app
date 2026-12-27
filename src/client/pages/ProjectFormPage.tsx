import { FormEvent, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { LoaderCircle, Plus } from 'lucide-react';
import { api } from '../api';
import { ApiError } from '@shared/api';
import type { Person, Project, ProjectStatus } from '@shared/types';
import { PageTop } from '../App';

const STATUSES: ProjectStatus[] = ['筹备中', '进行中', '已完成'];

export function ProjectFormPage() {
  const { id } = useParams();
  const editing = Boolean(id);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const project = useQuery({
    queryKey: ['project', id],
    queryFn: () => api.get<Project>(`/projects/${id}`),
    enabled: editing
  });
  const people = useQuery({ queryKey: ['people'], queryFn: () => api.get<Person[]>('/people') });
  const [name, setName] = useState('');
  const [borrowerId, setBorrowerId] = useState('');
  const [status, setStatus] = useState<(typeof STATUSES)[number]>('进行中');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const initialized = useRef(false);

  useEffect(() => {
    if (!editing || !project.data || initialized.current) return;
    const data = project.data;
    initialized.current = true;
    setName(data.name);
    setBorrowerId(data.plannedBorrowerId);
    setStatus((STATUSES as readonly string[]).includes(data.status) ? data.status as (typeof STATUSES)[number] : '进行中');
    setNote(data.note ?? '');
  }, [editing, project.data]);

  const archived = editing && project.data?.status === '已归档';
  const selectedBorrower = borrowerId || people.data?.find((person) => person.isSelf)?.id || people.data?.[0]?.id || '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (!name.trim()) return setError('请填写项目名称');
    if (!selectedBorrower) return setError('请选择计划借款人');
    setBusy(true);
    try {
      if (editing) {
        await api.patch<Project>(`/projects/${id}`, {
          name,
          plannedBorrowerId: selectedBorrower,
          note,
          ...(archived ? {} : { status }),
          expectedVersion: project.data?.version
        });
        await queryClient.invalidateQueries();
        navigate(`/projects/${id}`);
      } else {
        const created = await api.post<Project>('/projects', { name, plannedBorrowerId: selectedBorrower, status, note });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['projects'] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard'] })
        ]);
        navigate(`/projects/${created.id}`);
      }
    } catch (err) {
      if (editing && err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        await queryClient.invalidateQueries({ queryKey: ['project', id] });
        setError('项目信息已被其他操作修改，已读取最新版本，请确认内容后再点一次保存');
      } else {
        setError(err instanceof Error ? err.message : editing ? '保存失败' : '创建失败');
      }
    } finally {
      setBusy(false);
    }
  }

  if (editing && project.isLoading) {
    return <div className="page"><PageTop title="编辑项目" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取项目</div></div>;
  }
  if (editing && (project.error || !project.data)) {
    return <div className="page"><PageTop title="编辑项目" back /><div className="form-error">项目不存在或读取失败。</div></div>;
  }
  if (editing && !initialized.current) {
    return <div className="page"><PageTop title="编辑项目" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取项目</div></div>;
  }

  return (
    <div className="page">
      <PageTop title={editing ? '编辑项目' : '新建项目'} sub={editing ? '修改名称、计划借款人、状态和备注' : '先有项目，后有借支和支出'} back />
      <form className="form-sheet" onSubmit={submit}>
        <label className="field-label" htmlFor="project-name">项目名称 <span>*</span></label>
        <input id="project-name" className="text-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：年会项目" autoFocus={!editing} />

        <label className="field-label" htmlFor="project-borrower">计划借款人</label>
        <select id="project-borrower" className="text-input" value={selectedBorrower} onChange={(event) => setBorrowerId(event.target.value)}>
          {people.data?.map((person) => <option key={person.id} value={person.id}>{person.name}{person.isSelf && person.name !== '我' ? '（我）' : ''}</option>)}
        </select>
        <div className="field-hint">只是默认值，实际挂账人以每笔借支单为准。</div>

        <label className="field-label">项目状态</label>
        {archived ? (
          <div className="notice">项目已归档，请先在项目详情页「恢复项目」后再改状态；名称、计划借款人和备注仍可修改。</div>
        ) : (
          <div className="segmented">
            {STATUSES.map((item) => <button type="button" key={item} className={status === item ? 'active' : ''} onClick={() => setStatus(item)}>{item}</button>)}
          </div>
        )}

        <label className="field-label" htmlFor="project-note">备注</label>
        <textarea id="project-note" className="text-input textarea" value={note} onChange={(event) => setNote(event.target.value)} placeholder="项目说明、客户、预算等" rows={4} maxLength={500} />

        {error && <div className="form-error">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn gray" onClick={() => (editing ? navigate(`/projects/${id}`) : navigate(-1))}>取消</button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? <><LoaderCircle className="spin" size={18} /> 保存中</> : editing ? '保存修改' : <><Plus size={18} /> 创建项目</>}
          </button>
        </div>
      </form>
    </div>
  );
}
