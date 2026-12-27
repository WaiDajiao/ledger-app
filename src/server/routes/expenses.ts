import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { makeId, nowIso, todayIso } from '../lib/time.js';
import { requireSession } from '../auth/session.js';
import { withTransaction } from '../lib/transaction.js';
import { writeAudit } from '../lib/audit.js';
import { custodyBalance } from '../domain/advances.js';

const CATEGORIES = ['采购', '餐饮', '交通', '住宿', '服务', '办公', '通讯', '其他'] as const;
const FUNDING_TYPES = ['personal', 'custody', 'other'] as const;

const expenseInput = z.object({
  projectId: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  totalCents: z.number().int().positive(),
  category: z.enum(CATEGORIES),
  merchant: z.string().trim().min(1).max(120),
  note: z.string().max(500).nullable().optional(),
  funding: z.object({
    type: z.enum(FUNDING_TYPES),
    personId: z.string().nullable().optional(),
    payerName: z.string().max(60).optional()
  }),
  splits: z.array(z.object({ bearerId: z.string().min(1), amountCents: z.number().int().positive() })).min(1),
  files: z.array(z.object({ fileId: z.string().min(1), kind: z.enum(['invoice', 'voucher']) })).optional()
});

const expensePatchInput = z.object({
  projectId: z.string().min(1).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式不正确').optional(),
  totalCents: z.number().int('支出金额必须是整数').positive('支出金额必须大于 0').optional(),
  category: z.enum(CATEGORIES).optional(),
  merchant: z.string().trim().min(1, '请填写事项 / 商户').max(120, '事项 / 商户最多 120 个字').optional(),
  note: z.string().max(500, '备注最多 500 个字').nullable().optional(),
  funding: z.object({
    type: z.enum(FUNDING_TYPES),
    personId: z.string().nullable().optional(),
    payerName: z.string().max(60, '垫付方最多 60 个字').optional()
  }).optional(),
  splits: z.array(z.object({ bearerId: z.string().min(1), amountCents: z.number().int().positive() })).min(1).optional(),
  expectedVersion: z.number().int().positive().optional()
});

interface ExpenseRow {
  id: string;
  project_id: string;
  project_name?: string;
  date: string;
  total_cents: number;
  category: string;
  merchant: string;
  note: string | null;
  voided_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

function getExpense(id: string): ExpenseRow | undefined {
  return db().prepare(
    `SELECT e.*, p.name AS project_name FROM expenses e JOIN projects p ON p.id = e.project_id WHERE e.id = ?`
  ).get(id) as unknown as ExpenseRow | undefined;
}

function attachmentStats(expenseId: string) {
  const active = (db().prepare(
    "SELECT COUNT(*) AS c FROM expense_files WHERE expense_id = ? AND removed_at IS NULL"
  ).get(expenseId) as { c: number }).c;
  const invoice = (db().prepare(
    "SELECT COUNT(*) AS c FROM expense_files WHERE expense_id = ? AND removed_at IS NULL AND attachment_kind = 'invoice'"
  ).get(expenseId) as { c: number }).c;
  return { active, invoice };
}

function expenseStatus(expense: ExpenseRow): string {
  if (expense.voided_at) return 'void';
  const stats = attachmentStats(expense.id);
  if (!stats.active) return 'missing';
  const statuses = db().prepare(
    `SELECT DISTINCT r.status FROM reimbursement_items i
     JOIN reimbursements r ON r.id = i.reimbursement_id
     WHERE i.expense_id = ?`
  ).all(expense.id) as Array<{ status: string }>;
  if (statuses.some((row) => row.status === 'cleared')) return 'settled';
  if (statuses.some((row) => ['submitted', 'approving', 'approved', 'paper'].includes(row.status))) return 'reimbursing';
  return 'ready';
}

const REIMBURSEMENT_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  approving: '审批中',
  approved: '已批准',
  paper: '已交纸质',
  cleared: '财务已清账',
  rejected: '已驳回'
};

