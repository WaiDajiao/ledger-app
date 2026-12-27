import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { FileWarning, LoaderCircle, Plus, Receipt, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { ExpenseDetail } from '@shared/types';
import { Money, PageTop } from '../App';
import { FilePicker, type UploadedFile } from '../components/FilePicker';

const STATUS_LABEL: Record<string, string> = { missing: '缺附件', ready: '可报销', reimbursing: '报销中', settled: '已结算', void: '已作废' };

export function ExpenseDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const query = useQuery({ queryKey: ['expense', id], queryFn: () => api.get<ExpenseDetail>(`/expenses/${id}`), enabled: Boolean(id) });
  if (query.isLoading) return <div className="page"><PageTop title="支出详情" back /><div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取</div></div>;
  if (query.error || !query.data) return <div className="page"><PageTop title="支出详情" back /><div className="form-error">支出不存在或读取失败。</div></div>;
  const expense = query.data;
  const files = expense.files;
  const voided = expense.status === 'void';
  const canVoid = !voided && (expense.status === 'ready' || expense.status === 'missing');

  async function refreshAfterFiles() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['expense', id] }),
      queryClient.invalidateQueries({ queryKey: ['expenses'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      queryClient.invalidateQueries({ queryKey: ['project', expense.projectId] }),
      queryClient.invalidateQueries({ queryKey: ['project-expenses', expense.projectId] }),
      queryClient.invalidateQueries({ queryKey: ['todos'] }),
      queryClient.invalidateQueries({ queryKey: ['vouchers'] }),
      queryClient.invalidateQueries({ queryKey: ['eligible-expenses'] })
    ]);
  }
  async function addFiles(newFiles: UploadedFile[], kind: 'invoice' | 'voucher') {
    for (const file of newFiles) {
      await api.post(`/expenses/${expense.id}/files`, { fileId: file.id, kind });
    }
    await refreshAfterFiles();
  }
  async function removeFile(linkId: string) {
    await api.delete(`/expenses/${expense.id}/files/${linkId}`);
    await refreshAfterFiles();
  }
  async function voidExpense() {
    if (!window.confirm('确认作废这笔支出？作废后不再计入统计，也不能再报销、修改或编辑，记录会保留备查。')) return;
    setBusy(true);
    setError('');
    try {
      await api.post(`/expenses/${expense.id}/void`, {});
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['expense', id] }),
        queryClient.invalidateQueries({ queryKey: ['expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['project', expense.projectId] }),
        queryClient.invalidateQueries({ queryKey: ['project-expenses', expense.projectId] }),
        queryClient.invalidateQueries({ queryKey: ['todos'] }),
        queryClient.invalidateQueries({ queryKey: ['custody'] }),
        queryClient.invalidateQueries({ queryKey: ['vouchers'] }),
        queryClient.invalidateQueries({ queryKey: ['eligible-expenses'] })
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '作废失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <PageTop title="支出详情" sub={`${expense.date} · ${expense.category}`} back />
      <section className="detail-hero">
        <div className="detail-hero-label">{expense.projectName} · {STATUS_LABEL[expense.status] || expense.status}</div>
        <div className="detail-hero-amount"><span>¥</span>{(expense.totalCents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
        <div className="detail-hero-subtitle">{expense.merchant}</div>
        {expense.note && <div className="detail-hero-subtitle">备注：{expense.note}</div>}
        <div className="detail-hero-foot"><span>附件 {expense.attachmentCount} 个</span><span>{expense.attachmentState === 'missing' ? '缺附件' : expense.attachmentState === 'noInvoice' ? '无发票' : '有发票'}</span></div>
      </section>
      {voided && <div className="notice danger"><FileWarning size={16} /> 这笔支出已作废，不再计入统计和报销，记录保留备查。</div>}
      {expense.attachmentState === 'missing' && !voided && <div className="notice danger"><FileWarning size={16} /> 这笔支出还没有附件，补一个凭证后才能加入报销。</div>}
      {!voided && expense.amountLocked && <div className="field-hint">{expense.amountLockedReason || '金额、分摊、出资方式和项目已锁定，仍可编辑日期、类别、事项和备注。'}</div>}
      <section className="section">
        <div className="section-head"><h2>分摊明细 <span className="section-count">{expense.splits.length}</span></h2></div>
        <div className="record-list">
          {expense.splits.map((split) => <div className="record-row" key={split.id}><span className="person-mini">{split.bearerName?.slice(0, 1)}</span><span className="record-main"><b>{split.bearerName} <Money cents={split.amountCents} /></b><small>出资：{split.payerName} · {split.settlementStatus === 'settled' ? '已结算' : '待结算'}</small></span></div>)}
        </div>
      </section>
      <section className="section">
        <div className="section-head"><h2>附件 <span className="section-count">{files.length}</span></h2></div>
        {files.length ? <div className="file-list">{files.map((file) => <div className="file-list-row" key={file.linkId}><span className="file-kind">{file.kind === 'invoice' ? '发票' : '凭证'}</span><a href={file.url} target="_blank" rel="noreferrer">{file.name}</a>{!voided && <button className="icon-button tiny" onClick={() => removeFile(file.linkId)} aria-label="移除附件"><Trash2 size={14} /></button>}</div>)}</div> : <div className="plain-empty quiet"><Receipt size={20} /><div><b>还没有附件</b><span>至少 1 个附件才能报销。</span></div></div>}
        {!voided && <>
          <FilePicker label="添加发票" files={[]} onChange={(next) => addFiles(next, 'invoice')} />
          <FilePicker label="添加凭证" files={[]} onChange={(next) => addFiles(next, 'voucher')} />
        </>}
      </section>
      {error && <div className="form-error">{error}</div>}
      <div className="form-actions wrap">
        <button className="btn gray" onClick={() => navigate(`/projects/${expense.projectId}`)}>返回项目</button>
        {!voided && <button className="btn secondary" onClick={() => navigate(`/expenses/${expense.id}/edit`)}>编辑支出</button>}
        {canVoid && <button className="btn gray" onClick={voidExpense} disabled={busy}>{busy ? '作废中…' : '作废支出'}</button>}
        {expense.status === 'ready' && <button className="btn primary" onClick={() => navigate(`/reimbursements/new?project=${expense.projectId}&expense=${expense.id}`)}><Plus size={18} /> 加入报销</button>}
        {expense.status === 'missing' && <span className="hint-button">先补附件再报销</span>}
      </div>
    </div>
  );
}
