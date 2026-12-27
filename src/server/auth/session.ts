import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { addDaysIso, addHoursIso, nowIso } from '../lib/time.js';
import { unauthorized } from '../lib/errors.js';

export const SESSION_COOKIE = 'ledger_session';

export interface AuthAccount {
  id: string;
  password_hash: string;
  created_at: string;
}

function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(accountId: string, request: FastifyRequest, reply: FastifyReply): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const current = nowIso();
  const expiresAt = addDaysIso(config.sessionDays);
  const idleExpiresAt = addHoursIso(config.sessionIdleHours);
  db().prepare(
    `INSERT INTO sessions (id, account_id, created_at, last_seen_at, expires_at, idle_expires_at, user_agent, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    tokenHash(token),
    accountId,
    current,
    current,
    expiresAt,
    idleExpiresAt,
    request.headers['user-agent'] || null,
    request.ip || null
  );
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: config.sessionDays * 86400
  });
  return token;
}

export function getSession(request: FastifyRequest): { accountId: string; expiresAt: string } | null {
  const token = request.cookies[SESSION_COOKIE];
  if (!token) return null;
  const id = tokenHash(token);
  const row = db().prepare(
    `SELECT account_id, expires_at, idle_expires_at, revoked_at
     FROM sessions WHERE id = ?`
  ).get(id) as { account_id: string; expires_at: string; idle_expires_at: string; revoked_at: string | null } | undefined;
  if (!row || row.revoked_at) return null;
  const current = nowIso();
  if (row.expires_at <= current || row.idle_expires_at <= current) return null;
  // Sliding idle timeout, written at most once per request; cheap for a single-user app.
  db().prepare('UPDATE sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?')
    .run(current, addHoursIso(config.sessionIdleHours), id);
  return { accountId: row.account_id, expiresAt: row.expires_at };
}

export function requireSession(request: FastifyRequest): { accountId: string; expiresAt: string } {
  const session = getSession(request);
  if (!session) unauthorized();
  return session;
}

export function revokeCurrentSession(request: FastifyRequest, reply: FastifyReply): void {
  const token = request.cookies[SESSION_COOKIE];
  if (token) {
    db().prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(nowIso(), tokenHash(token));
  }
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function revokeOtherSessions(accountId: string, keepToken?: string): void {
  const keepId = keepToken ? tokenHash(keepToken) : '';
  db().prepare('UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND id != ? AND revoked_at IS NULL')
    .run(nowIso(), accountId, keepId);
}
