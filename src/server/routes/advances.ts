import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { makeId, nowIso, todayIso } from '../lib/time.js';
import { requireSession } from '../auth/session.js';
import { withTransaction } from '../lib/transaction.js';
import { advanceCleared, advanceReceived, custodyBalance, getAdvance, serializeAdvance } from '../domain/advances.js';
import { writeAudit } from '../lib/audit.js';

const RECEIPT_METHODS = ['公司直转我', '组长转我', '现金', '其他'] as const;

const advanceInput = z.object({
  projectId: z.string().min(1),
  debtorId: z.string().min(1),
  amountCents: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  purpose: z.string().max(120).optional(),
  note: z.string().max(500).nullable().optional()
});

const advancePatch = z.object({
  amountCents: z.number().int('借支金额必须是整数').positive('借支金额必须大于 0').optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '借支日期格式不正确').optional(),
  purpose: z.string().max(120, '用途最多 120 个字').optional(),
  note: z.string().max(500, '备注最多 500 个字').nullable().optional(),
  expectedVersion: z.number().int().positive().optional()
});

const receiptInput = z.object({
  amountCents: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  method: z.enum(RECEIPT_METHODS),
  account: z.string().max(120).optional(),
  deposited: z.boolean().optional(),
  note: z.string().max(500).nullable().optional(),
  fileIds: z.array(z.string()).optional()
});

