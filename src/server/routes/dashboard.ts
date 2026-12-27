import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { requireSession } from '../auth/session.js';
import { projectSummary } from './projects.js';

const REIMBURSEMENT_LABELS: Record<string, string> = {
  draft: '草稿',
  approving: '审批中',
  approved: '已批准',
  paper: '已交纸质',
  cleared: '财务已清账',
  rejected: '已驳回'
};

export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get('/dashboard', async (request, reply) => {
    requireSession(request);
    z.object({ filter: z.string().optional() }).parse(request.query);

    const advance = db().prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM advances WHERE voided_at IS NULL').get() as { total: number };
    const cleared = db().prepare('SELECT COALESCE(SUM(offset_cents), 0) AS total FROM clearances').get() as { total: number };
    const receipts = db().prepare(
      `SELECT COALESCE(SUM(r.amount_cents), 0) AS total FROM advance_receipts r
       JOIN advances a ON a.id = r.advance_id
       WHERE r.voided_at IS NULL AND a.voided_at IS NULL`
    ).get() as { total: number };
    const custodySpent = db().prepare(
      `SELECT COALESCE(SUM(s.amount_cents), 0) AS total FROM expense_splits s
       JOIN expenses e ON e.id = s.expense_id
       WHERE s.payer_type = 'custody' AND e.voided_at IS NULL`
    ).get() as { total: number };
    const returns = db().prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM returns WHERE voided_at IS NULL').get() as { total: number };

    const missing = db().prepare(
      `SELECT COALESCE(SUM(e.total_cents), 0) AS total, COUNT(*) AS count FROM expenses e
       WHERE e.voided_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL)`
    ).get() as { total: number; count: number };
    const noInvoice = db().prepare(
      `SELECT COALESCE(SUM(e.total_cents), 0) AS total, COUNT(*) AS count FROM expenses e
       WHERE e.voided_at IS NULL
         AND EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL AND ef.attachment_kind = 'invoice')`
    ).get() as { total: number; count: number };
    const reimbursing = db().prepare(
      `SELECT COALESCE(SUM(claim_amount_cents), 0) AS total, COUNT(*) AS count FROM reimbursements
       WHERE status IN ('submitted', 'approving', 'approved', 'paper')`
    ).get() as { total: number; count: number };
    const personal = db().prepare(
      `SELECT COALESCE(SUM(s.amount_cents), 0) AS total FROM expense_splits s
       JOIN expenses e ON e.id = s.expense_id
       WHERE s.payer_type = 'personal' AND e.voided_at IS NULL
         AND s.bearer_id != (SELECT id FROM people WHERE is_self = 1 LIMIT 1)`
    ).get() as { total: number };

    const people = db().prepare(
      'SELECT id, name, is_self, note, version FROM people ORDER BY is_self DESC, created_at ASC'
    ).all() as Array<{ id: string; name: string; is_self: number; note: string | null; version: number }>;

    const projects = db().prepare(
      `SELECT p.id, p.name, p.planned_borrower_id, p.status, p.note, p.is_acceptance, p.created_at, p.updated_at, p.version,
              person.name AS planned_borrower_name
       FROM projects p JOIN people person ON person.id = p.planned_borrower_id
       WHERE p.status != '已归档'
       ORDER BY p.updated_at DESC LIMIT 6`
    ).all() as Array<{
      id: string; name: string; planned_borrower_id: string; planned_borrower_name: string;
      status: string; note: string | null; is_acceptance: number; created_at: string; updated_at: string; version: number;
    }>;

    const expenses = db().prepare(
      `SELECT e.id, e.merchant, e.total_cents, e.date, e.category, p.name AS project_name,
              CASE
                WHEN NOT EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL) THEN 'missing'
                WHEN NOT EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL AND ef.attachment_kind = 'invoice') THEN 'noInvoice'
                ELSE 'invoiced'
              END AS attachment_state
       FROM expenses e JOIN projects p ON p.id = e.project_id
       WHERE e.voided_at IS NULL
       ORDER BY e.date DESC, e.created_at DESC LIMIT 5`
    ).all() as Array<{ id: string; merchant: string; total_cents: number; date: string; category: string; project_name: string; attachment_state: string }>;

    const reimbursements = db().prepare(
      `SELECT r.id, r.number, r.claim_amount_cents, r.status, r.created_at, date(r.created_at, 'localtime') AS local_date, p.name AS project_name, person.name AS subject_name
       FROM reimbursements r
       JOIN projects p ON p.id = r.project_id
       JOIN people person ON person.id = r.subject_id
       ORDER BY r.created_at DESC LIMIT 5`
    ).all() as Array<{ id: string; number: string; claim_amount_cents: number; status: string; created_at: string; local_date: string; project_name: string; subject_name: string }>;

    const projectRows = projects.map((p) => {
      const summary = projectSummary(p.id);
      return {
        id: p.id,
        name: p.name,
        plannedBorrowerId: p.planned_borrower_id,
        plannedBorrowerName: p.planned_borrower_name,
        status: p.status,
        note: p.note,
        isAcceptance: Boolean(p.is_acceptance),
        version: p.version,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        summary
      };
    });

    const approvalCount = (db().prepare("SELECT COUNT(*) AS c FROM reimbursements WHERE status = 'submitted' OR status = 'approving'").get() as { c: number }).c;
    const paperCount = (db().prepare("SELECT COUNT(*) AS c FROM reimbursements WHERE status = 'approved'").get() as { c: number }).c;
    const clearanceCount = (db().prepare("SELECT COUNT(*) AS c FROM reimbursements WHERE status = 'paper'").get() as { c: number }).c;
    const internalCount = (db().prepare("SELECT COUNT(*) AS c FROM internal_transfers WHERE status = 'pending'").get() as { c: number }).c;
    const readyCount = (db().prepare(
      `SELECT COUNT(*) AS c FROM expenses e
       WHERE e.voided_at IS NULL
         AND EXISTS (SELECT 1 FROM expense_files ef WHERE ef.expense_id = e.id AND ef.removed_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM reimbursement_items ri JOIN reimbursements r ON r.id = ri.reimbursement_id WHERE ri.expense_id = e.id AND r.status != 'rejected')`
    ).get() as { c: number }).c;

    return ok(reply, {
      metrics: {
        outstandingCents: Math.max(0, advance.total - cleared.total),
        custodyCents: Math.max(0, receipts.total - custodySpent.total - returns.total),
        personalCents: personal.total,
        missingCents: missing.total,
        noInvoiceCents: noInvoice.total,
        reimbursingCents: reimbursing.total
      },
      people: people.map((p) => ({ id: p.id, name: p.name, isSelf: Boolean(p.is_self), note: p.note, version: p.version })),
      projects: projectRows,
      recentExpenses: expenses.map((e) => ({
        id: e.id, merchant: e.merchant, amountCents: e.total_cents, date: e.date, projectName: e.project_name, category: e.category, attachmentState: e.attachment_state
      })),
      recentReimbursements: reimbursements.map((r) => ({
        id: r.id, number: r.number, projectName: r.project_name, subjectName: r.subject_name, amountCents: r.claim_amount_cents,
        status: r.status, statusLabel: REIMBURSEMENT_LABELS[r.status] || r.status, date: r.local_date
      })),
      todos: [
        { key: 'missing', label: '缺附件', count: missing.count, tone: 'red' },
        { key: 'noinvoice', label: '无发票', count: noInvoice.count, tone: 'amber' },
        { key: 'ready', label: '可报销未提交', count: readyCount, tone: 'blue' },
        { key: 'approving', label: '审批中', count: approvalCount, tone: 'blue' },
        { key: 'paper', label: '待交纸质', count: paperCount, tone: 'amber' },
        { key: 'clearance', label: '待财务清账', count: clearanceCount, tone: 'amber' },
        { key: 'personal', label: '待收垫付', count: personal.total > 0 ? 1 : 0, tone: 'amber' },
        { key: 'internal', label: '内部待结算', count: internalCount, tone: 'gray' }
      ]
    });
  });
}
