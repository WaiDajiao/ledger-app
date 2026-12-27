import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { conflict, notFound } from '../lib/errors.js';
import { requireSession } from '../auth/session.js';
import { makeId, nowIso, todayIso } from '../lib/time.js';
import { writeAudit } from '../lib/audit.js';

export async function internalRoutes(app: FastifyInstance): Promise<void> {
  app.get('/internal', async (request, reply) => {
    requireSession(request);
    const query = z.object({ status: z.string().optional(), projectId: z.string().optional() }).parse(request.query);
    const where = ['1 = 1'];
    const params: unknown[] = [];
    if (query.status) { where.push('i.status = ?'); params.push(query.status); }
    if (query.projectId) { where.push('r.project_id = ?'); params.push(query.projectId); }
    const rows = db().prepare(
      `SELECT i.id, i.payer_id, i.payee_id, i.amount_cents, i.status, i.reason, i.created_at, i.settled_at,
              payer.name AS payer_name, payee.name AS payee_name
       FROM internal_transfers i
       JOIN people payer ON payer.id = i.payer_id JOIN people payee ON payee.id = i.payee_id
       LEFT JOIN reimbursements r ON r.id = i.source_id
       WHERE ${where.join(' AND ')} ORDER BY i.created_at DESC`
    ).all(...(params as never[])) as Array<Record<string, unknown>>;
    return ok(reply, rows.map((row) => ({
      id: row.id, payerId: row.payer_id, payeeId: row.payee_id, payerName: row.payer_name, payeeName: row.payee_name,
      amountCents: row.amount_cents, status: row.status, reason: row.reason, createdAt: row.created_at, settledAt: row.settled_at
    })));
  });

  app.post('/internal/:id/settle', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), note: z.string().max(300).optional() }).parse(request.body);
    const row = db().prepare(
      `SELECT i.*, s.payer_type AS split_payer_type, s.payer_id AS split_payer_id
       FROM internal_transfers i LEFT JOIN expense_splits s ON s.id = i.split_id WHERE i.id = ?`
    ).get(params.id) as Record<string, unknown> | undefined;
    if (!row) notFound('内部往来不存在');
    if (row.status !== 'pending') conflict('INTERNAL_INVALID_STATUS', '只有待结算的内部往来可以结算');
    const current = nowIso();
    db().exec('BEGIN');
    try {
      db().prepare("UPDATE internal_transfers SET status = 'settled', settled_at = ?, updated_at = ? WHERE id = ?").run(current, current, params.id);
      const self = db().prepare('SELECT id FROM people WHERE is_self = 1 LIMIT 1').get() as { id: string } | undefined;
      if (self && row.payee_id === self.id && row.split_payer_type === 'personal' && row.split_payer_id === self.id) {
        const payerId = String(row.payer_id);
        const amountCents = Number(row.amount_cents);
        const splitId = String(row.split_id);
        db().prepare(
          `INSERT INTO recoveries (id, target_type, target_id, amount_cents, date, source_type, source_id, split_id, project_id, note, created_at)
           VALUES (?, 'person', ?, ?, ?, 'internal', ?, ?, NULL, '内部往来已结算', ?)`
        ).run(makeId('rec'), payerId, amountCents, body.date || todayIso(), params.id, splitId, current);
      }
      db().exec('COMMIT');
    } catch (error) {
      db().exec('ROLLBACK');
      throw error;
    }
    writeAudit(request, session.accountId, 'internal.settle', 'internal_transfer', params.id, { status: 'pending' }, { status: 'settled', note: body.note });
    return ok(reply, { id: params.id, status: 'settled' });
  });

  app.post('/internal/:id/ignore', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ reason: z.string().max(300).optional() }).parse(request.body);
    const row = db().prepare('SELECT id, status FROM internal_transfers WHERE id = ?').get(params.id) as { id: string; status: string } | undefined;
    if (!row) notFound('内部往来不存在');
    if (row.status !== 'pending') conflict('INTERNAL_INVALID_STATUS', '只有待结算的内部往来可以忽略');
    db().prepare("UPDATE internal_transfers SET status = 'ignored', ignored_at = ?, updated_at = ? WHERE id = ?").run(nowIso(), nowIso(), params.id);
    writeAudit(request, session.accountId, 'internal.ignore', 'internal_transfer', params.id, { status: row.status }, { status: 'ignored', reason: body.reason });
    return ok(reply, { id: params.id, status: 'ignored' });
  });
}
