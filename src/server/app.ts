import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import { config } from './config.js';
import { AppError } from './lib/errors.js';
import { authRoutes } from './auth/routes.js';
import { peopleRoutes } from './routes/people.js';
import { projectRoutes } from './routes/projects.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { advanceRoutes } from './routes/advances.js';
import { custodyRoutes } from './routes/custody.js';
import { expenseRoutes } from './routes/expenses.js';
import { fileRoutes } from './routes/files.js';
import { reimbursementRoutes } from './routes/reimbursements.js';
import { personalRoutes } from './routes/personal.js';
import { voucherRoutes } from './routes/vouchers.js';
import { todoRoutes } from './routes/todos.js';
import { adminRoutes } from './routes/admin.js';
import { internalRoutes } from './routes/internal.js';

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL || 'info',
      redact: ['req.headers.cookie', 'req.headers.authorization']
    },
    trustProxy: true
  });

  await app.register(cookie);
  await app.register(multipart, {
    limits: {
      fileSize: 10 * 1024 * 1024,
      files: 10
    }
  });
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    errorResponseBuilder: () => ({
      statusCode: 429,
      error: {
        code: 'RATE_LIMITED',
        message: '请求过于频繁，请稍后再试'
      }
    })
  });

  app.addHook('onRequest', async (request) => {
    if (['POST', 'PATCH', 'DELETE', 'PUT'].includes(request.method)) {
      const origin = request.headers.origin;
      if (origin && !config.isTest) {
        const expected = `${request.protocol}://${request.headers.host}`;
        if (origin !== expected) {
          throw new AppError(403, 'CSRF_FAILED', '请求来源校验失败');
        }
      }
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    // 构建产物带内容哈希，可长期缓存；其余（页面、接口、sw.js、manifest）不缓存，保证更新即时生效。
    const cacheable = reply.statusCode === 200 && request.url.startsWith('/assets/');
    reply.header('Cache-Control', cacheable ? 'public, max-age=31536000, immutable' : 'no-store');
    return payload;
  });

  app.get('/healthz', async () => ({ ok: true, db: 'ok', uptime: process.uptime() }));
  app.get('/api/v1/version', async () => ({ app: 'company-advance-ledger', version: '0.1.0', schema: 1 }));

  // Register the error handler before child route plugins so 401/422/409 responses
  // use the same JSON envelope through Fastify's plugin encapsulation.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          fields: error.fields,
          requestId: request.id
        }
      });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: error.issues[0]?.message || '请求内容不完整',
          fields: Object.fromEntries(error.issues.map((issue) => [issue.path.join('.'), issue.message])),
          requestId: request.id
        }
      });
    }
    if ((error as { code?: string }).code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply.code(415).send({
        error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: '请求格式不支持', requestId: request.id }
      });
    }
    request.log.error({ err: error }, 'unhandled');
    return reply.code(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: '服务端出错了，请查看终端日志',
        requestId: request.id
      }
    });
  });

  await app.register(authRoutes, { prefix: '/api/v1' });
  await app.register(peopleRoutes, { prefix: '/api/v1' });
  await app.register(projectRoutes, { prefix: '/api/v1' });
  await app.register(dashboardRoutes, { prefix: '/api/v1' });
  await app.register(advanceRoutes, { prefix: '/api/v1' });
  await app.register(custodyRoutes, { prefix: '/api/v1' });
  await app.register(expenseRoutes, { prefix: '/api/v1' });
  await app.register(fileRoutes, { prefix: '/api/v1' });
  await app.register(reimbursementRoutes, { prefix: '/api/v1' });
  await app.register(personalRoutes, { prefix: '/api/v1' });
  await app.register(voucherRoutes, { prefix: '/api/v1' });
  await app.register(todoRoutes, { prefix: '/api/v1' });
  await app.register(adminRoutes, { prefix: '/api/v1' });
  await app.register(internalRoutes, { prefix: '/api/v1' });

  if (fs.existsSync(path.join(config.clientDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: config.clientDir,
      prefix: '/',
      wildcard: false
    });
  }

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({
        error: { code: 'NOT_FOUND', message: '接口不存在', requestId: request.id }
      });
    }
    if (request.method === 'GET' && fs.existsSync(path.join(config.clientDir, 'index.html'))) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '页面不存在', requestId: request.id } });
  });

  return app;
}