function expenseAmountLock(expenseId: string): { locked: boolean; reason: string | null } {
  const reimbursementRows = db().prepare(
    `SELECT DISTINCT r.id, r.number, r.status, r.created_at
     FROM reimbursement_items i JOIN reimbursements r ON r.id = i.reimbursement_id
     WHERE i.expense_id = ? ORDER BY r.created_at ASC`
  ).all(expenseId) as Array<{ id: string; number: string; status: string; created_at: string }>;
  const refs = db().prepare(
    `SELECT
       (SELECT COUNT(*) FROM internal_transfers it JOIN expense_splits s ON s.id = it.split_id WHERE s.expense_id = ?) AS transfers,
       (SELECT COUNT(*) FROM recoveries rc JOIN expense_splits s ON s.id = rc.split_id WHERE s.expense_id = ?) AS recoveries`
  ).get(expenseId, expenseId) as { transfers: number; recoveries: number };
  if (!reimbursementRows.length && !refs.transfers && !refs.recoveries) return { locked: false, reason: null };
  const active = reimbursementRows.filter((row) => row.status !== 'rejected');
  if (active.length) {
    const listed = active.map((row) => `${row.number}（${REIMBURSEMENT_STATUS_LABELS[row.status] || row.status}）`).join('、');
    return { locked: true, reason: `已进入报销单 ${listed}，金额、分摊、出资方式和项目不能修改；日期、类别、商户、备注仍可修改。` };
  }
  if (reimbursementRows.length) {
    const listed = reimbursementRows.map((row) => row.number).join('、');
    return { locked: true, reason: `曾被报销单 ${listed} 引用，金额、分摊、出资方式和项目不能修改；如需改金额，请先删除该报销单。` };
  }
  return { locked: true, reason: '这笔支出已关联内部往来或收回记录，金额、分摊、出资方式和项目不能修改。' };
}

export function serializeExpense(expense: ExpenseRow) {
  const stats = attachmentStats(expense.id);
  const status = expenseStatus(expense);
  return {
    id: expense.id,
    projectId: expense.project_id,
    projectName: expense.project_name,
    date: expense.date,
    totalCents: expense.total_cents,
    category: expense.category,
    merchant: expense.merchant,
    note: expense.note,
    status,
    attachmentState: !stats.active ? 'missing' : !stats.invoice ? 'noInvoice' : 'invoiced',
    attachmentCount: stats.active,
    version: expense.version,
    createdAt: expense.created_at,
    updatedAt: expense.updated_at
  };
}

function activeFileForExpense(fileId: string): { id: string; status: string } | undefined {
  return db().prepare('SELECT id, status FROM files WHERE id = ? AND status != ?').get(fileId, 'deleted') as { id: string; status: string } | undefined;
}

function attachFile(expenseId: string, fileId: string, kind: 'invoice' | 'voucher', sessionAccountId: string, request: Parameters<typeof writeAudit>[0]) {
  const file = activeFileForExpense(fileId);
  if (!file) notFound('附件文件不存在');
  if (file.status === 'attached') unprocessable('FILE_IN_USE', '这个附件已经关联了账目');
  const existing = db().prepare(
    'SELECT id FROM expense_files WHERE expense_id = ? AND file_id = ? AND removed_at IS NULL'
  ).get(expenseId, fileId);
  if (existing) unprocessable('FILE_IN_USE', '这个附件已经关联了这笔支出');
  const linkId = makeId('ef');
  const current = nowIso();
  db().prepare(
    `INSERT INTO expense_files (id, expense_id, file_id, attachment_kind, sort_order, linked_at)
     VALUES (?, ?, ?, ?, 0, ?)`
  ).run(linkId, expenseId, fileId, kind, current);
  db().prepare('UPDATE files SET status = ? WHERE id = ?').run('attached', fileId);
  db().prepare(
    `INSERT INTO attachment_logs (id, expense_id, file_id, file_name, action, kind, created_at)
     SELECT ?, ?, id, original_name, ?, ?, ? FROM files WHERE id = ?`
  ).run(makeId('alog'), expenseId, kind === 'invoice' ? 'add_invoice' : 'add_voucher', kind, current, fileId);
  writeAudit(request, sessionAccountId, 'expense.file.add', 'expense_file', linkId, null, { expenseId, fileId, kind });
  return linkId;
}