export async function advanceRoutes(app: FastifyInstance): Promise<void> {
  app.get('/advances', async (request, reply) => {
    requireSession(request);
    const query = z.object({
      projectId: z.string().optional(),
      debtorId: z.string().optional(),
      status: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(50)
    }).parse(request.query);
    const innerWhere = ['1 = 1'];
    const innerParams: unknown[] = [];
    if (query.projectId) { innerWhere.push('a.project_id = ?'); innerParams.push(query.projectId); }
    if (query.debtorId) { innerWhere.push('a.debtor_id = ?'); innerParams.push(query.debtorId); }
    const baseSql = `SELECT a.*, p.name AS project_name, debtor.name AS debtor_name, handler.name AS handler_name,
        CASE
          WHEN a.voided_at IS NOT NULL THEN 'void'
          WHEN (a.amount_cents - COALESCE((SELECT SUM(c.offset_cents) FROM clearances c WHERE c.advance_id = a.id), 0)) <= 0 THEN
            CASE WHEN (
              COALESCE((SELECT SUM(r.amount_cents) FROM advance_receipts r JOIN advances a2 ON a2.id = r.advance_id
                        WHERE a2.debtor_id = a.debtor_id AND a2.voided_at IS NULL AND r.voided_at IS NULL), 0)
              - COALESCE((SELECT SUM(s.amount_cents) FROM expense_splits s JOIN expenses e ON e.id = s.expense_id
                          WHERE s.payer_type = 'custody' AND s.payer_id = a.debtor_id AND e.voided_at IS NULL), 0)
              - COALESCE((SELECT SUM(ret.amount_cents) FROM returns ret WHERE ret.person_id = a.debtor_id AND ret.voided_at IS NULL), 0)
            ) > 0 THEN 'refund' ELSE 'cleared' END
          WHEN COALESCE((SELECT SUM(r.amount_cents) FROM advance_receipts r WHERE r.advance_id = a.id AND r.voided_at IS NULL), 0) <= 0 THEN 'waiting'
          WHEN COALESCE((SELECT SUM(r.amount_cents) FROM advance_receipts r WHERE r.advance_id = a.id AND r.voided_at IS NULL), 0) < a.amount_cents THEN 'partial'
          ELSE 'using'
        END AS calc_status
      FROM advances a
      JOIN projects p ON p.id = a.project_id
      JOIN people debtor ON debtor.id = a.debtor_id
      JOIN people handler ON handler.id = a.handler_id
      WHERE ${innerWhere.join(' AND ')}`;
    const outerWhere: string[] = [];
    const outerParams: unknown[] = [];
    if (query.status) { outerWhere.push('q.calc_status = ?'); outerParams.push(query.status); }
    const outerSql = outerWhere.length ? `WHERE ${outerWhere.join(' AND ')}` : '';
    const filterParams = [...innerParams, ...outerParams];
    const total = (db().prepare(`SELECT COUNT(*) AS c FROM (${baseSql}) q ${outerSql}`).get(...filterParams as never[]) as { c: number }).c;
    const rows = db().prepare(
      `SELECT q.* FROM (${baseSql}) q ${outerSql}
       ORDER BY q.date DESC, q.created_at DESC
       LIMIT ? OFFSET ?`
    ).all(...filterParams as never[], query.pageSize, (query.page - 1) * query.pageSize) as unknown as Parameters<typeof serializeAdvance>[0][];
    return ok(reply, { items: rows.map(serializeAdvance), page: { page: query.page, pageSize: query.pageSize, total } });
  });

  app.post('/advances', async (request, reply) => {
    const session = requireSession(request);
    const body = advanceInput.parse(request.body);
    const project = db().prepare('SELECT id, status, planned_borrower_id FROM projects WHERE id = ?').get(body.projectId) as { id: string; status: string; planned_borrower_id: string } | undefined;
    if (!project) notFound('项目不存在');
    if (project.status === '已归档') unprocessable('PROJECT_ARCHIVED', '已归档项目不能新增借支');
    const debtor = db().prepare('SELECT id FROM people WHERE id = ?').get(body.debtorId);
    if (!debtor) notFound('挂账人不存在');
    const self = db().prepare('SELECT id FROM people WHERE is_self = 1 LIMIT 1').get() as { id: string } | undefined;
    if (!self) notFound('缺少“我”的人员记录');
    const id = makeId('adv');
    const current = nowIso();
    db().prepare(
      `INSERT INTO advances
        (id, project_id, debtor_id, handler_id, amount_cents, date, purpose, note, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(id, body.projectId, body.debtorId, self.id, body.amountCents, body.date || todayIso(), body.purpose?.trim() || '项目借支', body.note ?? null, current, current);
    const row = getAdvance(id)!;
    writeAudit(request, session.accountId, 'advance.create', 'advance', id, null, serializeAdvance(row));
    return ok(reply, serializeAdvance(row), 201);
  });

  app.get('/advances/:id', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const advance = getAdvance(params.id);
    if (!advance) notFound('借支单不存在');
    const receipts = db().prepare(
      `SELECT id, amount_cents, date, method, account, deposited, note, voided_at, created_at
       FROM advance_receipts WHERE advance_id = ? AND voided_at IS NULL ORDER BY date DESC, created_at DESC`
    ).all(params.id) as Array<Record<string, unknown>>;
    const clearances = db().prepare(
      `SELECT id, offset_cents, date, note, reimbursement_id, created_at
       FROM clearances WHERE advance_id = ? ORDER BY date DESC, created_at DESC`
    ).all(params.id) as Array<Record<string, unknown>>;
    return ok(reply, {
      ...serializeAdvance(advance),
      receipts: receipts.map((receipt) => ({
        id: receipt.id,
        amountCents: receipt.amount_cents,
        date: receipt.date,
        method: receipt.method,
        account: receipt.account,
        deposited: Boolean(receipt.deposited),
        note: receipt.note,
        createdAt: receipt.created_at
      })),
      clearances: clearances.map((clearance) => ({
        id: clearance.id,
        offsetCents: clearance.offset_cents,
        date: clearance.date,
        note: clearance.note,
        reimbursementId: clearance.reimbursement_id,
        createdAt: clearance.created_at
      }))
    });
  });

  app.patch('/advances/:id', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = advancePatch.parse(request.body ?? {});
    const before = getAdvance(params.id);
    if (!before) notFound('借支单不存在');
    if (before.voided_at) conflict('ADVANCE_VOIDED', '借支单已经作废，不能修改');
    if (body.expectedVersion && body.expectedVersion !== before.version) conflict('VERSION_CONFLICT', '借支信息已变化，请刷新后再试');
    const received = advanceReceived(params.id);
    const cleared = advanceCleared(params.id);
    const nextAmount = body.amountCents ?? before.amount_cents;
    if (nextAmount < received) {
      unprocessable('ADVANCE_AMOUNT_TOO_LOW', `已到账 ${(received / 100).toFixed(2)} 元，借支金额不能小于已到账金额`);
    }
    if (nextAmount < cleared) {
      unprocessable('ADVANCE_AMOUNT_TOO_LOW', `已清账 ${(cleared / 100).toFixed(2)} 元，借支金额不能小于已清账金额`);
    }
    const nextPurpose = body.purpose !== undefined ? (body.purpose.trim() || '项目借支') : before.purpose;
    const nextNote = body.note !== undefined ? (body.note?.trim() || null) : before.note;
    db().prepare(
      `UPDATE advances SET amount_cents = ?, date = ?, purpose = ?, note = ?, updated_at = ?, version = version + 1 WHERE id = ?`
    ).run(nextAmount, body.date ?? before.date, nextPurpose, nextNote, nowIso(), params.id);
    const row = getAdvance(params.id)!;
    writeAudit(request, session.accountId, 'advance.update', 'advance', params.id, serializeAdvance(before), serializeAdvance(row));
    return ok(reply, serializeAdvance(row));
  });

  app.post('/advances/:id/void', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ reason: z.string().max(300).optional() }).parse(request.body ?? {});
    const advance = getAdvance(params.id);
    if (!advance) notFound('借支单不存在');
    if (advance.voided_at) conflict('ADVANCE_VOIDED', '借支单已经作废');
    const receipts = db().prepare('SELECT COUNT(*) AS c FROM advance_receipts WHERE advance_id = ? AND voided_at IS NULL').get(params.id) as { c: number };
    const clearances = db().prepare('SELECT COUNT(*) AS c FROM clearances WHERE advance_id = ?').get(params.id) as { c: number };
    if (receipts.c > 0 || clearances.c > 0) conflict('ADVANCE_IN_USE', '已有到账或清账记录，不能作废');
    const current = nowIso();
    withTransaction(() => {
      db().prepare('UPDATE advances SET voided_at = ?, void_reason = ?, updated_at = ?, version = version + 1 WHERE id = ?')
        .run(current, body.reason || null, current, params.id);
    });
    const row = getAdvance(params.id)!;
    writeAudit(request, session.accountId, 'advance.void', 'advance', params.id, serializeAdvance(advance), serializeAdvance(row));
    return ok(reply, serializeAdvance(row));
  });

  app.get('/advances/:id/receipts', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    if (!getAdvance(params.id)) notFound('借支单不存在');
    const rows = db().prepare(
      `SELECT id, amount_cents, date, method, account, deposited, note, created_at
       FROM advance_receipts WHERE advance_id = ? AND voided_at IS NULL ORDER BY date DESC, created_at DESC`
    ).all(params.id) as Array<Record<string, unknown>>;
    return ok(reply, rows.map((row) => ({
      id: row.id, amountCents: row.amount_cents, date: row.date, method: row.method,
      account: row.account, deposited: Boolean(row.deposited), note: row.note, createdAt: row.created_at
    })));
  });

  app.post('/advances/:id/receipts', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = receiptInput.parse(request.body);
    const advance = getAdvance(params.id);
    if (!advance) notFound('借支单不存在');
    if (advance.voided_at) conflict('ADVANCE_VOIDED', '借支单已作废');
    const received = advanceReceived(params.id);
    if (received + body.amountCents > advance.amount_cents) {
      unprocessable('RECEIPT_EXCEEDS_ADVANCE', `到账金额超过借支金额，剩余可到账 ${((advance.amount_cents - received) / 100).toFixed(2)} 元`);
    }
    const id = makeId('rc');
    const current = nowIso();
    withTransaction(() => {
      db().prepare(
        `INSERT INTO advance_receipts
          (id, advance_id, amount_cents, date, method, account, deposited, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, params.id, body.amountCents, body.date || todayIso(), body.method, body.account?.trim() || null, body.deposited === false ? 0 : 1, body.note ?? null, current, current);
      for (const fileId of body.fileIds || []) {
        const file = db().prepare('SELECT id, status FROM files WHERE id = ?').get(fileId) as { id: string; status: string } | undefined;
        if (!file) notFound('到账凭证文件不存在');
        if (file.status !== 'temporary' && file.status !== 'attached') unprocessable('FILE_UNAVAILABLE', '文件不可用');
        db().prepare(
          `INSERT INTO advance_receipt_files (id, receipt_id, file_id, sort_order, linked_at)
           VALUES (?, ?, ?, 0, ?)`
        ).run(makeId('arf'), id, fileId, current);
        db().prepare('UPDATE files SET status = ? WHERE id = ?').run('attached', fileId);
      }
    });
    writeAudit(request, session.accountId, 'advance.receipt.create', 'advance_receipt', id, null, body);
    return ok(reply, { id, amountCents: body.amountCents, date: body.date || todayIso(), method: body.method }, 201);
  });

  app.post('/advances/:id/receipts/:receiptId/void', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1), receiptId: z.string().min(1) }).parse(request.params);
    const body = z.object({ reason: z.string().max(300).optional() }).parse(request.body ?? {});
    const advance = getAdvance(params.id);
    if (!advance) notFound('借支单不存在');
    const receipt = db().prepare('SELECT id, amount_cents, voided_at FROM advance_receipts WHERE id = ? AND advance_id = ?').get(params.receiptId, params.id) as { id: string; amount_cents: number; voided_at: string | null } | undefined;
    if (!receipt) notFound('到账记录不存在');
    if (receipt.voided_at) conflict('RECEIPT_VOIDED', '到账记录已经作废');
    const cleared = db().prepare('SELECT COUNT(*) AS c FROM clearances WHERE advance_id = ?').get(params.id) as { c: number };
    if (cleared.c > 0) conflict('ADVANCE_IN_USE', '该借支已有清账记录，不能作废到账记录');
    if (custodyBalance(advance.debtor_id) - receipt.amount_cents < 0) {
      unprocessable('CUSTODY_INSUFFICIENT_AFTER_VOID', `${advance.debtor_name}的可用代管资金不足，作废这笔到账后余额会变成负数，请先作废相关支出或退还记录`);
    }
    const current = nowIso();
    withTransaction(() => {
      db().prepare('UPDATE advance_receipts SET voided_at = ?, void_reason = ?, updated_at = ? WHERE id = ?')
        .run(current, body.reason || null, current, params.receiptId);
      const files = db().prepare('SELECT file_id FROM advance_receipt_files WHERE receipt_id = ? AND removed_at IS NULL').all(params.receiptId) as Array<{ file_id: string }>;
      db().prepare('UPDATE advance_receipt_files SET removed_at = ? WHERE receipt_id = ? AND removed_at IS NULL').run(current, params.receiptId);
      for (const file of files) db().prepare("UPDATE files SET status = 'temporary' WHERE id = ? AND status = 'attached'").run(file.file_id);
    });
    writeAudit(request, session.accountId, 'advance.receipt.void', 'advance_receipt', params.receiptId, { amountCents: receipt.amount_cents }, null);
    return reply.code(204).send();
  });
}
