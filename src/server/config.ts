import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';

function intEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

const appRoot = process.cwd();
const dataDir = path.resolve(process.env.DATA_DIR || path.join(appRoot, 'data'));

for (const dir of [dataDir, path.join(dataDir, 'uploads'), path.join(dataDir, 'backups')]) {
  fs.mkdirSync(dir, { recursive: true });
}

export const config = {
  appRoot,
  dataDir,
  databaseFile: path.join(dataDir, 'ledger.sqlite'),
  uploadsDir: path.join(dataDir, 'uploads'),
  backupsDir: path.join(dataDir, 'backups'),
  clientDir: path.join(appRoot, 'dist', 'client'),
  host: process.env.HOST || '127.0.0.1',
  port: intEnv('PORT', 3000),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  sessionDays: intEnv('SESSION_DAYS', 14),
  sessionIdleHours: intEnv('SESSION_IDLE_HOURS', 168),
  isTest: process.env.NODE_ENV === 'test'
};

export type AppConfig = typeof config;
