import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { makeId, nowIso, todayIso } from '../lib/time.js';
import { requireSession } from '../auth/session.js';
import { writeAudit } from '../lib/audit.js';

interface PersonalEntryRow {
  split_id: string;
  amount_cents: number;
  bearer_id: string;
  payer_id: string;
  expense_id: string;
  merchant: string;
  date: string;
  project_id: string;
  project_name: string;
  planned_borrower_id: string;
  self_borne_cents: number;
}

function activeStatuses(): string {
  return "'submitted', 'approving', 'approved', 'paper', 'cleared'";
}

export function personalData() {
  const self = db().prepare('SELECT id, name FROM people WHERE is_self = 1 LIMIT 1').get() as { id: string; name: string } | undefined;
  if (!self) return { totalCents: 0, groups: [], recoveries: [] };
  const entries = db().prepare(
    `SELECT s.id AS split_id, s.amount_cents, s.bearer_id, s.payer_id,
            e.id AS expense_id, e.merchant, e.date, e.project_id, p.name AS project_name,
            p.planned_borrower_id,
            COALESCE((
              SELECT SUM(ri.self_borne_cents) FROM reimbursement_items ri
              JOIN reimbursements r ON r.id = ri.reimbursement_id
              WHERE ri.split_id = s.id AND r.status IN (${activeStatuses()})
            ), 0) AS self_borne_cents
     FROM expense_splits s
     JOIN expenses e ON e.id = s.expense_id
     JOIN projects p ON p.id = e.project_id
     WHERE s.payer_type = 'personal' AND s.payer_id = ? AND e.voided_at IS NULL
     ORDER BY e.date DESC, e.created_at DESC`
  ).all(self.id) as unknown as PersonalEntryRow[];
  const groups = new Map<string, {
    targetId: string; targetType: 'company' | 'person'; targetName: string;
    entries: Array<Record<string, unknown>>; recoverableCents: number; recoveredCents: number; outstandingCents: number;
  }>();
  for (const entry of entries) {
    let targetId = 'company';
    let targetType: 'company' | 'person' = 'company';
    let targetName = '公司';
    if (entry.bearer_id !== self.id) {
      targetId = entry.bearer_id;
      targetType = 'person';
      targetName = (db().prepare('SELECT name FROM people WHERE id = ?').get(entry.bearer_id) as { name: string } | undefined)?.name || '未知人员';
    } else if (entry.planned_borrower_id !== self.id) {
      targetId = entry.planned_borrower_id;
      targetType = 'person';
      targetName = (db().prepare('SELECT name FROM people WHERE id = ?').get(entry.planned_borrower_id) as { name: string } | undefined)?.name || '未知人员';
    }
    const recoverable = Math.max(0, entry.amount_cents - entry.self_borne_cents);
    if (!groups.has(targetId)) {
      groups.set(targetId, { targetId, targetType, targetName, entries: [], recoverableCents: 0, recoveredCents: 0, outstandingCents: 0 });
    }
    const group = groups.get(targetId)!;
    group.recoverableCents += recoverable;
    group.entries.push({
      splitId: entry.split_id, expenseId: entry.expense_id, merchant: entry.merchant,
      date: entry.date, projectId: entry.project_id, projectName: entry.project_name,
      amountCents: entry.amount_cents, selfBorneCents: entry.self_borne_cents,
      recoverableCents: recoverable
    });
  }
  for (const group of groups.values()) {
    group.recoveredCents = Math.min(
      group.recoverableCents,
      (db().prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM recoveries WHERE target_id = ? AND voided_at IS NULL').get(group.targetId) as { total: number }).total
    );
    group.outstandingCents = Math.max(0, group.recoverableCents - group.recoveredCents);
  }
  const recoveries = db().prepare(
    `SELECT r.id, r.target_id, r.target_type, r.amount_cents, r.date, r.note, r.created_at
     FROM recoveries r WHERE r.voided_at IS NULL ORDER BY r.date DESC, r.created_at DESC`
  ).all() as Array<Record<string, unknown>>;
  const grouped = [...groups.values()].sort((a, b) => b.outstandingCents - a.outstandingCents);
  return {
    totalCents: grouped.reduce((sum, group) => sum + group.outstandingCents, 0),
    groups: grouped,
    recoveries: recoveries.map((r) => ({
      id: r.id, targetId: r.target_id, targetType: r.target_type, amountCents: r.amount_cents,
      date: r.date, note: r.note, createdAt: r.created_at
    }))
  };
}

export async function personalRoutes(app: FastifyInstance): Promise<void> {
  app.get('/personal', async (request, reply) => {
    requireSession(request);
    return ok(reply, personalData());
  });

  app.get('/personal/recoveries', async (request, reply) => {
    requireSession(request);
    const rows = db().prepare(
      `SELECT id, target_id, target_type, amount_cents, date, note, created_at
       FROM recoveries WHERE voided_at IS NULL ORDER BY date DESC, created_at DESC`
    ).all() as Array<Record<string, unknown>>;
    return ok(reply, rows.map((r) => ({
      id: r.id, targetId: r.target_id, targetType: r.target_type, amountCents: r.amount_cents,
      date: r.date, note: r.note, createdAt: r.created_at
    })));
  });

  app.post('/personal/recoveries', async (request, reply) => {
    const session = requireSession(request);
    const body = z.object({
      targetId: z.string().min(1),
      amountCents: z.number().int().positive(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      note: z.string().max(300).optional()
    }).parse(request.body);
    const data = personalData();
    const group = data.groups.find((item) => item.targetId === body.targetId);
    if (!group) notFound('没有这个收款对象');
    if (body.amountCents > group.outstandingCents) unprocessable('RECOVERY_EXCEEDS_OUTSTANDING', `收回金额超过待收回 ${(group.outstandingCents / 100).toFixed(2)} 元`);
    const id = makeId('rec');
    const current = nowIso();
    db().prepare(
      `INSERT INTO recoveries (id, target_type, target_id, amount_cents, date, source_type, source_id, note, created_at)
       VALUES (?, ?, ?, ?, ?, 'manual', NULL, ?, ?)`
    ).run(id, group.targetType, group.targetId, body.amountCents, body.date || todayIso(), body.note || '手动记录收回', current);
    writeAudit(request, session.accountId, 'recovery.create', 'recovery', id, null, body);
    return ok(reply, { id, ...body, date: body.date || todayIso() }, 201);
  });

  app.post('/personal/recoveries/:id/void', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = db().prepare('SELECT id, amount_cents, voided_at, source_type FROM recoveries WHERE id = ?').get(params.id) as { id: string; amount_cents: number; voided_at: string | null; source_type: string } | undefined;
    if (!row) notFound('收回记录不存在');
    if (row.voided_at) return reply.code(204).send();
    if (row.source_type !== 'manual') conflict('RECOVERY_SYSTEM_MANAGED', '这条收回由报销清账或内部结算自动生成，请通过对应单据反清账/回退处理');
    db().prepare('UPDATE recoveries SET voided_at = ? WHERE id = ?').run(nowIso(), params.id);
    writeAudit(request, session.accountId, 'recovery.void', 'recovery', params.id, { amountCents: row.amount_cents }, null);
    return reply.code(204).send();
  });
}
