import type { FastifyReply } from 'fastify';

export function ok<T>(reply: FastifyReply, data: T, statusCode = 200) {
  return reply.code(statusCode).send({
    data,
    meta: {
      requestId: reply.request.id,
      serverTime: new Date().toISOString()
    }
  });
}
