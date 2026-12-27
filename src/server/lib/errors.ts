export class AppError extends Error {
  statusCode: number;
  code: string;
  fields?: Record<string, string>;

  constructor(statusCode: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.fields = fields;
  }
}

export function badRequest(message: string, fields?: Record<string, string>): never {
  throw new AppError(400, 'BAD_REQUEST', message, fields);
}

export function unauthorized(message = '请先登录'): never {
  throw new AppError(401, 'AUTH_REQUIRED', message);
}

export function forbidden(message = '没有权限执行这个操作'): never {
  throw new AppError(403, 'FORBIDDEN', message);
}

export function notFound(message = '记录不存在'): never {
  throw new AppError(404, 'NOT_FOUND', message);
}

export function conflict(code: string, message: string, fields?: Record<string, string>): never {
  throw new AppError(409, code, message, fields);
}

export function unprocessable(code: string, message: string, fields?: Record<string, string>): never {
  throw new AppError(422, code, message, fields);
}
