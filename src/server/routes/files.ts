import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { ok } from '../lib/respond.js';
import { notFound, unprocessable } from '../lib/errors.js';
import { makeId, nowIso } from '../lib/time.js';
import { requireSession } from '../auth/session.js';
import { writeAudit } from '../lib/audit.js';

const ALLOWED = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['application/pdf', '.pdf']
]);

function sniffMime(buffer: Buffer): string | null {
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  return null;
}

export async function fileRoutes(app: FastifyInstance): Promise<void> {
  app.post('/files', async (request, reply) => {
    const session = requireSession(request);
    const part = await request.file({ limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
    if (!part) unprocessable('FILE_REQUIRED', '请选择要上传的文件');
    let buffer: Buffer;
    try {
      buffer = await part.toBuffer();
    } catch {
      unprocessable('FILE_TOO_LARGE', '文件超过 10MB');
    }
    if (!buffer || buffer.length === 0) unprocessable('FILE_EMPTY', '文件为空');
    const mime = sniffMime(buffer);
    if (!mime || !ALLOWED.has(mime)) {
      unprocessable('FILE_TYPE_UNSUPPORTED', '只支持 JPG / PNG / PDF');
    }
    const now = new Date();
    const year = String(now.getFullYear());
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const id = makeId('file');
    const ext = ALLOWED.get(mime)!;
    const relative = path.join(year, month, `${id}${ext}`);
    const target = path.join(config.uploadsDir, relative);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, buffer);
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    db().prepare(
      `INSERT INTO files
        (id, original_name, mime_type, size_bytes, sha256, storage_path, preview_path, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'temporary', ?)`
    ).run(id, part.filename || `file${ext}`, mime, buffer.length, sha256, relative, mime.startsWith('image/') ? relative : null, nowIso());
    writeAudit(request, session.accountId, 'file.upload', 'file', id, null, { name: part.filename, mime, size: buffer.length });
    return ok(reply, { id, name: part.filename, mime, size: buffer.length, sha256, previewPath: null }, 201);
  });

  app.get('/files/:id', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const file = db().prepare(
      'SELECT id, original_name, mime_type, size_bytes, sha256, created_at, status FROM files WHERE id = ? AND status != ?'
    ).get(params.id, 'deleted') as Record<string, unknown> | undefined;
    if (!file) notFound('文件不存在');
    return ok(reply, {
      id: file.id, name: file.original_name, mime: file.mime_type, size: file.size_bytes,
      sha256: file.sha256, createdAt: file.created_at, status: file.status
    });
  });

  app.get('/files/:id/content', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const file = db().prepare(
      'SELECT original_name, mime_type, storage_path FROM files WHERE id = ? AND status != ?'
    ).get(params.id, 'deleted') as { original_name: string; mime_type: string; storage_path: string } | undefined;
    if (!file) notFound('文件不存在');
    const diskPath = path.join(config.uploadsDir, file.storage_path);
    if (!fs.existsSync(diskPath)) notFound('文件已丢失');
    const disposition = request.query && (request.query as { disposition?: string }).disposition === 'attachment' ? 'attachment' : 'inline';
    const safeName = encodeURIComponent(file.original_name);
    reply.header('Content-Disposition', `${disposition}; filename*=UTF-8''${safeName}`);
    reply.type(file.mime_type);
    return reply.send(fs.createReadStream(diskPath));
  });

  app.get('/files/:id/thumbnail', async (request, reply) => {
    requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const file = db().prepare(
      'SELECT mime_type, preview_path AS preview, storage_path FROM files WHERE id = ? AND status != ?'
    ).get(params.id, 'deleted') as { mime_type: string; preview: string | null; storage_path: string } | undefined;
    if (!file || !file.mime_type.startsWith('image/')) notFound('没有图片预览');
    const diskPath = path.join(config.uploadsDir, file.preview || file.storage_path);
    if (!fs.existsSync(diskPath)) notFound('预览文件不存在');
    reply.type('image/jpeg');
    return reply.send(fs.createReadStream(diskPath));
  });

  app.delete('/files/:id', async (request, reply) => {
    const session = requireSession(request);
    const params = z.object({ id: z.string().min(1) }).parse(request.params);
    const file = db().prepare('SELECT id, status, storage_path FROM files WHERE id = ?').get(params.id) as { id: string; status: string; storage_path: string } | undefined;
    if (!file) notFound('文件不存在');
    if (file.status !== 'temporary') unprocessable('FILE_IN_USE', '已关联账目的文件不能直接删除');
    db().prepare('UPDATE files SET status = ?, deleted_at = ? WHERE id = ?').run('deleted', nowIso(), params.id);
    writeAudit(request, session.accountId, 'file.delete', 'file', params.id, { status: file.status }, null);
    return reply.code(204).send();
  });
}
