import { db } from '../db/index.js';

export interface AdvanceRow {
  id: string;
  project_id: string;
  project_name?: string;
  debtor_id: string;
  debtor_name?: string;
  handler_id: string;
  handler_name?: string;
  amount_cents: number;
  date: string;
  purpose: string;
  note: string | null;
  voided_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

export function getAdvance(id: string): AdvanceRow | undefined {
  return db().prepare(
    `SELECT a.*, p.name AS project_name, debtor.name AS debtor_name, handler.name AS handler_name
     FROM advances a
     JOIN projects p ON p.id = a.project_id
     JOIN people debtor ON debtor.id = a.debtor_id
     JOIN people handler ON handler.id = a.handler_id
     WHERE a.id = ?`
  ).get(id) as unknown as AdvanceRow | undefined;
}

export function advanceReceived(advanceId: string): number {
  return (db().prepare(
    'SELECT COALESCE(SUM(amount_cents), 0) AS total FROM advance_receipts WHERE advance_id = ? AND voided_at IS NULL'
  ).get(advanceId) as { total: number }).total;
}

export function advanceCleared(advanceId: string): number {
  return (db().prepare(
    'SELECT COALESCE(SUM(offset_cents), 0) AS total FROM clearances WHERE advance_id = ?'
  ).get(advanceId) as { total: number }).total;
}

export function advanceOutstanding(advance: AdvanceRow): number {
  if (advance.voided_at) return 0;
  return Math.max(0, advance.amount_cents - advanceCleared(advance.id));
}

export function custodyBalance(personId: string): number {
  const received = (db().prepare(
    `SELECT COALESCE(SUM(r.amount_cents), 0) AS total
     FROM advance_receipts r JOIN advances a ON a.id = r.advance_id
     WHERE a.debtor_id = ? AND a.voided_at IS NULL AND r.voided_at IS NULL`
  ).get(personId) as { total: number }).total;
  const spent = (db().prepare(
    `SELECT COALESCE(SUM(s.amount_cents), 0) AS total
     FROM expense_splits s JOIN expenses e ON e.id = s.expense_id
     WHERE s.payer_type = 'custody' AND s.payer_id = ? AND e.voided_at IS NULL`
  ).get(personId) as { total: number }).total;
  const returned = (db().prepare(
    'SELECT COALESCE(SUM(amount_cents), 0) AS total FROM returns WHERE person_id = ? AND voided_at IS NULL'
  ).get(personId) as { total: number }).total;
  return received - spent - returned;
}

export function advanceStatus(advance: AdvanceRow): string {
  if (advance.voided_at) return 'void';
  const outstanding = advanceOutstanding(advance);
  if (outstanding <= 0) return custodyBalance(advance.debtor_id) > 0 ? 'refund' : 'cleared';
  const received = advanceReceived(advance.id);
  if (received <= 0) return 'waiting';
  if (received < advance.amount_cents) return 'partial';
  return 'using';
}

export function serializeAdvance(advance: AdvanceRow) {
  return {
    id: advance.id,
    projectId: advance.project_id,
    projectName: advance.project_name,
    debtorId: advance.debtor_id,
    debtorName: advance.debtor_name,
    handlerId: advance.handler_id,
    handlerName: advance.handler_name,
    amountCents: advance.amount_cents,
    date: advance.date,
    purpose: advance.purpose,
    note: advance.note,
    receivedCents: advanceReceived(advance.id),
    clearedCents: advanceCleared(advance.id),
    outstandingCents: advanceOutstanding(advance),
    status: advanceStatus(advance),
    custodyBalanceCents: custodyBalance(advance.debtor_id),
    version: advance.version,
    createdAt: advance.created_at,
    updatedAt: advance.updated_at
  };
}
