import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2, Database, Download, HardDrive, LoaderCircle, LockKeyhole, LogOut, Moon,
  Plus, ShieldCheck, Sun, Trash2, Users, XCircle
} from 'lucide-react';
import { api } from '../api';
import { PageTop } from '../App';
import { applyTheme, currentTheme, type Theme } from '../theme';
import type { Person } from '@shared/types';

interface SettingsData {
  app: string;
  version: string;
  dataDir: string;
  counts: { projects: number; advances: number; expenses: number; reimbursements: number };
}
interface HealthData {
  ok: boolean;
  checks: Array<{ key: string; label: string; ok: boolean; detail: string }>;
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') });
  const people = useQuery({ queryKey: ['people'], queryFn: () => api.get<Person[]>('/people') });
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get<HealthData>('/admin/health-check') });
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState('');
  const [error, setError] = useState('');
  const [theme, setTheme] = useState<Theme>(() => currentTheme());
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordMessage, setPasswordMessage] = useState('');
  const [passwordError, setPasswordError] = useState('');

  function changeTheme(next: Theme) {
    if (next === theme) return;
    applyTheme(next);
    setTheme(next);
  }

  async function addPerson(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError('请填写姓名');
    setBusy(true);
    setError('');
    try {
      await api.post('/people', { name: name.trim() });
      setName('');
      await queryClient.invalidateQueries({ queryKey: ['people'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增人员失败');
    } finally {
      setBusy(false);
    }
  }

  async function deletePerson(person: Person) {
    if (!window.confirm(`确定删除人员「${person.name}」？删除后不能恢复；已有账目记录的人员不能删除。`)) return;
    setDeletingId(person.id);
    setError('');
    try {
      await api.delete(`/people/${person.id}`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['people'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['custody'] })
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除人员失败');
    } finally {
      setDeletingId('');
    }
  }

  async function logout() {
    setBusy(true);
    try {
      await api.post('/auth/logout');
      queryClient.clear();
      window.location.reload();
    } finally {
      setBusy(false);
    }
  }

  async function changePassword(event: FormEvent) {
    event.preventDefault();
    setPasswordError('');
    setPasswordMessage('');
    if (newPassword.length < 10) return setPasswordError('新密码至少 10 位');
    setBusy(true);
    try {
      await api.post('/auth/password', { currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setPasswordMessage('密码已修改；其他已登录页面会自动失效。');
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : '修改密码失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <PageTop title="设置" sub="本地第一版 · 单账号" />
      <section className="settings-card">
        <div className="settings-card-head"><div className="settings-seal">账</div><div><b>公司项目借支核销台账</b><small>P2 本地版 · v{settings.data?.version || '0.1.0'}</small></div></div>
        <div className="settings-line"><Database size={18} /><span><b>数据库</b><small>SQLite · {settings.data ? `${settings.data.counts.projects} 个项目 / ${settings.data.counts.expenses} 笔支出` : '读取中'}</small></span><CheckCircle2 size={17} className="ok-icon" /></div>
        <div className="settings-line"><HardDrive size={18} /><span><b>数据目录</b><small>{settings.data?.dataDir || '读取中'}</small></span></div>
        <div className="settings-line"><ShieldCheck size={18} /><span><b>访问保护</b><small>单账号密码 · HttpOnly 会话</small></span><CheckCircle2 size={17} className="ok-icon" /></div>
      </section>

      <section className="section">
        <div className="section-head"><h2>外观</h2></div>
        <div className="clear-card flush">
          <div className="field-label">主题模式</div>
          <div className="segmented" role="group" aria-label="主题模式">
            <button type="button" className={theme === 'dark' ? 'active' : ''} aria-pressed={theme === 'dark'} onClick={() => changeTheme('dark')}><Moon size={15} /> 深色</button>
            <button type="button" className={theme === 'light' ? 'active' : ''} aria-pressed={theme === 'light'} onClick={() => changeTheme('light')}><Sun size={15} /> 亮色</button>
          </div>
          <div className="field-hint">切换后立即生效并记住选择；深色与亮色分别参考钉钉对应主题。</div>
        </div>
      </section>

      <section className="section">
        <div className="section-head"><h2>放到手机桌面</h2></div>
        <div className="clear-card flush">
          <div className="field-hint">把账本添加到手机主屏幕后，就能像 App 一样一键打开、全屏使用；数据仍保存在你自己的服务器/电脑上。</div>
          <div className="field-hint"><b>iPhone：</b>Safari 打开账本 → 底部分享按钮 → 「添加到主屏幕」。</div>
          <div className="field-hint"><b>安卓：</b>Chrome / 手机浏览器打开账本 → 菜单 → 「安装应用」或「添加到主屏幕」。</div>
        </div>
      </section>

      <section className="section">
        <div className="section-head"><h2>人员 <span className="section-count">{people.data?.length || 0}</span></h2></div>
        <div className="settings-list">
          {people.data?.map((person) => (
            <div className="settings-row" key={person.id}>
              <span className="settings-icon"><Users size={17} /></span>
              <span className="settings-main"><b>{person.name}{person.isSelf && person.name !== '我' ? ' · 我' : ''}</b><small>{person.note || (person.isSelf ? '本人 / 台账经办人' : '台账成员')}</small></span>
              {!person.isSelf && (
                <button type="button" className="btn xs gray danger-text" onClick={() => void deletePerson(person)} disabled={deletingId === person.id}>
                  <Trash2 size={13} /> {deletingId === person.id ? '删除中' : '删除'}
                </button>
              )}
            </div>
          ))}
        </div>
        <form className="add-person" onSubmit={addPerson}>
          <input className="text-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="新增人员姓名" />
          <button className="btn secondary compact" disabled={busy}><Plus size={15} /> 添加</button>
        </form>
        <div className="field-hint">删除仅适用于没有账目记录的人员；“我”不可删除。</div>
        {error && <div className="form-error">{error}</div>}
      </section>

      <section className="section">
        <div className="section-head"><h2>数据体检</h2><button className="section-link" onClick={() => queryClient.invalidateQueries({ queryKey: ['health'] })}>重新检查</button></div>
        {health.isLoading && <div className="loading-block"><LoaderCircle className="spin" size={19} /> 正在检查</div>}
        {health.data && <div className="health-list">{health.data.checks.map((check) => <div className="health-row" key={check.key}>{check.ok ? <CheckCircle2 size={16} className="ok-icon" /> : <XCircle size={16} className="danger-icon" />}<span><b>{check.label}</b><small>{check.detail}</small></span></div>)}</div>}
      </section>

      <section className="section">
        <div className="section-head"><h2>修改密码</h2></div>
        <form className="clear-card" onSubmit={changePassword}>
          <label className="field-label">当前密码</label>
          <div className="password-field"><LockKeyhole size={16} /><input className="text-input" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" /></div>
          <label className="field-label">新密码（至少 10 位）</label>
          <div className="password-field"><LockKeyhole size={16} /><input className="text-input" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" /></div>
          {passwordError && <div className="form-error">{passwordError}</div>}
          {passwordMessage && <div className="form-ok">{passwordMessage}</div>}
          <button className="btn secondary block field-gap" disabled={busy}>修改密码</button>
        </form>
      </section>

      <section className="section">
        <div className="section-head"><h2>数据与备份</h2></div>
        <div className="settings-list">
          <button className="settings-row" onClick={() => { window.location.href = '/api/v1/admin/backup'; }}>
            <span className="settings-icon"><Download size={17} /></span>
            <span className="settings-main"><b>下载完整备份</b><small>数据库 + 附件打包成 ZIP</small></span>
          </button>
          <button className="settings-row danger-row" onClick={logout} disabled={busy}>
            <span className="settings-icon">{busy ? <LoaderCircle className="spin" size={18} /> : <LogOut size={18} />}</span>
            <span className="settings-main"><b>退出登录</b><small>下次打开需要重新输入密码</small></span>
          </button>
        </div>
      </section>
      <div className="page-foot">数据保存在本机 · 备份文件请放到另一块硬盘或网盘</div>
    </div>
  );
}
