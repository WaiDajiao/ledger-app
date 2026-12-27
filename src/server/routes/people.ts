import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { conflict, notFound } from '../lib/errors.js';
import { ok } from '../lib/respond.js';
import { makeId, nowIso } from '../lib/time.js';
import { writeAudit } from '../lib/audit.js';
import { requireSession } from '../auth/session.js';
import { withTransaction } from '../lib/transaction.js';

interface PersonRow {
  id: string;
  name: string;
  is_self: number;
  note: string | null;
  version: number;
}

const TABLE_LABELS: Record<string, string> = {
  projects: '项目',
  advances: '借支',
  returns: '退还/转出',
  expense_splits: '支出分摊',
  reimbursements: '报销单',
  reimbursement_items: '报销明细',
  reimbursement_settlements: '报销结算',
  clearances: '清账记录',
  internal_transfers: '内部往来'
};

function mapPerson(row: PersonRow) {
  return {
    id: row.id,
    name: row.name,
    isSelf: Boolean(row.is_self),
    note: row.note,
    version: row.version
  };
}

/**
 * 统计所有账目表对该人员的引用（按 SQLite 外键元数据枚举）。
 * account_preferences 只存“上次选择”的偏好，不构成账目记录，删除前清空即可。
 */
function personReferences(personId: string): Array<{ table: string; label: string; count: number }> {
  const tables = db().prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('people', 'account_preferences')"
  ).all() as Array<{ name: string }>;
  const result: Array<{ table: string; label: string; count: number }> = [];
  for (const { name: table } of tables) {
    const fks = db().prepare(`PRAGMA foreign_key_list("${table.replace(/"/g, '""')}")`).all() as Array<{ table: string; from: string }>;
    const columns = [...new Set(fks.filter((fk) => fk.table === 'people').map((fk) => fk.from))];
    if (!columns.length) continue;
    const where = columns.map((column) => `"${column.replace(/"/g, '""')}" = ?`).join(' OR ');
    const row = db().prepare(`SELECT COUNT(*) AS c FROM "${table.replace(/"/g, '""')}" WHERE ${where}`).get(...columns.map(() => personId)) as { c: number };
    if (row.c > 0) result.push({ table, label: TABLE_LABELS[table] ?? table, count: row.c });
  }
  // 个人垫付收回用 target_type='person' + target_id 软引用人员，没有外键。
  const recoveries = db().prepare(
    "SELECT COUNT(*) AS c FROM recoveries WHERE target_type = 'person' AND target_id = ?"
  ).get(personId) as { c: number };
  if (recoveries.c > 0) result.push({ table: 'recoveries', label: '个人收回', count: recoveries.c });
  return result;
}

const personInput = z.object({
  name: z.string().trim().min(1, '请填写姓名').max(40, '姓名最多 40 个字'),
  isSelf: z.boolean().optional(),
  note: z.string().max(300).nullable().optional()
});

export async function peopleRoutes(app: FastifyInstance): Promise<void> {
  app.get('/people', async (request, reply) => {
    requireSession(request);
    const rows = db().prepare(
      'SELECT id, name, is_self, note, version FROM people ORDER BY is_self DESC, created_at ASC'
    ).all() as unknown as PersonRow[];
    return ok(reply, rows.map(mapPerson));
  });

  app.post('/people', async (request, reply) => {
    const session = requireSession(request);
    const body = personInput.parse(request.body);
    const current = nowIso();
    const id = makeId('p');
    const isSelf = Boolean(body.isSelf);
    if (isSelf) {
      const existing = db().prepare('SELECT id FROM people WHERE is_self = 1').get();
      if (existing) conflict('PERSON_SELF_EXISTS', '已经有一个“我”，不能重复设置');
    }
    db().prepare(
      `INSERT INTO people (id, name, is_self, note, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    ).run(id, body.name, isSelf ? 1 : 0, body.note ?? null, current, current);
    const row = db().prepare('SELECT id, name, is_self, note, version FROM people WHERE id = ?').get(id) as unknown as PersonRow;
    writeAudit(request, session.accountId, 'person.create', 'person', id, null, mapPerson(row));
    return ok(reply, mapPerson(row), 201);
  });

  app.patch('/people/:id', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = personInput.partial().extend({ expectedVersion: z.number().int().positive().optional() }).parse(request.body);
    const before = db().prepare('SELECT id, name, is_self, note, version FROM people WHERE id = ?').get(params.id) as PersonRow | undefined;
    if (!before) notFound('人员不存在');
    if (body.expectedVersion && body.expectedVersion !== before.version) conflict('VERSION_CONFLICT', '人员信息已变化，请刷新后再试');
    if (body.isSelf === true && !before.is_self) {
      const self = db().prepare('SELECT id FROM people WHERE is_self = 1 AND id != ?').get(params.id);
      if (self) conflict('PERSON_SELF_EXISTS', '已经有一个“我”，不能重复设置');
    }
    if (before.is_self && body.isSelf === false) conflict('PERSON_SELF_REQUIRED', '“我”必须保留');
    const next = {
      name: body.name !== undefined ? body.name : before.name,
      isSelf: body.isSelf !== undefined ? body.isSelf : Boolean(before.is_self),
      note: body.note !== undefined ? body.note : before.note
    };
    db().prepare(
      'UPDATE people SET name = ?, is_self = ?, note = ?, updated_at = ?, version = version + 1 WHERE id = ?'
    ).run(next.name, next.isSelf ? 1 : 0, next.note, nowIso(), params.id);
    const row = db().prepare('SELECT id, name, is_self, note, version FROM people WHERE id = ?').get(params.id) as unknown as PersonRow;
    writeAudit(request, session.accountId, 'person.update', 'person', params.id, mapPerson(before), mapPerson(row));
    return ok(reply, mapPerson(row));
  });

  app.get('/people/:id/usage', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const exists = db().prepare('SELECT id FROM people WHERE id = ?').get(params.id);
    if (!exists) notFound('人员不存在');
    const references = personReferences(params.id);
    return ok(reply, {
      references,
      total: references.reduce((sum, item) => sum + item.count, 0)
    });
  });

  app.delete('/people/:id', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const before = db().prepare('SELECT id, name, is_self, note, version FROM people WHERE id = ?').get(params.id) as PersonRow | undefined;
    if (!before) notFound('人员不存在');
    if (before.is_self) conflict('PERSON_SELF_REQUIRED', '“我”不能删除');
    const references = personReferences(params.id);
    if (references.length) {
      const detail = references.map((item) => `${item.label} ${item.count} 条`).join('、');
      conflict('PERSON_IN_USE', `该人员已有账目记录（${detail}），不能删除`, {
        usage: JSON.stringify(references)
      });
    }
    withTransaction(() => {
      db().prepare('UPDATE account_preferences SET last_funding_person_id = NULL WHERE last_funding_person_id = ?').run(params.id);
      db().prepare('DELETE FROM people WHERE id = ?').run(params.id);
    });
    writeAudit(request, session.accountId, 'person.delete', 'person', params.id, mapPerson(before), null);
    return reply.code(204).send();
  });
}
