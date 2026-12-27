import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { requireSession } from '../auth/session.js';

interface VoucherRow {
  file_id: string;
  name: string;
  mime: string;
  size: number;
  created_at: string;
  source_id: string;
  project_id: string;
  project_name: string;
  title: string;
  date: string;
  attachment_kind: string;
}

export async function voucherRoutes(app: FastifyInstance): Promise<void> {
  app.get('/vouchers', async (request, reply) => {
    requireSession(request);
    const query = z.object({
      kind: z.enum(['invoice', 'voucher']).optional(),
      projectId: z.string().optional(),
      attachment: z.enum(['noInvoice', 'invoiced']).optional(),
      q: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(60)
    }).parse(request.query);
    const where = ['ef.removed_at IS NULL', "f.status != 'deleted'", 'e.voided_at IS NULL'];
    const params: unknown[] = [];
    if (query.kind) { where.push('ef.attachment_kind = ?'); params.push(query.kind); }
    if (query.projectId) { where.push('e.project_id = ?'); params.push(query.projectId); }
    if (query.q?.trim()) { where.push('f.original_name LIKE ?'); params.push(`%${query.q.trim()}%`); }
    if (query.attachment === 'invoiced') where.push("EXISTS (SELECT 1 FROM expense_files ef2 WHERE ef2.expense_id = e.id AND ef2.removed_at IS NULL AND ef2.attachment_kind = 'invoice')");
    if (query.attachment === 'noInvoice') where.push("NOT EXISTS (SELECT 1 FROM expense_files ef2 WHERE ef2.expense_id = e.id AND ef2.removed_at IS NULL AND ef2.attachment_kind = 'invoice')");
    const clause = `FROM expense_files ef JOIN files f ON f.id = ef.file_id
       JOIN expenses e ON e.id = ef.expense_id JOIN projects p ON p.id = e.project_id
       WHERE ${where.join(' AND ')}`;
    const total = (db().prepare(`SELECT COUNT(*) AS c ${clause}`).get(...(params as never[])) as { c: number }).c;
    const rows = db().prepare(
      `SELECT f.id AS file_id, f.original_name AS name, f.mime_type AS mime, f.size_bytes AS size, f.created_at,
              e.id AS source_id, e.project_id, p.name AS project_name,
              e.merchant AS title, e.date, ef.attachment_kind
       ${clause}
       ORDER BY f.created_at DESC, ef.id DESC
       LIMIT ? OFFSET ?`
    ).all(...(params as never[]), query.pageSize, (query.page - 1) * query.pageSize) as unknown as VoucherRow[];
    const items = rows.map((row) => ({
      fileId: row.file_id,
      name: row.name,
      mime: row.mime,
      size: row.size,
      createdAt: row.created_at,
      sourceType: 'expense',
      sourceId: row.source_id,
      projectId: row.project_id,
      projectName: row.project_name,
      title: row.title,
      date: String(row.date).slice(0, 10),
      attachmentKind: row.attachment_kind,
      url: `/api/v1/files/${row.file_id}/content`,
      downloadUrl: `/api/v1/files/${row.file_id}/content?disposition=attachment`
    }));
    return ok(reply, { items, page: { page: query.page, pageSize: query.pageSize, total } });
  });
}
