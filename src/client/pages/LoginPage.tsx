import { FormEvent, useEffect, useState } from 'react';
import { LoaderCircle, LockKeyhole } from 'lucide-react';
import { api } from '../api';
import { ApiError } from '@shared/api';
import type { SessionInfo } from '@shared/types';

export function LoginPage({ onLoggedIn }: { onLoggedIn: (session: SessionInfo) => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [initialized, setInitialized] = useState(true);

  useEffect(() => {
    api.get<{ initialized: boolean }>('/auth/status')
      .then((data) => setInitialized(data.initialized))
      .catch(() => setInitialized(true));
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (password.length < (initialized ? 1 : 10)) {
      setError(initialized ? '请输入密码' : '密码至少 10 位');
      return;
    }
    setBusy(true);
    try {
      const session = initialized
        ? await api.post<SessionInfo>('/auth/login', { password })
        : await api.post<SessionInfo>('/auth/setup', { password });
      onLoggedIn(session);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '登录失败，请稍后再试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-screen">
      <div className="login-atmosphere">
        <div className="login-seal">账</div>
        <div className="login-kicker">COMPANY ADVANCE LEDGER</div>
        <h1>深墨案头</h1>
        <p className="login-copy">公司项目借支核销台账<br />安静地记下每一笔来去。</p>
      </div>
      <form className="login-card" onSubmit={submit}>
        <div className="login-card-head">
          <div>
            <div className="login-card-title">{initialized ? '打开账本' : '第一次设置账本'}</div>
            <div className="login-card-sub">{initialized ? '输入你的访问密码' : '设置一个至少 10 位的密码'}</div>
          </div>
          <LockKeyhole size={19} />
        </div>
        <label className="field-label" htmlFor="password">访问密码</label>
        <input
          id="password"
          className="text-input"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete={initialized ? 'current-password' : 'new-password'}
          autoFocus
          placeholder={initialized ? '输入密码' : '至少 10 位'}
        />
        {error && <div className="form-error">{error}</div>}
        <button className="btn primary login-submit" type="submit" disabled={busy}>
          {busy ? <><LoaderCircle className="spin" size={18} /> 正在进入</> : initialized ? '进入账本' : '设置并进入'}
        </button>
        <div className="login-foot">数据只保存在你的账本里</div>
      </form>
    </main>
  );
}
