import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { AppError, conflict, unauthorized } from '../lib/errors.js';
import { ok } from '../lib/respond.js';
import { nowIso } from '../lib/time.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  createSession,
  getSession,
  requireSession,
  revokeCurrentSession,
  revokeOtherSessions,
  SESSION_COOKIE
} from './session.js';

const passwordSchema = z.string().min(10, '密码至少 10 位').max(200, '密码过长');

interface AccountRow {
  id: string;
  password_hash: string;
  failed_login_count: number;
  locked_until: string | null;
}

function accountRow(): AccountRow | undefined {
  return db().prepare('SELECT id, password_hash, failed_login_count, locked_until FROM accounts LIMIT 1').get() as AccountRow | undefined;
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.get('/auth/status', async (_request, reply) => {
    const initialized = Boolean(accountRow());
    return ok(reply, { initialized });
  });

  app.post('/auth/setup', {
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } }
  }, async (request, reply) => {
    if (accountRow()) conflict('ACCOUNT_EXISTS', '账号已经初始化，请直接登录');
    const body = z.object({ password: passwordSchema }).parse(request.body);
    const current = nowIso();
    const id = `acc_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const passwordHash = await hashPassword(body.password);
    db().prepare(
      `INSERT INTO accounts (id, password_hash, password_updated_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(id, passwordHash, current, current, current);
    createSession(id, request, reply);
    return ok(reply, { initialized: true }, 201);
  });

  app.post('/auth/login', {
    config: { rateLimit: { max: 5, timeWindow: '15 minutes' } }
  }, async (request, reply) => {
    const body = z.object({ password: z.string().min(1).max(200) }).parse(request.body);
    const account = accountRow();
    if (!account) conflict('ACCOUNT_NOT_INITIALIZED', '还没有设置密码，请先完成首次设置');
    if (account.locked_until && account.locked_until > nowIso()) {
      throw new AppError(429, 'ACCOUNT_LOCKED', '尝试次数过多，请 15 分钟后再试');
    }
    const valid = await verifyPassword(account.password_hash, body.password);
    if (!valid) {
      const nextCount = account.failed_login_count + 1;
      const lockedUntil = nextCount >= 5 ? new Date(Date.now() + 15 * 60000).toISOString() : null;
      db().prepare(
        'UPDATE accounts SET failed_login_count = ?, locked_until = ?, updated_at = ? WHERE id = ?'
      ).run(lockedUntil ? 0 : nextCount, lockedUntil, nowIso(), account.id);
      throw new AppError(401, 'INVALID_CREDENTIALS', '密码不正确');
    }
    db().prepare('UPDATE accounts SET failed_login_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?')
      .run(nowIso(), account.id);
    createSession(account.id, request, reply);
    return ok(reply, { accountId: account.id, expiresAt: new Date(Date.now() + 14 * 86400000).toISOString() });
  });

  app.post('/auth/logout', async (request, reply) => {
    revokeCurrentSession(request, reply);
    return reply.code(204).send();
  });

  app.get('/auth/me', async (request, reply) => {
    const session = getSession(request);
    if (!session) unauthorized();
    return ok(reply, { accountId: session.accountId, expiresAt: session.expiresAt });
  });

  app.post('/auth/password', async (request, reply) => {
    const session = requireSession(request);
    const body = z.object({
      currentPassword: z.string().min(1).max(200),
      newPassword: passwordSchema
    }).parse(request.body);
    const account = accountRow();
    if (!account || account.id !== session.accountId) unauthorized();
    if (!(await verifyPassword(account.password_hash, body.currentPassword))) {
      throw new AppError(401, 'INVALID_CREDENTIALS', '当前密码不正确');
    }
    const passwordHash = await hashPassword(body.newPassword);
    db().prepare('UPDATE accounts SET password_hash = ?, password_updated_at = ?, updated_at = ? WHERE id = ?')
      .run(passwordHash, nowIso(), nowIso(), account.id);
    revokeOtherSessions(account.id, request.cookies[SESSION_COOKIE]);
    return reply.code(204).send();
  });
}
