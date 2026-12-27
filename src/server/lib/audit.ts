import type { FastifyRequest } from 'fastify';
import { db } from '../db/index.js';
import { makeId, nowIso } from './time.js';

export function writeAudit(
  request: FastifyRequest,
  accountId: string | null,
  action: string,
  entityType: string,
  entityId: string | null,
  before: unknown,
  after: unknown
): void {
  db().prepare(
    `INSERT INTO audit_logs
      (id, account_id, action, entity_type, entity_id, before_json, after_json, ip_address, request_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    makeId('aud'),
    accountId,
    action,
    entityType,
    entityId,
    before == null ? null : JSON.stringify(before),
    after == null ? null : JSON.stringify(after),
    request.ip || null,
    request.id,
    nowIso()
  );
}
