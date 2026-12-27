// 生产环境设置访问密码（直接跑编译后的 dist，无需 tsx）。
// 用法：LEDGER_PASSWORD='至少10位的密码' node scripts/set-password.mjs
// 可用 DATA_DIR=/data 指定数据目录，默认与服务器一致。
import { openDatabase, db } from '../dist/server/db/index.js';
import { ensureDefaultPeople } from '../dist/server/db/seed.js';
import { hashPassword } from '../dist/server/auth/password.js';
import { makeId, nowIso } from '../dist/server/lib/time.js';

async function main() {
  const password = process.env.LEDGER_PASSWORD;
  if (!password || password.length < 10) {
    console.error('LEDGER_PASSWORD must be at least 10 characters');
    process.exit(1);
  }
  openDatabase();
  ensureDefaultPeople();
  const current = nowIso();
  const existing = db().prepare('SELECT id FROM accounts LIMIT 1').get();
  const passwordHash = await hashPassword(password);
  if (existing) {
    db().prepare('UPDATE accounts SET password_hash = ?, password_updated_at = ?, updated_at = ? WHERE id = ?')
      .run(passwordHash, current, current, existing.id);
    db().prepare('UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL')
      .run(current, existing.id);
    console.log('PASSWORD_UPDATED');
  } else {
    db().prepare(
      `INSERT INTO accounts (id, password_hash, password_updated_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(makeId('acc'), passwordHash, current, current, current);
    console.log('ACCOUNT_CREATED');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
