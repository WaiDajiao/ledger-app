import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileText, LoaderCircle, Paperclip } from 'lucide-react';
import { api } from '../api';
import { PageTop } from '../App';

interface VoucherItem {
  fileId: string; name: string; mime: string; size: number; createdAt: string;
  sourceType: string; sourceId: string; projectId: string; projectName: string;
  title: string; date: string; attachmentKind: string; url: string; downloadUrl: string;
}
interface VouchersResponse { items: VoucherItem[]; page: { total: number } }
const FILTERS = [
  { key: '', label: '全部' },
  { key: 'voucher', label: '凭证' },
  { key: 'invoice', label: '发票' }
];

export function VouchersPage() {
  const [kind, setKind] = useState('');
  const query = useQuery({
    queryKey: ['vouchers', kind],
    queryFn: () => api.get<VouchersResponse>(`/vouchers${kind ? `?kind=${kind}` : ''}`)
  });
  return (
    <div className="page">
      <PageTop title="凭证" sub="发票与凭证附件，点开查看原文件" />
      <div className="filter-chips">
        {FILTERS.map((item) => <button key={item.key} className={`filter-chip ${kind === item.key ? 'active' : ''}`} onClick={() => setKind(item.key)}>{item.label}</button>)}
      </div>
      {query.isLoading && <div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取凭证</div>}
      {query.error && <div className="form-error">凭证读取失败，请刷新重试。</div>}
      {query.data && !query.data.items.length && (
        <div className="empty-state">
          <div className="empty-icon"><Paperclip size={24} /></div>
          <h3>{kind ? `还没有上传${kind === 'invoice' ? '发票' : '凭证'}` : '还没有凭证'}</h3>
          <p>支出里上传的发票和凭证都会汇总到这里。</p>
        </div>
      )}
      <div className="voucher-grid">
        {query.data?.items.map((item) => (
          <a className="voucher-tile" key={item.fileId} href={item.url} target="_blank" rel="noreferrer">
            <div className="voucher-preview">
              {item.mime.startsWith('image/') ? <img src={item.url} alt="" loading="lazy" /> : <FileText size={30} />}
            </div>
            <div className="voucher-info">
              <b>{item.title}</b>
              <small>{item.projectName} · {item.date}</small>
              <span>{item.attachmentKind === 'invoice' ? '发票' : '凭证'}</span>
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}
