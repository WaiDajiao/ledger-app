import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { makeId, nowIso, todayIso } from '../lib/time.js';
import { requireSession } from '../auth/session.js';
import { withTransaction } from '../lib/transaction.js';
import { writeAudit } from '../lib/audit.js';

const STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  approving: '审批中',
  approved: '已批准',
  paper: '已交纸质',
  cleared: '财务已清账',
  rejected: '已驳回'
};

interface ReimbursementRow {
  id: string;
  number: string;
  project_id: string;
  project_name?: string;
  subject_id: string;
  subject_name?: string;
  status: string;
  claim_amount_cents: number;
  personal_contribution_cents: number;
  reject_reason: string | null;
  no_paper_reason: string | null;
  submitted_at: string | null;
  approving_at: string | null;
  approved_at: string | null;
  paper_at: string | null;
  cleared_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

interface ItemRow {
  id: string;
  expense_id: string;
  split_id: string;
  bearer_id: string;
  amount_cents: number;
  self_borne_cents: number;
  is_subject: number;
}

function getReimbursement(id: string): ReimbursementRow | undefined {
  return db().prepare(
    `SELECT r.*, p.name AS project_name, person.name AS subject_name
     FROM reimbursements r
     JOIN projects p ON p.id = r.project_id
     JOIN people person ON person.id = r.subject_id
     WHERE r.id = ?`
  ).get(id) as unknown as ReimbursementRow | undefined;
}

function itemsOf(id: string): ItemRow[] {
  return db().prepare(
    'SELECT id, expense_id, split_id, bearer_id, amount_cents, self_borne_cents, is_subject FROM reimbursement_items WHERE reimbursement_id = ? ORDER BY id'
  ).all(id) as unknown as ItemRow[];
}

function totalOf(id: string): number {
  return (db().prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM reimbursement_items WHERE reimbursement_id = ?').get(id) as { total: number }).total;
}

function serializeReimbursement(row: ReimbursementRow) {
  return {
    id: row.id,
    number: row.number,
    projectId: row.project_id,
    projectName: row.project_name,
    subjectId: row.subject_id,
    subjectName: row.subject_name,
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] || row.status,
    actualCents: totalOf(row.id),
    claimAmountCents: row.claim_amount_cents,
    personalContributionCents: row.personal_contribution_cents,
    rejectReason: row.reject_reason,
    noPaperReason: row.no_paper_reason,
    submittedAt: row.submitted_at,
    approvingAt: row.approving_at,
    approvedAt: row.approved_at,
    paperAt: row.paper_at,
    clearedAt: row.cleared_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version
  };
}

function nextNumber(): string {
  const year = new Date().getFullYear();
  const numbers = db().prepare('SELECT number FROM reimbursements').all() as Array<{ number: string }>;
  const max = numbers.reduce((highest, row) => {
    const match = String(row.number).match(/(\d+)\s*$/);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  return `BX-${year}-${String(max + 1).padStart(3, '0')}`;
}

function allocateSelfBorne(reimbursementId: string, amount: number, subjectId: string, selfId: string): void {
  let remaining = amount;
  const items = itemsOf(reimbursementId)
    .map((item) => ({ item, split: db().prepare('SELECT bearer_id, payer_type, payer_id FROM expense_splits WHERE id = ?').get(item.split_id) as { bearer_id: string; payer_type: string; payer_id: string | null } | undefined }))
    .filter((x) => x.split)
    .sort((a, b) => {
      const rank = (x: { item: ItemRow; split?: { bearer_id: string; payer_type: string; payer_id: string | null } }) => {
        if (x.split?.bearer_id === subjectId && x.split.payer_type === 'personal' && x.split.payer_id === selfId) return 0;
        return x.split?.bearer_id === subjectId ? 1 : 2;
      };
      return rank(a) - rank(b);
    });
  for (const { item } of items) {
    if (remaining <= 0) break;
    const available = Math.max(0, item.amount_cents - item.self_borne_cents);
    const take = Math.min(available, remaining);
    if (take > 0) {
      db().prepare('UPDATE reimbursement_items SET self_borne_cents = self_borne_cents + ? WHERE id = ?').run(take, item.id);
      remaining -= take;
    }
  }
}

function addTimeline(reimbursementId: string, status: string, note: string): void {
  db().prepare(
    'INSERT INTO reimbursement_timeline (id, reimbursement_id, status, note, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(makeId('tl'), reimbursementId, status, note, nowIso());
}

function setStatus(reimbursementId: string, status: string, extra: { note: string; timestampField?: 'submitted_at' | 'approving_at' | 'approved_at' | 'paper_at' | 'cleared_at' }): ReimbursementRow {
  const current = nowIso();
  if (extra.timestampField) {
    db().prepare(`UPDATE reimbursements SET status = ?, ${extra.timestampField} = ?, updated_at = ?, version = version + 1 WHERE id = ?`)
      .run(status, current, current, reimbursementId);
  } else {
    db().prepare('UPDATE reimbursements SET status = ?, updated_at = ?, version = version + 1 WHERE id = ?')
      .run(status, current, reimbursementId);
  }
  addTimeline(reimbursementId, status, extra.note);
  return getReimbursement(reimbursementId)!;
}

function subjectOutstanding(subjectId: string, projectId: string): number {
  const rows = db().prepare(
    `SELECT a.id, a.amount_cents, COALESCE((SELECT SUM(c.offset_cents) FROM clearances c WHERE c.advance_id = a.id), 0) AS cleared
     FROM advances a WHERE a.project_id = ? AND a.debtor_id = ? AND a.voided_at IS NULL
     ORDER BY a.date ASC, a.created_at ASC`
  ).all(projectId, subjectId) as Array<{ id: string; amount_cents: number; cleared: number }>;
  return rows.reduce((sum, row) => sum + Math.max(0, row.amount_cents - row.cleared), 0);
}

function allocateAdvances(subjectId: string, projectId: string, amount: number): Array<{ advanceId: string; amountCents: number }> {
  let remaining = amount;
  const result: Array<{ advanceId: string; amountCents: number }> = [];
  const rows = db().prepare(
    `SELECT a.id, a.amount_cents, COALESCE((SELECT SUM(c.offset_cents) FROM clearances c WHERE c.advance_id = a.id), 0) AS cleared
     FROM advances a WHERE a.project_id = ? AND a.debtor_id = ? AND a.voided_at IS NULL
     ORDER BY a.date ASC, a.created_at ASC`
  ).all(projectId, subjectId) as Array<{ id: string; amount_cents: number; cleared: number }>;
  for (const row of rows) {
    if (remaining <= 0) break;
    const outstanding = Math.max(0, row.amount_cents - row.cleared);
    const take = Math.min(outstanding, remaining);
    if (take > 0) {
      result.push({ advanceId: row.id, amountCents: take });
      remaining -= take;
    }
  }
  if (remaining > 0) unprocessable('CLEARANCE_EXCEEDS_OUTSTANDING', '冲借支金额超过该主体在本项目的未清借支');
  return result;
}

const ROLLBACK_STEPS: Record<string, { next: string; note: string; sql: string }> = {
  approving: {
    next: 'draft',
    note: '回退：撤回提交，回到草稿',
    sql: 'UPDATE reimbursements SET status = ?, submitted_at = NULL, approving_at = NULL, reject_reason = NULL, updated_at = ?, version = version + 1 WHERE id = ?'
  },
  rejected: {
    next: 'approving',
    note: '回退：撤销驳回，回到审批中',
    sql: 'UPDATE reimbursements SET status = ?, reject_reason = NULL, updated_at = ?, version = version + 1 WHERE id = ?'
  },
  submitted: {
    next: 'draft',
    note: '回退：撤回提交，回到草稿',
    sql: 'UPDATE reimbursements SET status = ?, submitted_at = NULL, approving_at = NULL, reject_reason = NULL, updated_at = ?, version = version + 1 WHERE id = ?'
  },
  approved: {
    next: 'approving',
    note: '回退：撤销审批通过，回到审批中',
    sql: 'UPDATE reimbursements SET status = ?, approved_at = NULL, updated_at = ?, version = version + 1 WHERE id = ?'
  },
  paper: {
    next: 'approved',
    note: '回退：撤销纸质确认，回到已批准',
    sql: 'UPDATE reimbursements SET status = ?, paper_at = NULL, no_paper_reason = NULL, updated_at = ?, version = version + 1 WHERE id = ?'
  }
};

function reverseClearance(id: string, note: string): ReimbursementRow {
  const settled = db().prepare(
    "SELECT COUNT(*) AS c FROM internal_transfers WHERE source_type = 'reimbursement' AND source_id = ? AND status = 'settled'"
  ).get(id) as { c: number };
  if (settled.c > 0) conflict('REVERSE_BLOCKED_INTERNAL_SETTLED', '内部往来已经结算，不能反清账');
  const current = nowIso();
  withTransaction(() => {
    const settlement = db().prepare("SELECT id FROM reimbursement_settlements WHERE reimbursement_id = ? AND status = 'active'").get(id) as { id: string } | undefined;
    if (settlement) {
      db().prepare("UPDATE reimbursement_settlements SET status = 'reversed', reversed_at = ? WHERE id = ?").run(current, settlement.id);
    }
    db().prepare('DELETE FROM clearances WHERE reimbursement_id = ?').run(id);
    db().prepare("DELETE FROM internal_transfers WHERE source_type = 'reimbursement' AND source_id = ? AND status = 'pending'").run(id);
    db().prepare("DELETE FROM recoveries WHERE source_type = 'reimbursement' AND source_id = ? AND voided_at IS NULL").run(id);
    for (const item of itemsOf(id)) {
      db().prepare("UPDATE expense_splits SET settlement_status = 'pending', settled_at = NULL WHERE id = ?").run(item.split_id);
    }
    db().prepare('UPDATE reimbursements SET status = ?, cleared_at = NULL, updated_at = ?, version = version + 1 WHERE id = ?')
      .run('paper', current, id);
    addTimeline(id, 'paper', note);
  });
  return getReimbursement(id)!;
}

const reimbursementInputSchema = z.object({
  projectId: z.string().min(1),
  subjectId: z.string().min(1),
  expenseIds: z.array(z.string().min(1)).min(1),
  claimAmountCents: z.number().int().min(0).optional(),
  mode: z.enum(['draft', 'submit']).default('draft')
});

interface SplitRow {
  id: string;
  expense_id: string;
  bearer_id: string;
  amount_cents: number;
  payer_type: string;
  payer_id: string | null;
}

function validateReimbursementInput(body: z.infer<typeof reimbursementInputSchema>, excludeReimbursementId?: string) {
  const project = db().prepare('SELECT id, name, status FROM projects WHERE id = ?').get(body.projectId) as { id: string; name: string; status: string } | undefined;
  if (!project) notFound('项目不存在');
  if (project.status === '已归档') unprocessable('PROJECT_ARCHIVED', '已归档项目不能新建或修改报销');
  const subject = db().prepare('SELECT id, name FROM people WHERE id = ?').get(body.subjectId) as { id: string; name: string } | undefined;
  if (!subject) unprocessable('PERSON_NOT_FOUND', '报销主体不存在');
  const self = db().prepare('SELECT id FROM people WHERE is_self = 1 LIMIT 1').get() as { id: string } | undefined;
  if (!self) notFound('缺少“我”的人员记录');
  const expenseIds = [...new Set(body.expenseIds)];
  const expenses = expenseIds.map((id) => db().prepare(
    'SELECT id, project_id, total_cents, voided_at FROM expenses WHERE id = ?'
  ).get(id) as { id: string; project_id: string; total_cents: number; voided_at: string | null } | undefined);
  if (expenses.some((expense) => !expense)) notFound('有支出不存在');
  if (expenses.some((expense) => expense!.project_id !== body.projectId)) unprocessable('EXPENSE_PROJECT_MISMATCH', '不同项目的支出不能放在同一张报销单');
  if (expenses.some((expense) => expense!.voided_at)) unprocessable('EXPENSE_VOIDED', '已作废支出不能报销');
  const excludeClause = excludeReimbursementId ? ' AND r.id != ?' : '';
  const blockedParams = excludeReimbursementId ? [excludeReimbursementId, ...expenseIds] : expenseIds;
  const blocked = db().prepare(
    `SELECT DISTINCT i.expense_id FROM reimbursement_items i JOIN reimbursements r ON r.id = i.reimbursement_id
     WHERE r.status != 'rejected'${excludeClause} AND i.expense_id IN (${expenseIds.map(() => '?').join(',')})`
  ).all(...blockedParams) as Array<{ expense_id: string }>;
  if (blocked.length) conflict('EXPENSE_ALREADY_REIMBURSED', '有支出已经加入其他报销单');
  for (const expense of expenses) {
    const files = db().prepare(
      'SELECT COUNT(*) AS c FROM expense_files WHERE expense_id = ? AND removed_at IS NULL'
    ).get(expense!.id) as { c: number };
    if (!files.c) unprocessable('EXPENSE_ATTACHMENT_REQUIRED', '有支出没有任何附件，不能报销');
  }
  const allSplits = expenses.flatMap((expense) => db().prepare(
    'SELECT id, expense_id, bearer_id, amount_cents, payer_type, payer_id FROM expense_splits WHERE expense_id = ?'
  ).all(expense!.id) as unknown as SplitRow[]);
  const actual = allSplits.reduce((sum, split) => sum + split.amount_cents, 0);
  const claim = body.claimAmountCents ?? actual;
  if (claim < 0 || claim > actual) unprocessable('REIMBURSEMENT_AMOUNT_INVALID', '公司报销金额必须大于等于 0 且不超过实际支出');
  const personal = actual - claim;
  return { expenseIds, allSplits, claim, personal, self };
}

export async function reimbursementRoutes(app: FastifyInstance): Promise<void> {
  app.get('/reimbursements', async (request, reply) => {
    requireSession(request);
    const query = z.object({
      projectId: z.string().optional(),
      subjectId: z.string().optional(),
      status: z.string().optional(),
      q: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(50)
    }).parse(request.query);
    const where = ['1 = 1'];
    const params: unknown[] = [];
    if (query.projectId) { where.push('r.project_id = ?'); params.push(query.projectId); }
    if (query.subjectId) { where.push('r.subject_id = ?'); params.push(query.subjectId); }
    if (query.status) { where.push('r.status = ?'); params.push(query.status); }
    if (query.q?.trim()) { where.push('(r.number LIKE ? OR p.name LIKE ?)'); params.push(`%${query.q.trim()}%`, `%${query.q.trim()}%`); }
    const total = (db().prepare(
      `SELECT COUNT(*) AS c FROM reimbursements r JOIN projects p ON p.id = r.project_id JOIN people person ON person.id = r.subject_id
       WHERE ${where.join(' AND ')}`
    ).get(...(params as never[])) as { c: number }).c;
    const rows = db().prepare(
      `SELECT r.*, p.name AS project_name, person.name AS subject_name
       FROM reimbursements r JOIN projects p ON p.id = r.project_id JOIN people person ON person.id = r.subject_id
       WHERE ${where.join(' AND ')}
       ORDER BY r.created_at DESC LIMIT ? OFFSET ?`
    ).all(...(params as never[]), query.pageSize, (query.page - 1) * query.pageSize) as unknown as ReimbursementRow[];
    return ok(reply, { items: rows.map(serializeReimbursement), page: { page: query.page, pageSize: query.pageSize, total } });
  });

  app.post('/reimbursements', async (request, reply) => {
    const session = requireSession(request);
    const body = reimbursementInputSchema.parse(request.body);
    const { expenseIds, allSplits, claim, personal, self } = validateReimbursementInput(body);
    const id = makeId('rb');
    const number = nextNumber();
    const current = nowIso();
    const submitting = body.mode === 'submit';
    const status = submitting ? 'approving' : 'draft';
    withTransaction(() => {
      db().prepare(
        `INSERT INTO reimbursements
          (id, number, project_id, subject_id, status, claim_amount_cents, personal_contribution_cents, created_at, updated_at, version, submitted_at, approving_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      ).run(id, number, body.projectId, body.subjectId, status, claim, personal, current, current, submitting ? current : null, submitting ? current : null);
      for (const split of allSplits) {
        db().prepare(
          `INSERT INTO reimbursement_items
            (id, reimbursement_id, expense_id, split_id, bearer_id, amount_cents, self_borne_cents, is_subject, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
        ).run(makeId('ri'), id, split.expense_id, split.id, split.bearer_id, split.amount_cents, split.bearer_id === body.subjectId ? 1 : 0, current);
      }
      if (personal > 0) allocateSelfBorne(id, personal, body.subjectId, self.id);
      addTimeline(id, 'draft', `创建报销单（${expenseIds.length} 笔支出）`);
      if (submitting) {
        addTimeline(id, 'submitted', '已提交申请');
        addTimeline(id, 'approving', '审批中');
      }
    });
    const row = getReimbursement(id)!;
    writeAudit(request, session.accountId, 'reimbursement.create', 'reimbursement', id, null, serializeReimbursement(row));
    return ok(reply, serializeReimbursement(row), 201);
  });

  app.patch('/reimbursements/:id', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (row.status !== 'draft') conflict('REIMBURSEMENT_INVALID_STATUS', '只有草稿状态的报销单可以编辑');
    const body = reimbursementInputSchema.extend({ expectedVersion: z.number().int().positive().optional() }).parse(request.body);
    if (body.expectedVersion !== undefined && body.expectedVersion !== row.version) conflict('VERSION_CONFLICT', '报销单已变化，请刷新后再试');
    const { expenseIds, allSplits, claim, personal, self } = validateReimbursementInput(body, params.id);
    const current = nowIso();
    const submitting = body.mode === 'submit';
    withTransaction(() => {
      db().prepare(
        `UPDATE reimbursements
         SET project_id = ?, subject_id = ?, claim_amount_cents = ?, personal_contribution_cents = ?,
             status = ?, submitted_at = ?, approving_at = ?, reject_reason = NULL, updated_at = ?, version = version + 1
         WHERE id = ?`
      ).run(
        body.projectId, body.subjectId, claim, personal,
        submitting ? 'approving' : 'draft',
        submitting ? current : null, submitting ? current : null,
        current, params.id
      );
      db().prepare('DELETE FROM reimbursement_items WHERE reimbursement_id = ?').run(params.id);
      for (const split of allSplits) {
        db().prepare(
          `INSERT INTO reimbursement_items
            (id, reimbursement_id, expense_id, split_id, bearer_id, amount_cents, self_borne_cents, is_subject, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`
        ).run(makeId('ri'), params.id, split.expense_id, split.id, split.bearer_id, split.amount_cents, split.bearer_id === body.subjectId ? 1 : 0, current);
      }
      if (personal > 0) allocateSelfBorne(params.id, personal, body.subjectId, self.id);
      addTimeline(params.id, 'draft', `修改草稿（${expenseIds.length} 笔支出）`);
      if (submitting) {
        addTimeline(params.id, 'submitted', '已提交申请');
        addTimeline(params.id, 'approving', '审批中');
      }
    });
    const updated = getReimbursement(params.id)!;
    writeAudit(request, session.accountId, 'reimbursement.update', 'reimbursement', params.id,
      { status: row.status, claimAmountCents: row.claim_amount_cents, personalContributionCents: row.personal_contribution_cents },
      { status: updated.status, mode: body.mode, claimAmountCents: updated.claim_amount_cents, personalContributionCents: updated.personal_contribution_cents });
    return ok(reply, serializeReimbursement(updated));
  });

  app.get('/reimbursements/:id', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    const items = itemsOf(params.id);
    const expenses = [...new Set(items.map((item) => item.expense_id))].map((expenseId) => {
      const expense = db().prepare('SELECT e.*, p.name AS project_name FROM expenses e JOIN projects p ON p.id = e.project_id WHERE e.id = ?').get(expenseId) as Record<string, unknown>;
      return {
        id: expense?.id, merchant: expense?.merchant, date: expense?.date, category: expense?.category,
        totalCents: expense?.total_cents, projectName: expense?.project_name,
        splits: items.filter((item) => item.expense_id === expenseId).map((item) => ({
          id: item.id, splitId: item.split_id, bearerId: item.bearer_id,
          bearerName: (db().prepare('SELECT name FROM people WHERE id = ?').get(item.bearer_id) as { name: string } | undefined)?.name,
          amountCents: item.amount_cents, selfBorneCents: item.self_borne_cents, isSubject: Boolean(item.is_subject)
        }))
      };
    });
    const timeline = db().prepare(
      'SELECT id, status, note, created_at FROM reimbursement_timeline WHERE reimbursement_id = ? ORDER BY created_at ASC, rowid ASC'
    ).all(params.id) as Array<Record<string, unknown>>;
    const internal = db().prepare(
      "SELECT id, payer_id, payee_id, amount_cents, status, reason FROM internal_transfers WHERE source_type = 'reimbursement' AND source_id = ?"
    ).all(params.id) as Array<Record<string, unknown>>;
    const settlement = db().prepare(
      "SELECT id, method, offset_cents, payment_cents, payee_id, date, note, status FROM reimbursement_settlements WHERE reimbursement_id = ? AND status = 'active'"
    ).get(params.id) as Record<string, unknown> | undefined;
    return ok(reply, {
      ...serializeReimbursement(row),
      items,
      expenses,
      timeline: timeline.map((t) => ({ id: t.id, status: t.status, note: t.note, createdAt: t.created_at })),
      internal: internal.map((i) => ({
        id: i.id, payerId: i.payer_id, payeeId: i.payee_id, amountCents: i.amount_cents, status: i.status, reason: i.reason
      })),
      settlement: settlement ? {
        id: settlement.id, method: settlement.method, offsetCents: settlement.offset_cents,
        paymentCents: settlement.payment_cents, payeeId: settlement.payee_id, date: settlement.date, note: settlement.note
      } : null
    });
  });

  app.post('/reimbursements/:id/submit', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (!['draft', 'rejected'].includes(row.status)) conflict('REIMBURSEMENT_INVALID_STATUS', '当前状态不能提交');
    const invalidExpenses = db().prepare(
      `SELECT e.id, e.merchant, e.voided_at,
              (SELECT COUNT(*) FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL) AS active_files
       FROM reimbursement_items ri JOIN expenses e ON e.id = ri.expense_id
       WHERE ri.reimbursement_id = ?`
    ).all(params.id) as Array<{ id: string; merchant: string; voided_at: string | null; active_files: number }>;
    if (invalidExpenses.some((expense) => expense.voided_at)) unprocessable('EXPENSE_VOIDED', '报销单中有已作废支出，请先编辑报销单移除后再提交');
    if (invalidExpenses.some((expense) => !expense.active_files)) unprocessable('EXPENSE_ATTACHMENT_REQUIRED', '报销单中有支出缺少附件，请先补齐附件后再提交');
    const current = nowIso();
    withTransaction(() => {
      db().prepare(
        `UPDATE reimbursements
         SET status = 'approving', submitted_at = ?, approving_at = ?, reject_reason = NULL, updated_at = ?, version = version + 1
         WHERE id = ?`
      ).run(current, current, current, params.id);
      addTimeline(params.id, 'submitted', '已提交申请');
      addTimeline(params.id, 'approving', '审批中');
    });
    const updated = getReimbursement(params.id)!;
    writeAudit(request, session.accountId, 'reimbursement.submit', 'reimbursement', params.id, { status: row.status }, { status: updated.status });
    return ok(reply, serializeReimbursement(updated));
  });

  app.post('/reimbursements/:id/start-approval', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (row.status === 'approving') return ok(reply, serializeReimbursement(row));
    if (row.status !== 'submitted') conflict('REIMBURSEMENT_INVALID_STATUS', '当前状态不能进入审批');
    const updated = setStatus(params.id, 'approving', { note: '审批中', timestampField: 'approving_at' });
    writeAudit(request, session.accountId, 'reimbursement.start_approval', 'reimbursement', params.id, { status: row.status }, { status: updated.status });
    return ok(reply, serializeReimbursement(updated));
  });

