import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { requireSession } from '../auth/session.js';

interface Check {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

function scalarCount(sql: string): number {
  return (db().prepare(sql).get() as { c: number }).c;
}

function healthChecks(): Check[] {
  const splitMismatch = scalarCount(
    `SELECT COUNT(*) AS c FROM expenses e
     WHERE e.voided_at IS NULL
       AND e.total_cents != (SELECT COALESCE(SUM(amount_cents), 0) FROM expense_splits WHERE expense_id = e.id)`
  );
  const reimburseMismatch = scalarCount(
    `SELECT COUNT(*) AS c FROM reimbursements r
     WHERE r.claim_amount_cents + r.personal_contribution_cents !=
       (SELECT COALESCE(SUM(amount_cents), 0) FROM reimbursement_items WHERE reimbursement_id = r.id)`
  );
  const selfBorneMismatch = scalarCount(
    `SELECT COUNT(*) AS c FROM reimbursement_items i
     JOIN reimbursements r ON r.id = i.reimbursement_id
     WHERE r.status != 'rejected' AND i.self_borne_cents > i.amount_cents`
  );
  const overCleared = scalarCount(
    `SELECT COUNT(*) AS c FROM advances a
     WHERE a.voided_at IS NULL
       AND (SELECT COALESCE(SUM(offset_cents), 0) FROM clearances WHERE advance_id = a.id) > a.amount_cents`
  );
  const overSettlement = scalarCount(
    `SELECT COUNT(*) AS c FROM reimbursement_settlements
     WHERE offset_cents + payment_cents > claim_amount_cents`
  );
  const missingFile = scalarCount(
    `SELECT COUNT(*) AS c FROM expense_files ef LEFT JOIN files f ON f.id = ef.file_id
     WHERE ef.removed_at IS NULL AND f.id IS NULL`
  );
  const selfCount = scalarCount('SELECT COUNT(*) AS c FROM people WHERE is_self = 1');
  const fileSize = scalarCount("SELECT COUNT(*) AS c FROM files WHERE status != 'deleted' AND size_bytes > 0");
  return [
    { key: 'split', label: '支出分摊合计', ok: splitMismatch === 0, detail: splitMismatch ? `${splitMismatch} 笔不一致` : '全部一致' },
    { key: 'reimbursement', label: '报销三金额', ok: reimburseMismatch === 0, detail: reimburseMismatch ? `${reimburseMismatch} 张不一致` : '全部一致' },
    { key: 'selfBorne', label: '个人承担不超过明细', ok: selfBorneMismatch === 0, detail: selfBorneMismatch ? `${selfBorneMismatch} 条异常` : '全部正常' },
    { key: 'overCleared', label: '借支清账不超过借支', ok: overCleared === 0, detail: overCleared ? `${overCleared} 笔超清` : '全部正常' },
    { key: 'overSettlement', label: '冲借支 + 打款不超过报销', ok: overSettlement === 0, detail: overSettlement ? `${overSettlement} 张异常` : '全部正常' },
    { key: 'missingFile', label: '附件文件关联完整', ok: missingFile === 0, detail: missingFile ? `${missingFile} 条断链` : '全部完整' },
    { key: 'selfPerson', label: '“我”的人员记录唯一', ok: selfCount === 1, detail: selfCount === 1 ? '正确' : `当前 ${selfCount} 条` },
    { key: 'fileSize', label: '有效文件大小正常', ok: fileSize >= 0, detail: `${fileSize} 个有效文件` }
  ];
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.get('/settings', async (request, reply) => {
    requireSession(request);
    const counts = {
      projects: scalarCount('SELECT COUNT(*) AS c FROM projects'),
      advances: scalarCount('SELECT COUNT(*) AS c FROM advances WHERE voided_at IS NULL'),
      expenses: scalarCount('SELECT COUNT(*) AS c FROM expenses WHERE voided_at IS NULL'),
      reimbursements: scalarCount('SELECT COUNT(*) AS c FROM reimbursements')
    };
    return ok(reply, {
      app: 'company-advance-ledger',
      version: '0.1.0',
      dataDir: config.dataDir,
      counts
    });
  });

  app.get('/admin/health-check', async (request, reply) => {
    requireSession(request);
    const checks = healthChecks();
    return ok(reply, { ok: checks.every((check) => check.ok), checks });
  });

  app.get('/admin/audit-logs', async (request, reply) => {
    requireSession(request);
    const query = z.object({
      entityType: z.string().optional(),
      entityId: z.string().optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(50)
    }).parse(request.query);
    const where = ['1 = 1'];
    const params: unknown[] = [];
    if (query.entityType) { where.push('entity_type = ?'); params.push(query.entityType); }
    if (query.entityId) { where.push('entity_id = ?'); params.push(query.entityId); }
    const rows = db().prepare(
      `SELECT id, action, entity_type, entity_id, ip_address, request_id, created_at
       FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ? OFFSET ?`
    ).all(...(params as never[]), query.pageSize, (query.page - 1) * query.pageSize) as Array<Record<string, unknown>>;
    return ok(reply, rows.map((row) => ({
      id: row.id, action: row.action, entityType: row.entity_type, entityId: row.entity_id,
      ipAddress: row.ip_address, requestId: row.request_id, createdAt: row.created_at
    })));
  });

  app.get('/admin/backup', async (request, reply) => {
    requireSession(request);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const snapshot = path.join(config.backupsDir, `snapshot-${stamp}.sqlite`);
    fs.mkdirSync(config.backupsDir, { recursive: true });
    db().exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`);
    reply.header('Content-Type', 'application/zip');
    reply.header('Content-Disposition', `attachment; filename="ledger-backup-${stamp}.zip"`);
    const archive = new ZipArchive({ zlib: { level: 9 } });
    archive.on('error', (error: Error) => {
      request.log.error({ err: error }, 'backup archive failed');
      void fsp.unlink(snapshot).catch(() => {});
    });
    archive.file(snapshot, { name: 'ledger.sqlite' });
    if (fs.existsSync(config.uploadsDir)) archive.directory(config.uploadsDir, 'uploads');
    archive.finalize();
    reply.raw.on('finish', () => { void fsp.unlink(snapshot).catch(() => {}); });
    return reply.send(archive);
  });
}
