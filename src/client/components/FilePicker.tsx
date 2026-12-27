import { useRef, useState } from 'react';
import { FileText, Image as ImageIcon, LoaderCircle, X } from 'lucide-react';
import { api } from '../api';

export interface UploadedFile {
  id: string;
  name: string;
  mime: string;
  size: number;
}

export function FilePicker({ label, files, onChange, hint }: {
  label: string;
  files: UploadedFile[];
  onChange: (files: UploadedFile[]) => void;
  hint?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function upload(fileList: FileList | null) {
    if (!fileList?.length) return;
    setBusy(true);
    setError('');
    try {
      const next = [...files];
      for (const file of Array.from(fileList)) {
        const body = new FormData();
        body.append('file', file);
        const uploaded = await fetch('/api/v1/files', { method: 'POST', credentials: 'include', body }).then(async (response) => {
          if (!response.ok) {
            const payload = await response.json().catch(() => null);
            throw new Error(payload?.error?.message || '上传失败');
          }
          return (await response.json()).data as UploadedFile;
        });
        next.push(uploaded);
      }
      onChange(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传失败');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function remove(id: string) {
    onChange(files.filter((file) => file.id !== id));
    try { await api.delete(`/files/${id}`); } catch { /* temporary file cleanup is best effort */ }
  }

  return (
    <div className="file-picker">
      <button type="button" className="upload-line" onClick={() => inputRef.current?.click()} disabled={busy}>
        {busy ? <LoaderCircle className="spin" size={18} /> : <ImageIcon size={18} />}
        <span>{busy ? '正在上传' : label}</span>
        <small>JPG / PNG / PDF · ≤10MB</small>
      </button>
      <input ref={inputRef} className="hidden-input" type="file" accept="image/jpeg,image/png,application/pdf" multiple onChange={(event) => upload(event.target.files)} />
      {files.length > 0 && (
        <div className="file-chips">
          {files.map((file) => (
            <div className="file-chip" key={file.id}>
              {file.mime === 'application/pdf' ? <FileText size={15} /> : <ImageIcon size={15} />}
              <span>{file.name}</span>
              <button type="button" onClick={() => remove(file.id)} aria-label={`移除 ${file.name}`}><X size={13} /></button>
            </div>
          ))}
        </div>
      )}
      {hint && <div className="field-hint">{hint}</div>}
      {error && <div className="form-error">{error}</div>}
    </div>
  );
}
