import { ApiError, type ApiErrorBody, type ApiEnvelope } from '@shared/api';

const API_PREFIX = '/api/v1';

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API_PREFIX}${path}`, {
    method,
    credentials: 'include',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (response.status === 204) return undefined as T;
  let payload: ApiEnvelope<T> | ApiErrorBody | null = null;
  try {
    payload = await response.json();
  } catch {
    // Keep the original HTTP failure readable if the server returned an empty body.
  }
  if (!response.ok) {
    const code = payload && 'error' in payload ? payload.error.code : undefined;
    if (response.status === 401 && code === 'AUTH_REQUIRED' && !path.startsWith('/auth/') && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('ledger:unauthorized'));
    }
    if (payload && 'error' in payload) throw new ApiError(response.status, payload);
    throw new Error(`请求失败（HTTP ${response.status}）`);
  }
  return (payload as ApiEnvelope<T>).data;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  delete: <T = void>(path: string) => request<T>('DELETE', path)
};