export async function expenseRoutes(app: FastifyInstance): Promise<void> {
  app.get('/expenses', async (request, reply) => {
    requireSession(request);
    const query = z.object({
      projectId: z.string().optional(),
      status: z.string().optional(),
      attachment: z.enum(['missing', 'noInvoice', 'invoiced']).optional(),
      q: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(50)
    }).parse(request.query);
    const innerWhere = ['1 = 1'];
    const innerParams: unknown[] = [];
    if (query.projectId) { innerWhere.push('e.project_id = ?'); innerParams.push(query.projectId); }
    if (query.q?.trim()) { innerWhere.push('e.merchant LIKE ?'); innerParams.push(`%${query.q.trim()}%`); }
    const baseSql = `SELECT e.*, p.name AS project_name,
        CASE
          WHEN e.voided_at IS NOT NULL THEN 'void'
          WHEN NOT EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL) THEN 'missing'
          WHEN EXISTS (SELECT 1 FROM reimbursement_items ri JOIN reimbursements r ON r.id = ri.reimbursement_id WHERE ri.expense_id = e.id AND r.status = 'cleared') THEN 'settled'
          WHEN EXISTS (SELECT 1 FROM reimbursement_items ri JOIN reimbursements r ON r.id = ri.reimbursement_id WHERE ri.expense_id = e.id AND r.status IN ('submitted', 'approving', 'approved', 'paper')) THEN 'reimbursing'
          ELSE 'ready'
        END AS calc_status,
        CASE
          WHEN NOT EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL) THEN 'missing'
          WHEN EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL AND ef.attachment_kind = 'invoice') THEN 'invoiced'
          ELSE 'noInvoice'
        END AS attachment_state
      FROM expenses e JOIN projects p ON p.id = e.project_id
      WHERE ${innerWhere.join(' AND ')}`;
    const outerWhere: string[] = [];
    const outerParams: unknown[] = [];
    if (query.status) {
      outerWhere.push('q.calc_status = ?');
      outerParams.push(query.status);
    } else {
      outerWhere.push("q.calc_status != 'void'");
    }
    if (query.attachment) { outerWhere.push('q.attachment_state = ?'); outerParams.push(query.attachment); }
    const outerSql = `WHERE ${outerWhere.join(' AND ')}`;
    const filterParams = [...innerParams, ...outerParams];
    const total = (db().prepare(`SELECT COUNT(*) AS c FROM (${baseSql}) q ${outerSql}`).get(...filterParams as never[]) as { c: number }).c;
    const rows = db().prepare(
      `SELECT q.* FROM (${baseSql}) q ${outerSql}
       ORDER BY q.date DESC, q.created_at DESC LIMIT ? OFFSET ?`
    ).all(...filterParams as never[], query.pageSize, (query.page - 1) * query.pageSize) as unknown as ExpenseRow[];
    return ok(reply, {
      items: rows.map(serializeExpense),
      page: { page: query.page, pageSize: query.pageSize, total }
    });
  });

  app.get('/expenses/eligible', async (request, reply) => {
    requireSession(request);
    const query = z.object({
      projectId: z.string().min(1),
      reimbursementId: z.string().min(1).optional()
    }).parse(request.query);
    let ownClause = '';
    const params: string[] = [query.projectId];
    if (query.reimbursementId) {
      const own = db().prepare('SELECT status FROM reimbursements WHERE id = ?').get(query.reimbursementId) as { status: string } | undefined;
      if (!own) notFound('报销单不存在');
      if (own.status !== 'draft') conflict('REIMBURSEMENT_INVALID_STATUS', '只有草稿状态的报销单可以编辑');
      ownClause = ' AND r.id != ?';
      params.push(query.reimbursementId);
    }
    const rows = db().prepare(
      `SELECT e.*, p.name AS project_name FROM expenses e JOIN projects p ON p.id = e.project_id
       WHERE e.project_id = ? AND e.voided_at IS NULL
         AND EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL)
         AND NOT EXISTS (
           SELECT 1 FROM reimbursement_items ri JOIN reimbursements r ON r.id = ri.reimbursement_id
           WHERE ri.expense_id = e.id AND r.status != 'rejected'${ownClause}
         )
       ORDER BY e.date DESC, e.created_at DESC`
    ).all(...params) as unknown as ExpenseRow[];
    return ok(reply, rows.map(serializeExpense));
  });

  app.post('/expenses', async (request, reply) => {
    const session = requireSession(request);
    const body = expenseInput.parse(request.body);
    const project = db().prepare('SELECT id, status FROM projects WHERE id = ?').get(body.projectId) as { id: string; status: string } | undefined;
    if (!project) notFound('项目不存在');
    if (project.status === '已归档') unprocessable('PROJECT_ARCHIVED', '已归档项目不能新增支出');
    const splitTotal = body.splits.reduce((sum, split) => sum + split.amountCents, 0);
    if (splitTotal !== body.totalCents) unprocessable('EXPENSE_SPLIT_MISMATCH', '分摊合计必须等于支出总额');
    const bearerIds = new Set(body.splits.map((split) => split.bearerId));
    if (bearerIds.size !== body.splits.length) unprocessable('EXPENSE_SPLIT_DUPLICATE', '同一个人不能重复分摊');
    for (const split of body.splits) {
      const person = db().prepare('SELECT id FROM people WHERE id = ?').get(split.bearerId);
      if (!person) unprocessable('PERSON_NOT_FOUND', '分摊人不存在');
    }
    const self = db().prepare('SELECT id, name FROM people WHERE is_self = 1 LIMIT 1').get() as { id: string; name: string } | undefined;
    if (!self) notFound('缺少“我”的人员记录');
    let payerId: string | null = null;
    let payerName = self.name;
    if (body.funding.type === 'personal') {
      payerId = self.id;
      payerName = self.name;
    } else if (body.funding.type === 'custody') {
      if (!body.funding.personId) unprocessable('FUNDING_PERSON_REQUIRED', '请选择使用谁的可用代管资金');
      const fundingPerson = db().prepare('SELECT id, name FROM people WHERE id = ?').get(body.funding.personId) as { id: string; name: string } | undefined;
      if (!fundingPerson) unprocessable('PERSON_NOT_FOUND', '出资人不存在');
      const balance = custodyBalance(fundingPerson.id);
      if (body.totalCents > balance) unprocessable('CUSTODY_INSUFFICIENT', `${fundingPerson.name}的可用代管资金不足，余额 ${(balance / 100).toFixed(2)} 元`);
      payerId = fundingPerson.id;
      payerName = fundingPerson.name;
    } else {
      payerId = null;
      payerName = body.funding.payerName?.trim() || '其他';
    }
    const id = makeId('ex');
    const current = nowIso();
    withTransaction(() => {
      db().prepare(
        `INSERT INTO expenses (id, project_id, date, total_cents, category, merchant, note, created_at, updated_at, version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(id, body.projectId, body.date || todayIso(), body.totalCents, body.category, body.merchant, body.note ?? null, current, current);
      for (const split of body.splits) {
        db().prepare(
          `INSERT INTO expense_splits
            (id, expense_id, bearer_id, amount_cents, payer_type, payer_id, payer_name, settlement_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
        ).run(makeId('sp'), id, split.bearerId, split.amountCents, body.funding.type, payerId, payerName, current, current);
      }
      for (const file of body.files || []) attachFile(id, file.fileId, file.kind, session.accountId, request);
    });
    const row = getExpense(id)!;
    writeAudit(request, session.accountId, 'expense.create', 'expense', id, null, serializeExpense(row));
    return ok(reply, serializeExpense(row), 201);
  });

  app.get('/expenses/:id', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const expense = getExpense(params.id);
    if (!expense) notFound('支出不存在');
    const splits = db().prepare(
      `SELECT s.id, s.bearer_id, person.name AS bearer_name, s.amount_cents, s.payer_type, s.payer_id, s.payer_name, s.settlement_status
       FROM expense_splits s JOIN people person ON person.id = s.bearer_id WHERE s.expense_id = ?`
    ).all(params.id) as Array<Record<string, unknown>>;
    const files = db().prepare(
      `SELECT ef.id AS link_id, ef.attachment_kind, f.id, f.original_name, f.mime_type, f.size_bytes, f.created_at
       FROM expense_files ef JOIN files f ON f.id = ef.file_id
       WHERE ef.expense_id = ? AND ef.removed_at IS NULL ORDER BY ef.sort_order, ef.linked_at`
    ).all(params.id) as Array<Record<string, unknown>>;
    const logs = db().prepare(
      `SELECT id, action, file_name, kind, note, created_at FROM attachment_logs WHERE expense_id = ? ORDER BY created_at DESC LIMIT 20`
    ).all(params.id) as Array<Record<string, unknown>>;
    const lock = expenseAmountLock(params.id);
    return ok(reply, {
      ...serializeExpense(expense),
      amountLocked: lock.locked,
      amountLockedReason: lock.reason,
      splits: splits.map((s) => ({
        id: s.id, bearerId: s.bearer_id, bearerName: s.bearer_name, amountCents: s.amount_cents,
        payerType: s.payer_type, payerId: s.payer_id, payerName: s.payer_name, settlementStatus: s.settlement_status
      })),
      files: files.map((f) => ({
        id: f.id, linkId: f.link_id, kind: f.attachment_kind, name: f.original_name, mime: f.mime_type,
        size: f.size_bytes, createdAt: f.created_at, url: `/api/v1/files/${f.id}/content`
      })),
      logs: logs.map((l) => ({ id: l.id, action: l.action, fileName: l.file_name, kind: l.kind, note: l.note, createdAt: l.created_at }))
    });
  });

  app.patch('/expenses/:id', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = expensePatchInput.parse(request.body ?? {});
    const before = getExpense(params.id);
    if (!before) notFound('支出不存在');
    if (before.voided_at) conflict('EXPENSE_VOIDED', '支出已经作废，不能修改');
    if (body.expectedVersion && body.expectedVersion !== before.version) conflict('VERSION_CONFLICT', '支出信息已变化，请刷新后再试');

    const existingSplits = db().prepare(
      `SELECT id, bearer_id, amount_cents, payer_type, payer_id, payer_name, settlement_status
       FROM expense_splits WHERE expense_id = ? ORDER BY created_at, id`
    ).all(params.id) as Array<{ id: string; bearer_id: string; amount_cents: number; payer_type: string; payer_id: string | null; payer_name: string; settlement_status: string }>;

    const sameSplits = (candidate: Array<{ bearerId: string; amountCents: number }>): boolean => {
      if (candidate.length !== existingSplits.length) return false;
      const amounts = new Map(existingSplits.map((split) => [split.bearer_id, split.amount_cents]));
      return candidate.every((split) => amounts.get(split.bearerId) === split.amountCents);
    };
    const sameFunding = (candidate: { type: 'personal' | 'custody' | 'other'; personId?: string | null; payerName?: string }): boolean => {
      const first = existingSplits[0];
      if (!first) return false;
      const uniform = existingSplits.every((split) => split.payer_type === first.payer_type && split.payer_id === first.payer_id && split.payer_name === first.payer_name);
      if (!uniform || candidate.type !== first.payer_type) return false;
      if (candidate.type === 'personal') return true;
      if (candidate.type === 'custody') return (candidate.personId ?? null) === first.payer_id;
      return (candidate.payerName?.trim() || '其他') === first.payer_name;
    };

    const projectChanged = body.projectId !== undefined && body.projectId !== before.project_id;
    const totalChanged = body.totalCents !== undefined && body.totalCents !== before.total_cents;
    const fundingChanged = body.funding !== undefined && !sameFunding(body.funding);
    const splitsChanged = body.splits !== undefined && !sameSplits(body.splits);
    const amountChanged = totalChanged || fundingChanged || splitsChanged;
    const lock = expenseAmountLock(params.id);
    if (lock.locked && (projectChanged || amountChanged)) {
      conflict('EXPENSE_AMOUNT_LOCKED', lock.reason || '这笔支出的金额、分摊、出资方式和项目不能修改');
    }

    const current = nowIso();
    let nextProjectId = before.project_id;
    if (projectChanged) {
      const project = db().prepare('SELECT id, status FROM projects WHERE id = ?').get(body.projectId!) as { id: string; status: string } | undefined;
      if (!project) notFound('项目不存在');
      if (project.status === '已归档') unprocessable('PROJECT_ARCHIVED', '已归档项目不能接收支出');
      nextProjectId = body.projectId!;
    }
    const nextTotal = totalChanged ? body.totalCents! : before.total_cents;
    const nextNote = body.note !== undefined ? (body.note?.trim() || null) : before.note;

    let nextSplits: Array<{ bearerId: string; amountCents: number }> = existingSplits.map((split) => ({ bearerId: split.bearer_id, amountCents: split.amount_cents }));
    let funding: { type: 'personal' | 'custody' | 'other'; payerId: string | null; payerName: string } | null = null;

    if (amountChanged) {
      if (body.splits) {
        const bearerIds = new Set(body.splits.map((split) => split.bearerId));
        if (bearerIds.size !== body.splits.length) unprocessable('EXPENSE_SPLIT_DUPLICATE', '同一个人不能重复分摊');
        for (const split of body.splits) {
          const person = db().prepare('SELECT id FROM people WHERE id = ?').get(split.bearerId);
          if (!person) unprocessable('PERSON_NOT_FOUND', '分摊人不存在');
        }
        nextSplits = body.splits;
      }
      if (!nextSplits.length) unprocessable('EXPENSE_SPLIT_MISMATCH', '至少需要 1 条分摊');
      const splitTotal = nextSplits.reduce((sum, split) => sum + split.amountCents, 0);
      if (splitTotal !== nextTotal) unprocessable('EXPENSE_SPLIT_MISMATCH', '分摊合计必须等于支出总额');

      const self = db().prepare('SELECT id, name FROM people WHERE is_self = 1 LIMIT 1').get() as { id: string; name: string } | undefined;
      if (!self) notFound('缺少“我”的人员记录');
      if (body.funding) {
        if (body.funding.type === 'personal') {
          funding = { type: 'personal', payerId: self.id, payerName: self.name };
        } else if (body.funding.type === 'custody') {
          if (!body.funding.personId) unprocessable('FUNDING_PERSON_REQUIRED', '请选择使用谁的可用代管资金');
          const fundingPerson = db().prepare('SELECT id, name FROM people WHERE id = ?').get(body.funding.personId) as { id: string; name: string } | undefined;
          if (!fundingPerson) unprocessable('PERSON_NOT_FOUND', '出资人不存在');
          const oldSpend = existingSplits
            .filter((split) => split.payer_type === 'custody' && split.payer_id === fundingPerson.id)
            .reduce((sum, split) => sum + split.amount_cents, 0);
          const available = custodyBalance(fundingPerson.id) + oldSpend;
          if (nextTotal > available) {
            unprocessable('CUSTODY_INSUFFICIENT', `${fundingPerson.name}的可用代管资金不足，当前可用 ${(available / 100).toFixed(2)} 元`);
          }
          funding = { type: 'custody', payerId: fundingPerson.id, payerName: fundingPerson.name };
        } else {
          funding = { type: 'other', payerId: null, payerName: body.funding.payerName?.trim() || '其他' };
        }
      } else {
        const first = existingSplits[0];
        if (!first) unprocessable('EXPENSE_SPLIT_MISMATCH', '至少需要 1 条分摊');
        if (!['personal', 'custody', 'other'].includes(first.payer_type)) unprocessable('EXPENSE_SPLIT_MISMATCH', '原分摊的出资方式无效，请重新选择出资方式');
        if (first.payer_type === 'custody') {
          const oldSpend = existingSplits.filter((split) => split.payer_type === 'custody' && split.payer_id === first.payer_id).reduce((sum, split) => sum + split.amount_cents, 0);
          const available = (first.payer_id ? custodyBalance(first.payer_id) : 0) + oldSpend;
          if (nextTotal > available) {
            unprocessable('CUSTODY_INSUFFICIENT', `${first.payer_name}的可用代管资金不足，当前可用 ${(available / 100).toFixed(2)} 元`);
          }
        }
        funding = { type: first.payer_type as 'personal' | 'custody' | 'other', payerId: first.payer_id, payerName: first.payer_name };
      }
    }

    withTransaction(() => {
      db().prepare(
        `UPDATE expenses SET project_id = ?, date = ?, total_cents = ?, category = ?, merchant = ?, note = ?, updated_at = ?, version = version + 1 WHERE id = ?`
      ).run(
        nextProjectId,
        body.date ?? before.date,
        nextTotal,
        body.category ?? before.category,
        body.merchant ?? before.merchant,
        nextNote,
        current,
        params.id
      );
      if (amountChanged && funding) {
        db().prepare('DELETE FROM expense_splits WHERE expense_id = ?').run(params.id);
        for (const split of nextSplits) {
          db().prepare(
            `INSERT INTO expense_splits
              (id, expense_id, bearer_id, amount_cents, payer_type, payer_id, payer_name, settlement_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
          ).run(makeId('sp'), params.id, split.bearerId, split.amountCents, funding.type, funding.payerId, funding.payerName, current, current);
        }
      }
    });
    const row = getExpense(params.id)!;
    writeAudit(request, session.accountId, 'expense.update', 'expense', params.id, serializeExpense(before), serializeExpense(row));
    return ok(reply, serializeExpense(row));
  });

  app.post('/expenses/:id/void', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ reason: z.string().max(300).optional() }).parse(request.body ?? {});
    const expense = getExpense(params.id);
    if (!expense) notFound('支出不存在');
    if (expense.voided_at) conflict('EXPENSE_VOIDED', '支出已经作废');
    const activeReimbursement = db().prepare(
      `SELECT COUNT(*) AS c FROM reimbursement_items i JOIN reimbursements r ON r.id = i.reimbursement_id
       WHERE i.expense_id = ? AND r.status NOT IN ('rejected', 'draft')`
    ).get(params.id) as { c: number };
    if (activeReimbursement.c > 0) conflict('EXPENSE_IN_REIMBURSEMENT', '支出已进入报销流程，不能直接作废');
    db().prepare('UPDATE expenses SET voided_at = ?, void_reason = ?, updated_at = ?, version = version + 1 WHERE id = ?')
      .run(nowIso(), body.reason || null, nowIso(), params.id);
    const row = getExpense(params.id)!;
    writeAudit(request, session.accountId, 'expense.void', 'expense', params.id, serializeExpense(expense), serializeExpense(row));
    return ok(reply, serializeExpense(row));
  });

  app.post('/expenses/:id/files', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ fileId: z.string().min(1), kind: z.enum(['invoice', 'voucher']) }).parse(request.body);
    const expense = getExpense(params.id);
    if (!expense) notFound('支出不存在');
    if (expense.voided_at) conflict('EXPENSE_VOIDED', '支出已作废，不能再修改附件');
    const linkId = attachFile(params.id, body.fileId, body.kind, session.accountId, request);
    return ok(reply, { id: linkId, fileId: body.fileId, kind: body.kind }, 201);
  });

  app.patch('/expenses/:id/files/:linkId', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1), linkId: z.string().min(1) }).parse(request.params);
    const body = z.object({ kind: z.enum(['invoice', 'voucher']) }).parse(request.body);
    const expense = getExpense(params.id);
    if (!expense) notFound('支出不存在');
    if (expense.voided_at) conflict('EXPENSE_VOIDED', '支出已作废，不能再修改附件');
    const link = db().prepare(
      'SELECT id, file_id, attachment_kind FROM expense_files WHERE id = ? AND expense_id = ? AND removed_at IS NULL'
    ).get(params.linkId, params.id) as { id: string; file_id: string; attachment_kind: string } | undefined;
    if (!link) notFound('附件关联不存在');
    if (link.attachment_kind === body.kind) return ok(reply, { id: link.id, kind: body.kind });
    db().prepare('UPDATE expense_files SET attachment_kind = ? WHERE id = ?').run(body.kind, params.linkId);
    db().prepare(
      `INSERT INTO attachment_logs (id, expense_id, file_id, action, kind, note, created_at)
       SELECT ?, ?, ?, 'change_kind', ?, ?, ? FROM files WHERE id = ?`
    ).run(makeId('alog'), params.id, link.file_id, body.kind, `${link.attachment_kind} → ${body.kind}`, nowIso(), link.file_id);
    writeAudit(request, session.accountId, 'expense.file.change_kind', 'expense_file', params.linkId, { kind: link.attachment_kind }, { kind: body.kind });
    return ok(reply, { id: link.id, kind: body.kind });
  });

  app.delete('/expenses/:id/files/:linkId', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1), linkId: z.string().min(1) }).parse(request.params);
    const expense = getExpense(params.id);
    if (!expense) notFound('支出不存在');
    if (expense.voided_at) conflict('EXPENSE_VOIDED', '支出已作废，不能再修改附件');
    const link = db().prepare(
      'SELECT id, file_id, attachment_kind FROM expense_files WHERE id = ? AND expense_id = ? AND removed_at IS NULL'
    ).get(params.linkId, params.id) as { id: string; file_id: string; attachment_kind: string } | undefined;
    if (!link) notFound('附件关联不存在');
    const current = nowIso();
    db().prepare('UPDATE expense_files SET removed_at = ? WHERE id = ?').run(current, params.linkId);
    db().prepare('UPDATE files SET status = ? WHERE id = ?').run('temporary', link.file_id);
    db().prepare(
      `INSERT INTO attachment_logs (id, expense_id, file_id, action, kind, created_at)
       SELECT ?, ?, ?, 'remove', ?, ? FROM files WHERE id = ?`
    ).run(makeId('alog'), params.id, link.file_id, link.attachment_kind, current, link.file_id);
    writeAudit(request, session.accountId, 'expense.file.remove', 'expense_file', params.linkId, { kind: link.attachment_kind }, null);
    return reply.code(204).send();
  });

  app.get('/expenses/:id/attachment-logs', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    if (!getExpense(params.id)) notFound('支出不存在');
    const rows = db().prepare(
      'SELECT id, action, file_name, kind, note, created_at FROM attachment_logs WHERE expense_id = ? ORDER BY created_at DESC'
    ).all(params.id) as Array<Record<string, unknown>>;
    return ok(reply, rows.map((row) => ({
      id: row.id, action: row.action, fileName: row.file_name, kind: row.kind, note: row.note, createdAt: row.created_at
    })));
  });
}
