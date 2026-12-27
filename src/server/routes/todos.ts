import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { requireSession } from '../auth/session.js';
import { serializeExpense } from './expenses.js';
import { personalData } from './personal.js';

export async function todoRoutes(app: FastifyInstance): Promise<void> {
  app.get('/todos', async (request, reply) => {
    requireSession(request);
    const expenseRows = db().prepare(
      `SELECT e.*, p.name AS project_name FROM expenses e JOIN projects p ON p.id = e.project_id WHERE e.voided_at IS NULL`
    ).all() as Array<Record<string, unknown>>;
    const expenses = expenseRows.map((row) => serializeExpense(row as never));
    const reimbursements = db().prepare(
      `SELECT r.*, p.name AS project_name, person.name AS subject_name
       FROM reimbursements r JOIN projects p ON p.id = r.project_id JOIN people person ON person.id = r.subject_id`
    ).all() as Array<Record<string, unknown>>;
    const internal = db().prepare("SELECT COUNT(*) AS c FROM internal_transfers WHERE status = 'pending'").get() as { c: number };
    const personal = personalData();
    return ok(reply, {
      counts: {
        missing: expenses.filter((e) => e.status === 'missing').length,
        noinvoice: expenses.filter((e) => e.attachmentState === 'noInvoice' && e.status !== 'settled').length,
        ready: expenses.filter((e) => e.status === 'ready').length,
        approving: reimbursements.filter((r) => ['submitted', 'approving'].includes(String(r.status))).length,
        paper: reimbursements.filter((r) => r.status === 'approved').length,
        clearance: reimbursements.filter((r) => r.status === 'paper').length,
        personal: personal.groups.filter((g) => g.outstandingCents > 0).length,
        internal: internal.c
      }
    });
  });

  app.get('/todos/:type', async (request, reply) => {
    requireSession(request);
    const params = z.object({ type: z.enum(['missing', 'noinvoice', 'ready', 'approving', 'paper', 'clearance', 'personal', 'internal']) }).parse(request.params);
    if (['missing', 'noinvoice', 'ready'].includes(params.type)) {
      const rows = db().prepare(
        `SELECT e.*, p.name AS project_name FROM expenses e JOIN projects p ON p.id = e.project_id WHERE e.voided_at IS NULL`
      ).all() as Array<Record<string, unknown>>;
      const items = rows.map((row) => serializeExpense(row as never)).filter((item) => {
        if (params.type === 'missing') return item.status === 'missing';
        if (params.type === 'noinvoice') return item.attachmentState === 'noInvoice' && item.status !== 'settled';
        return item.status === 'ready';
      });
      return ok(reply, { type: params.type, items });
    }
    if (['approving', 'paper', 'clearance'].includes(params.type)) {
      const rows = db().prepare(
        `SELECT r.*, p.name AS project_name, person.name AS subject_name
         FROM reimbursements r JOIN projects p ON p.id = r.project_id JOIN people person ON person.id = r.subject_id
         ORDER BY r.created_at DESC`
      ).all() as Array<Record<string, unknown>>;
      const statuses = params.type === 'approving' ? ['submitted', 'approving'] : params.type === 'paper' ? ['approved'] : ['paper'];
      const items = rows.filter((row) => statuses.includes(String(row.status))).map((row) => ({
        id: row.id, number: row.number, projectName: row.project_name, subjectName: row.subject_name,
        status: row.status, claimAmountCents: row.claim_amount_cents, createdAt: row.created_at
      }));
      return ok(reply, { type: params.type, items });
    }
    if (params.type === 'personal') {
      return ok(reply, { type: params.type, items: personalData().groups.filter((group) => group.outstandingCents > 0) });
    }
    const rows = db().prepare(
      `SELECT i.id, i.payer_id, i.payee_id, i.amount_cents, i.status, i.reason, i.created_at,
              payer.name AS payer_name, payee.name AS payee_name
       FROM internal_transfers i JOIN people payer ON payer.id = i.payer_id JOIN people payee ON payee.id = i.payee_id
       WHERE i.status = 'pending' ORDER BY i.created_at DESC`
    ).all() as Array<Record<string, unknown>>;
    return ok(reply, {
      type: 'internal',
      items: rows.map((row) => ({
        id: row.id, payerId: row.payer_id, payeeId: row.payee_id, payerName: row.payer_name, payeeName: row.payee_name,
        amountCents: row.amount_cents, status: row.status, reason: row.reason, createdAt: row.created_at
      }))
    });
  });
}
