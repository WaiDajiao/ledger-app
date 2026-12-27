import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { makeId, nowIso, todayIso } from '../lib/time.js';
import { requireSession } from '../auth/session.js';
import { custodyBalance } from '../domain/advances.js';
import { writeAudit } from '../lib/audit.js';

function breakdown(personId: string) {
  const received = (db().prepare(
    `SELECT COALESCE(SUM(r.amount_cents), 0) AS total FROM advance_receipts r
     JOIN advances a ON a.id = r.advance_id
     WHERE a.debtor_id = ? AND a.voided_at IS NULL AND r.voided_at IS NULL`
  ).get(personId) as { total: number }).total;
  const spent = (db().prepare(
    `SELECT COALESCE(SUM(s.amount_cents), 0) AS total FROM expense_splits s
     JOIN expenses e ON e.id = s.expense_id
     WHERE s.payer_type = 'custody' AND s.payer_id = ? AND e.voided_at IS NULL`
  ).get(personId) as { total: number }).total;
  const returned = (db().prepare(
    'SELECT COALESCE(SUM(amount_cents), 0) AS total FROM returns WHERE person_id = ? AND voided_at IS NULL'
  ).get(personId) as { total: number }).total;
  return { receivedCents: received, spentCents: spent, returnedCents: returned, balanceCents: received - spent - returned };
}

export async function custodyRoutes(app: FastifyInstance): Promise<void> {
  app.get('/custody', async (request, reply) => {
    requireSession(request);
    const query = z.object({ personId: z.string().optional() }).parse(request.query);
    const people = db().prepare(
      'SELECT id, name, is_self FROM people ORDER BY is_self DESC, created_at ASC'
    ).all() as Array<{ id: string; name: string; is_self: number }>;
    const selected = query.personId ? people.filter((p) => p.id === query.personId) : people;
    if (query.personId && !selected.length) notFound('人员不存在');
    const summaries = selected.map((p) => ({ id: p.id, name: p.name, isSelf: Boolean(p.is_self), ...breakdown(p.id) }));
    const totalCents = summaries.reduce((sum, row) => sum + row.balanceCents, 0);
    const transactions: Array<Record<string, unknown>> = [];
    for (const person of selected) {
      const receipts = db().prepare(
        `SELECT r.id, r.amount_cents, r.date, r.method, r.note, a.id AS advance_id, a.purpose, p.name AS project_name
         FROM advance_receipts r JOIN advances a ON a.id = r.advance_id JOIN projects p ON p.id = a.project_id
         WHERE a.debtor_id = ? AND a.voided_at IS NULL AND r.voided_at IS NULL`
      ).all(person.id) as Array<Record<string, unknown>>;
      for (const r of receipts) {
        transactions.push({ id: r.id, personId: person.id, type: 'in', title: `到账 · ${r.method}`, sub: `${r.project_name} · ${r.purpose}`, date: r.date, amountCents: r.amount_cents, target: `/advances/${r.advance_id}` });
      }
      const spends = db().prepare(
        `SELECT s.id, s.amount_cents, e.date, e.merchant, e.category, p.name AS project_name
         FROM expense_splits s JOIN expenses e ON e.id = s.expense_id JOIN projects p ON p.id = e.project_id
         WHERE s.payer_type = 'custody' AND s.payer_id = ? AND e.voided_at IS NULL`
      ).all(person.id) as Array<Record<string, unknown>>;
      for (const s of spends) {
        transactions.push({ id: s.id, personId: person.id, type: 'out', title: `可用代管资金支出 · ${s.merchant}`, sub: `${s.project_name} · ${s.category}`, date: s.date, amountCents: -(s.amount_cents as number), target: '/expenses' });
      }
      const returnRows = db().prepare(
        'SELECT id, amount_cents, date, method, note FROM returns WHERE person_id = ? AND voided_at IS NULL'
      ).all(person.id) as Array<Record<string, unknown>>;
      for (const r of returnRows) {
        transactions.push({ id: r.id, personId: person.id, type: 'return', title: `退还 / 转出 · ${r.method}`, sub: r.note || '可用代管资金退还', date: r.date, amountCents: -(r.amount_cents as number), target: '/custody' });
      }
    }
    transactions.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return ok(reply, { totalCents, people: summaries, transactions });
  });

  app.get('/returns', async (request, reply) => {
    requireSession(request);
    const query = z.object({ personId: z.string().optional() }).parse(request.query);
    const rows = db().prepare(
      `SELECT id, person_id, project_id, amount_cents, date, method, note, created_at
       FROM returns WHERE voided_at IS NULL ${query.personId ? 'AND person_id = ?' : ''}
       ORDER BY date DESC, created_at DESC`
    ).all(...(query.personId ? [query.personId] : [])) as Array<Record<string, unknown>>;
    return ok(reply, rows.map((r) => ({
      id: r.id, personId: r.person_id, projectId: r.project_id, amountCents: r.amount_cents,
      date: r.date, method: r.method, note: r.note, createdAt: r.created_at
    })));
  });

  app.post('/returns', async (request, reply) => {
    const session = requireSession(request);
    const body = z.object({
      personId: z.string().min(1),
      projectId: z.string().nullable().optional(),
      amountCents: z.number().int().positive(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      method: z.enum(['银行转账', '现金', '其他']),
      note: z.string().max(500).nullable().optional()
    }).parse(request.body);
    const person = db().prepare('SELECT id FROM people WHERE id = ?').get(body.personId);
    if (!person) notFound('人员不存在');
    const balance = custodyBalance(body.personId);
    if (body.amountCents > balance) {
      unprocessable('RETURN_EXCEEDS_CUSTODY', `退还金额超过当前可用代管资金 ${(balance / 100).toFixed(2)} 元`);
    }
    const id = makeId('ret');
    const current = nowIso();
    db().prepare(
      `INSERT INTO returns (id, person_id, project_id, amount_cents, date, method, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, body.personId, body.projectId || null, body.amountCents, body.date || todayIso(), body.method, body.note ?? null, current, current);
    writeAudit(request, session.accountId, 'return.create', 'return', id, null, body);
    return ok(reply, { id, ...body, date: body.date || todayIso() }, 201);
  });

  app.post('/returns/:id/void', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = db().prepare('SELECT id, amount_cents, person_id, voided_at FROM returns WHERE id = ?').get(params.id) as { id: string; amount_cents: number; person_id: string; voided_at: string | null } | undefined;
    if (!row) notFound('退还记录不存在');
    if (row.voided_at) return reply.code(204).send();
    db().prepare('UPDATE returns SET voided_at = ?, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), params.id);
    writeAudit(request, session.accountId, 'return.void', 'return', params.id, { amountCents: row.amount_cents, personId: row.person_id }, null);
    return reply.code(204).send();
  });
}