  app.post('/reimbursements/:id/approve', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (row.status !== 'approving') conflict('REIMBURSEMENT_INVALID_STATUS', '只有审批中的报销单可以审批通过');
    const updated = setStatus(params.id, 'approved', { note: '审批通过', timestampField: 'approved_at' });
    writeAudit(request, session.accountId, 'reimbursement.approve', 'reimbursement', params.id, { status: row.status }, { status: updated.status });
    return ok(reply, serializeReimbursement(updated));
  });

  app.post('/reimbursements/:id/reject', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ reason: z.string().trim().min(1).max(300) }).parse(request.body);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (!['submitted', 'approving'].includes(row.status)) conflict('REIMBURSEMENT_INVALID_STATUS', '当前状态不能驳回');
    db().prepare('UPDATE reimbursements SET status = ?, reject_reason = ?, updated_at = ?, version = version + 1 WHERE id = ?')
      .run('rejected', body.reason, nowIso(), params.id);
    addTimeline(params.id, 'rejected', body.reason);
    const next = getReimbursement(params.id)!;
    writeAudit(request, session.accountId, 'reimbursement.reject', 'reimbursement', params.id, { status: row.status }, { status: next.status, reason: body.reason });
    return ok(reply, serializeReimbursement(next));
  });

  app.post('/reimbursements/:id/no-paper', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ reason: z.string().trim().min(1).max(300) }).parse(request.body);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (row.status !== 'approved') conflict('REIMBURSEMENT_INVALID_STATUS', '只有已批准的报销单可以处理纸质');
    db().prepare('UPDATE reimbursements SET no_paper_reason = ?, status = ?, paper_at = ?, updated_at = ?, version = version + 1 WHERE id = ?')
      .run(body.reason, 'paper', nowIso(), nowIso(), params.id);
    addTimeline(params.id, 'paper', `无需纸质：${body.reason}`);
    const next = getReimbursement(params.id)!;
    writeAudit(request, session.accountId, 'reimbursement.no_paper', 'reimbursement', params.id, { status: row.status }, { status: next.status, reason: body.reason });
    return ok(reply, serializeReimbursement(next));
  });

  app.post('/reimbursements/:id/confirm-paper', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (row.status !== 'approved') conflict('REIMBURSEMENT_INVALID_STATUS', '只有已批准的报销单可以确认纸质');
    db().prepare('UPDATE reimbursements SET status = ?, paper_at = ?, updated_at = ?, version = version + 1 WHERE id = ?')
      .run('paper', nowIso(), nowIso(), params.id);
    addTimeline(params.id, 'paper', row.no_paper_reason ? '标记无需纸质' : '纸质凭证已交财务');
    const next = getReimbursement(params.id)!;
    writeAudit(request, session.accountId, 'reimbursement.confirm_paper', 'reimbursement', params.id, { status: row.status }, { status: next.status });
    return ok(reply, serializeReimbursement(next));
  });

  app.post('/reimbursements/:id/clear', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({
      method: z.enum(['offset', 'payment', 'both']),
      offsetCents: z.number().int().min(0),
      paymentCents: z.number().int().min(0),
      payeeId: z.string().nullable().optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      note: z.string().max(500).optional()
    }).parse(request.body);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (row.status !== 'paper') conflict('REIMBURSEMENT_INVALID_STATUS', '只有已交纸质的报销单可以清账');
    if (body.offsetCents <= 0 && body.paymentCents <= 0) unprocessable('SETTLEMENT_AMOUNT_REQUIRED', '冲借支和打款金额至少填一项');
    if (body.offsetCents + body.paymentCents > row.claim_amount_cents) unprocessable('SETTLEMENT_EXCEEDS_CLAIM', '冲借支 + 打款不能超过公司报销金额');
    if (body.offsetCents > subjectOutstanding(row.subject_id, row.project_id)) unprocessable('CLEARANCE_EXCEEDS_OUTSTANDING', '冲借支金额超过该主体的未清借支');
    if (body.paymentCents > 0 && !body.payeeId) unprocessable('SETTLEMENT_REQUIRES_PAYEE', '打款需要选择收款人');
    const settlementId = makeId('st');
    const current = nowIso();
    const clearDate = body.date || todayIso();
    withTransaction(() => {
      db().prepare(
        `INSERT INTO reimbursement_settlements
          (id, reimbursement_id, method, claim_amount_cents, personal_contribution_cents, offset_cents, payment_cents, payee_id, date, note, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
      ).run(settlementId, params.id, body.method, row.claim_amount_cents, row.personal_contribution_cents, body.offsetCents, body.paymentCents, body.paymentCents > 0 ? (body.payeeId ?? null) : null, clearDate, body.note || null, current);
      for (const allocation of body.offsetCents > 0 ? allocateAdvances(row.subject_id, row.project_id, body.offsetCents) : []) {
        db().prepare(
          `INSERT INTO clearances (id, settlement_id, reimbursement_id, project_id, debtor_id, advance_id, offset_cents, date, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(makeId('cl'), settlementId, params.id, row.project_id, row.subject_id, allocation.advanceId, allocation.amountCents, clearDate, body.note || '财务清账', current);
      }
      const items = itemsOf(params.id);
      for (const item of items) {
        const split = db().prepare('SELECT bearer_id, payer_type, payer_id FROM expense_splits WHERE id = ?').get(item.split_id) as { bearer_id: string; payer_type: string; payer_id: string | null } | undefined;
        if (!split) continue;
        if (split.bearer_id !== row.subject_id) {
          db().prepare(
            `INSERT INTO internal_transfers (id, payer_id, payee_id, amount_cents, status, source_type, source_id, split_id, reason, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'pending', 'reimbursement', ?, ?, '跨人成本份额', ?, ?)`
          ).run(makeId('int'), split.bearer_id, row.subject_id, item.amount_cents, params.id, item.split_id, current, current);
        } else if (split.payer_type === 'personal' && split.payer_id && split.payer_id !== row.subject_id) {
          db().prepare(
            `INSERT INTO internal_transfers (id, payer_id, payee_id, amount_cents, status, source_type, source_id, split_id, reason, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'pending', 'reimbursement', ?, ?, '代垫费用', ?, ?)`
          ).run(makeId('int'), row.subject_id, split.payer_id, item.amount_cents, params.id, item.split_id, current, current);
        } else if (split.payer_type === 'custody' && split.payer_id && split.payer_id !== row.subject_id) {
          db().prepare(
            `INSERT INTO internal_transfers (id, payer_id, payee_id, amount_cents, status, source_type, source_id, split_id, reason, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'pending', 'reimbursement', ?, ?, '代管资金代付', ?, ?)`
          ).run(makeId('int'), row.subject_id, split.payer_id, item.amount_cents, params.id, item.split_id, current, current);
        }
      }
      const selfId = (db().prepare('SELECT id FROM people WHERE is_self = 1 LIMIT 1').get() as { id: string } | undefined)?.id;
      if (selfId && row.subject_id === selfId) {
        let recoverRemaining = body.offsetCents + body.paymentCents;
        for (const item of items) {
          const split = db().prepare('SELECT bearer_id, payer_type, payer_id FROM expense_splits WHERE id = ?').get(item.split_id) as { bearer_id: string; payer_type: string; payer_id: string | null } | undefined;
          if (!split || split.payer_type !== 'personal' || split.payer_id !== selfId) continue;
          if (split.bearer_id !== selfId) continue;
          const claimable = Math.max(0, item.amount_cents - item.self_borne_cents);
          const recovered = Math.min(claimable, recoverRemaining);
          recoverRemaining -= recovered;
          if (recovered > 0) {
            db().prepare(
              `INSERT INTO recoveries (id, target_type, target_id, amount_cents, date, source_type, source_id, split_id, project_id, note, created_at)
               VALUES (?, 'company', 'company', ?, ?, 'reimbursement', ?, ?, ?, ?, ?)`
            ).run(makeId('rec'), recovered, clearDate, params.id, item.split_id, row.project_id, body.note || (body.offsetCents > 0 ? '已报销：冲减借支' : '公司打款收回垫付'), current);
          }
        }
      }
      for (const item of items) {
        db().prepare("UPDATE expense_splits SET settlement_status = 'settled', settled_at = ? WHERE id = ?").run(current, item.split_id);
      }
      db().prepare('UPDATE reimbursements SET status = ?, cleared_at = ?, updated_at = ?, version = version + 1 WHERE id = ?')
        .run('cleared', current, current, params.id);
      addTimeline(params.id, 'cleared', `财务已清账：冲借支 ${(body.offsetCents / 100).toFixed(2)}，打款 ${(body.paymentCents / 100).toFixed(2)}，个人承担 ${(row.personal_contribution_cents / 100).toFixed(2)}`);
    });
    writeAudit(request, session.accountId, 'reimbursement.clear', 'reimbursement', params.id, { status: row.status }, { status: 'cleared', ...body });
    return ok(reply, serializeReimbursement(getReimbursement(params.id)!));
  });

  app.post('/reimbursements/:id/reverse-clear', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (row.status !== 'cleared') conflict('REIMBURSEMENT_INVALID_STATUS', '只有已清账的报销单可以反清账');
    const updated = reverseClearance(params.id, '反清账：撤销清账记录');
    writeAudit(request, session.accountId, 'reimbursement.reverse_clear', 'reimbursement', params.id, { status: row.status }, { status: updated.status });
    return ok(reply, serializeReimbursement(updated));
  });

  app.post('/reimbursements/:id/rollback', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({
      from: z.enum(['draft', 'submitted', 'approving', 'rejected', 'approved', 'paper', 'cleared']).optional()
    }).parse(request.body ?? {});
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (body.from && body.from !== row.status) conflict('REIMBURSEMENT_INVALID_STATUS', '状态已变化，请刷新后再试');
    let updated: ReimbursementRow;
    if (row.status === 'cleared') {
      updated = reverseClearance(params.id, '回退：撤销清账，回到已交纸质');
    } else {
      const step = ROLLBACK_STEPS[row.status];
      if (!step) conflict('REIMBURSEMENT_INVALID_STATUS', '当前状态没有可回退的步骤');
      const current = nowIso();
      withTransaction(() => {
        db().prepare(step.sql).run(step.next, current, params.id);
        addTimeline(params.id, step.next, step.note);
      });
      updated = getReimbursement(params.id)!;
    }
    writeAudit(request, session.accountId, 'reimbursement.rollback', 'reimbursement', params.id, { status: row.status }, { status: updated.status });
    return ok(reply, serializeReimbursement(updated));
  });

  app.delete('/reimbursements/:id', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const row = getReimbursement(params.id);
    if (!row) notFound('报销单不存在');
    if (!['draft', 'rejected'].includes(row.status)) conflict('REIMBURSEMENT_INVALID_STATUS', '只有草稿或已驳回的报销单可以删除');
    withTransaction(() => {
      const paperFiles = db().prepare('SELECT file_id FROM reimbursement_files WHERE reimbursement_id = ?').all(params.id) as Array<{ file_id: string }>;
      db().prepare('DELETE FROM reimbursement_files WHERE reimbursement_id = ?').run(params.id);
      for (const file of paperFiles) db().prepare("UPDATE files SET status = 'temporary' WHERE id = ? AND status = 'attached'").run(file.file_id);
      db().prepare('DELETE FROM clearances WHERE reimbursement_id = ?').run(params.id);
      db().prepare('DELETE FROM reimbursement_settlements WHERE reimbursement_id = ?').run(params.id);
      db().prepare('DELETE FROM reimbursement_items WHERE reimbursement_id = ?').run(params.id);
      db().prepare('DELETE FROM reimbursement_timeline WHERE reimbursement_id = ?').run(params.id);
      db().prepare('DELETE FROM reimbursements WHERE id = ?').run(params.id);
    });
    writeAudit(request, session.accountId, 'reimbursement.delete', 'reimbursement', params.id, serializeReimbursement(row), null);
    return reply.code(204).send();
  });
}
