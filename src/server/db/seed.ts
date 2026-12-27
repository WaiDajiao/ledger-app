import { db } from './index.js';
import { makeId, nowIso } from '../lib/time.js';

const defaultPeople = [
  { name: '我', isSelf: 1, note: '本人 / 台账经办人' }
];

export function ensureDefaultPeople(): void {
  const count = (db().prepare('SELECT COUNT(*) AS c FROM people').get() as { c: number }).c;
  if (count > 0) return;
  const insert = db().prepare(
    `INSERT INTO people (id, name, is_self, enabled, note, created_at, updated_at, version)
     VALUES (?, ?, ?, 1, ?, ?, ?, 1)`
  );
  const current = nowIso();
  for (const person of defaultPeople) {
    insert.run(makeId('p'), person.name, person.isSelf, person.note, current, current);
  }
}
