import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { conflict, notFound } from '../lib/errors.js';
import { ok } from '../lib/respond.js';
import { makeId, nowIso } from '../lib/time.js';
import { writeAudit } from '../lib/audit.js';
import { requireSession } from '../auth/session.js';

export const PROJECT_STATUS = ['筹备中', '进行中', '已完成', '已归档'] as const;

interface ProjectRow {
  id: string;
  name: string;
  planned_borrower_id: string;
  planned_borrower_name?: string;
  status: string;
  note: string | null;
  is_acceptance: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

function mapProject(row: ProjectRow) {
  return {
    id: row.id,
    name: row.name,
    plannedBorrowerId: row.planned_borrower_id,
    plannedBorrowerName: row.planned_borrower_name || undefined,
    status: row.status,
    note: row.note,
    isAcceptance: Boolean(row.is_acceptance),
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version
  };
}

const projectInput = z.object({
  name: z.string().trim().min(1, '请填写项目名称').max(80, '项目名称最多 80 个字'),
  plannedBorrowerId: z.string().min(1, '请选择计划借款人'),
  status: z.enum(PROJECT_STATUS).optional(),
  note: z.string().trim().max(500, '备注最多 500 个字').nullable().optional()
});

function selectProject(id: string): ProjectRow | undefined {
  return db().prepare(
    `SELECT p.*, person.name AS planned_borrower_name
     FROM projects p JOIN people person ON person.id = p.planned_borrower_id
     WHERE p.id = ?`
  ).get(id) as ProjectRow | undefined;
}

export function projectSummary(projectId: string) {
  const advance = db().prepare(
    'SELECT COALESCE(SUM(amount_cents), 0) AS total FROM advances WHERE project_id = ? AND voided_at IS NULL'
  ).get(projectId) as { total: number };
  const expense = db().prepare(
    'SELECT COALESCE(SUM(total_cents), 0) AS total FROM expenses WHERE project_id = ? AND voided_at IS NULL'
  ).get(projectId) as { total: number };
  const cleared = db().prepare(
    'SELECT COALESCE(SUM(offset_cents), 0) AS total FROM clearances WHERE project_id = ?'
  ).get(projectId) as { total: number };
  const missing = db().prepare(
    `SELECT COALESCE(SUM(e.total_cents), 0) AS total FROM expenses e
     WHERE e.project_id = ? AND e.voided_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL)`
  ).get(projectId) as { total: number };
  const noInvoice = db().prepare(
    `SELECT COALESCE(SUM(e.total_cents), 0) AS total FROM expenses e
     WHERE e.project_id = ? AND e.voided_at IS NULL
       AND EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL AND ef.attachment_kind = 'invoice')`
  ).get(projectId) as { total: number };
  const invoice = db().prepare(
    `SELECT COALESCE(SUM(e.total_cents), 0) AS total FROM expenses e
     WHERE e.project_id = ? AND e.voided_at IS NULL
       AND EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL AND ef.attachment_kind = 'invoice')`
  ).get(projectId) as { total: number };
  const reimbursing = db().prepare(
    `SELECT COALESCE(SUM(claim_amount_cents), 0) AS total FROM reimbursements
     WHERE project_id = ? AND status IN ('submitted', 'approving', 'approved', 'paper')`
  ).get(projectId) as { total: number };
  return {
    totalAdvanceCents: advance.total,
    totalExpenseCents: expense.total,
    outstandingCents: Math.max(0, advance.total - cleared.total),
    missingCents: missing.total,
    noInvoiceCents: noInvoice.total,
    invoiceCents: invoice.total,
    reimbursingCents: reimbursing.total
  };
}

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  app.get('/projects', async (request, reply) => {
    requireSession(request);
    const query = z.object({
      status: z.string().optional(),
      q: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(50)
    }).parse(request.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.status) { where.push('p.status = ?'); params.push(query.status); }
    if (query.q?.trim()) { where.push('p.name LIKE ?'); params.push(`%${query.q.trim()}%`); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (db().prepare(`SELECT COUNT(*) AS c FROM projects p ${clause}`).get(...params as never[]) as { c: number }).c;
    const rows = db().prepare(
      `SELECT p.*, person.name AS planned_borrower_name
       FROM projects p JOIN people person ON person.id = p.planned_borrower_id
       ${clause}
       ORDER BY p.status = '已归档', p.updated_at DESC
       LIMIT ? OFFSET ?`
    ).all(...params as never[], query.pageSize, (query.page - 1) * query.pageSize) as unknown as ProjectRow[];
    return ok(reply, {
      items: rows.map((row) => ({ ...mapProject(row), summary: projectSummary(row.id) })),
      page: { page: query.page, pageSize: query.pageSize, total }
    });
  });

  app.post('/projects', async (request, reply) => {
    const session = requireSession(request);
    const body = projectInput.parse(request.body);
    const person = db().prepare('SELECT id FROM people WHERE id = ?').get(body.plannedBorrowerId);
    if (!person) notFound('计划借款人不存在');
    const id = makeId('pr');
    const current = nowIso();
    db().prepare(
      `INSERT INTO projects (id, name, planned_borrower_id, status, note, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
    ).run(id, body.name, body.plannedBorrowerId, body.status || '进行中', body.note || null, current, current);
    const row = selectProject(id)!;
    writeAudit(request, session.accountId, 'project.create', 'project', id, null, mapProject(row));
    return ok(reply, mapProject(row), 201);
  });

  app.get('/projects/:id', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = selectProject(params.id);
    if (!row) notFound('项目不存在');
    return ok(reply, { ...mapProject(row), summary: projectSummary(params.id) });
  });

  app.patch('/projects/:id', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = projectInput.partial().extend({ expectedVersion: z.number().int().positive().optional() }).parse(request.body);
    const before = selectProject(params.id);
    if (!before) notFound('项目不存在');
    if (body.expectedVersion && body.expectedVersion !== before.version) conflict('VERSION_CONFLICT', '项目信息已变化，请刷新后再试');
    if (body.plannedBorrowerId) {
      const person = db().prepare('SELECT id FROM people WHERE id = ?').get(body.plannedBorrowerId);
      if (!person) notFound('计划借款人不存在');
    }
    db().prepare(
      `UPDATE projects SET name = ?, planned_borrower_id = ?, status = ?, note = ?, archived_at = ?, updated_at = ?, version = version + 1
       WHERE id = ?`
    ).run(
      body.name ?? before.name,
      body.plannedBorrowerId ?? before.planned_borrower_id,
      body.status ?? before.status,
      body.note !== undefined ? (body.note || null) : before.note,
      (body.status ?? before.status) === '已归档' ? (before.archived_at || nowIso()) : null,
      nowIso(),
      params.id
    );
    const row = selectProject(params.id)!;
    writeAudit(request, session.accountId, 'project.update', 'project', params.id, mapProject(before), mapProject(row));
    return ok(reply, mapProject(row));
  });

  app.get('/projects/:id/summary', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    if (!selectProject(params.id)) notFound('项目不存在');
    return ok(reply, projectSummary(params.id));
  });
}
