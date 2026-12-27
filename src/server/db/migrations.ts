export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        singleton_key TEXT NOT NULL UNIQUE DEFAULT 'primary',
        password_hash TEXT NOT NULL,
        password_updated_at TEXT NOT NULL,
        failed_login_count INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id),
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        idle_expires_at TEXT NOT NULL,
        revoked_at TEXT,
        user_agent TEXT,
        ip_address TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id, revoked_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

      CREATE TABLE IF NOT EXISTS people (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        is_self INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_people_self ON people(is_self) WHERE is_self = 1;

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        planned_borrower_id TEXT NOT NULL REFERENCES people(id),
        status TEXT NOT NULL DEFAULT '进行中',
        note TEXT,
        is_acceptance INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_projects_borrower ON projects(planned_borrower_id);

      CREATE TABLE IF NOT EXISTS advances (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        debtor_id TEXT NOT NULL REFERENCES people(id),
        handler_id TEXT NOT NULL REFERENCES people(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        date TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT '项目借支',
        note TEXT,
        voided_at TEXT,
        void_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_advances_project ON advances(project_id, voided_at);
      CREATE INDEX IF NOT EXISTS idx_advances_debtor ON advances(debtor_id, voided_at);

      CREATE TABLE IF NOT EXISTS advance_receipts (
        id TEXT PRIMARY KEY,
        advance_id TEXT NOT NULL REFERENCES advances(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        date TEXT NOT NULL,
        method TEXT NOT NULL,
        account TEXT,
        deposited INTEGER NOT NULL DEFAULT 1,
        note TEXT,
        voided_at TEXT,
        void_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_receipts_advance ON advance_receipts(advance_id, voided_at, date);

      CREATE TABLE IF NOT EXISTS returns (
        id TEXT PRIMARY KEY,
        person_id TEXT NOT NULL REFERENCES people(id),
        project_id TEXT REFERENCES projects(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        date TEXT NOT NULL,
        method TEXT NOT NULL,
        note TEXT,
        voided_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS expenses (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        date TEXT NOT NULL,
        total_cents INTEGER NOT NULL CHECK (total_cents > 0),
        category TEXT NOT NULL,
        merchant TEXT NOT NULL,
        note TEXT,
        voided_at TEXT,
        void_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_expenses_project ON expenses(project_id, date DESC, voided_at);
      CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category, date DESC);

      CREATE TABLE IF NOT EXISTS expense_splits (
        id TEXT PRIMARY KEY,
        expense_id TEXT NOT NULL REFERENCES expenses(id),
        bearer_id TEXT NOT NULL REFERENCES people(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        payer_type TEXT NOT NULL,
        payer_id TEXT REFERENCES people(id),
        payer_name TEXT NOT NULL,
        settlement_status TEXT NOT NULL DEFAULT 'pending',
        settled_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(expense_id, bearer_id)
      );
      CREATE INDEX IF NOT EXISTS idx_splits_expense ON expense_splits(expense_id);
      CREATE INDEX IF NOT EXISTS idx_splits_custody ON expense_splits(payer_type, payer_id);

      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY,
        original_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
        sha256 TEXT NOT NULL,
        storage_path TEXT NOT NULL,
        preview_path TEXT,
        width INTEGER,
        height INTEGER,
        status TEXT NOT NULL DEFAULT 'temporary',
        created_at TEXT NOT NULL,
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_files_status ON files(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_files_hash ON files(sha256);

      CREATE TABLE IF NOT EXISTS expense_files (
        id TEXT PRIMARY KEY,
        expense_id TEXT NOT NULL REFERENCES expenses(id),
        file_id TEXT NOT NULL REFERENCES files(id),
        attachment_kind TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        linked_at TEXT NOT NULL,
        removed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_expense_files_expense ON expense_files(expense_id, removed_at);

      CREATE TABLE IF NOT EXISTS advance_receipt_files (
        id TEXT PRIMARY KEY,
        receipt_id TEXT NOT NULL REFERENCES advance_receipts(id),
        file_id TEXT NOT NULL REFERENCES files(id),
        sort_order INTEGER NOT NULL DEFAULT 0,
        linked_at TEXT NOT NULL,
        removed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS reimbursements (
        id TEXT PRIMARY KEY,
        number TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL REFERENCES projects(id),
        subject_id TEXT NOT NULL REFERENCES people(id),
        status TEXT NOT NULL DEFAULT 'draft',
        claim_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (claim_amount_cents >= 0),
        personal_contribution_cents INTEGER NOT NULL DEFAULT 0 CHECK (personal_contribution_cents >= 0),
        reject_reason TEXT,
        no_paper_reason TEXT,
        submitted_at TEXT,
        approving_at TEXT,
        approved_at TEXT,
        paper_at TEXT,
        cleared_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_reimbursements_project ON reimbursements(project_id, status);
      CREATE INDEX IF NOT EXISTS idx_reimbursements_subject ON reimbursements(subject_id, status);

      CREATE TABLE IF NOT EXISTS reimbursement_items (
        id TEXT PRIMARY KEY,
        reimbursement_id TEXT NOT NULL REFERENCES reimbursements(id),
        expense_id TEXT NOT NULL REFERENCES expenses(id),
        split_id TEXT NOT NULL REFERENCES expense_splits(id),
        bearer_id TEXT NOT NULL REFERENCES people(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        self_borne_cents INTEGER NOT NULL DEFAULT 0 CHECK (self_borne_cents >= 0),
        is_subject INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE(reimbursement_id, split_id)
      );
      CREATE INDEX IF NOT EXISTS idx_reimbursement_items_rid ON reimbursement_items(reimbursement_id);

      CREATE TABLE IF NOT EXISTS reimbursement_files (
        id TEXT PRIMARY KEY,
        reimbursement_id TEXT NOT NULL REFERENCES reimbursements(id),
        file_id TEXT NOT NULL REFERENCES files(id),
        sort_order INTEGER NOT NULL DEFAULT 0,
        linked_at TEXT NOT NULL,
        removed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS reimbursement_timeline (
        id TEXT PRIMARY KEY,
        reimbursement_id TEXT NOT NULL REFERENCES reimbursements(id),
        status TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reimbursement_settlements (
        id TEXT PRIMARY KEY,
        reimbursement_id TEXT NOT NULL REFERENCES reimbursements(id),
        method TEXT NOT NULL,
        claim_amount_cents INTEGER NOT NULL,
        personal_contribution_cents INTEGER NOT NULL,
        offset_cents INTEGER NOT NULL DEFAULT 0 CHECK (offset_cents >= 0),
        payment_cents INTEGER NOT NULL DEFAULT 0 CHECK (payment_cents >= 0),
        payee_id TEXT REFERENCES people(id),
        date TEXT NOT NULL,
        note TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        reversed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_settlement_active
        ON reimbursement_settlements(reimbursement_id) WHERE status = 'active';

      CREATE TABLE IF NOT EXISTS clearances (
        id TEXT PRIMARY KEY,
        settlement_id TEXT NOT NULL REFERENCES reimbursement_settlements(id),
        reimbursement_id TEXT NOT NULL REFERENCES reimbursements(id),
        project_id TEXT NOT NULL REFERENCES projects(id),
        debtor_id TEXT NOT NULL REFERENCES people(id),
        advance_id TEXT NOT NULL REFERENCES advances(id),
        offset_cents INTEGER NOT NULL CHECK (offset_cents > 0),
        date TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_clearances_advance ON clearances(advance_id);

      CREATE TABLE IF NOT EXISTS internal_transfers (
        id TEXT PRIMARY KEY,
        payer_id TEXT NOT NULL REFERENCES people(id),
        payee_id TEXT NOT NULL REFERENCES people(id),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        status TEXT NOT NULL DEFAULT 'pending',
        source_type TEXT NOT NULL,
        source_id TEXT,
        split_id TEXT REFERENCES expense_splits(id),
        reason TEXT,
        settled_at TEXT,
        ignored_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS recoveries (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        date TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_id TEXT,
        split_id TEXT REFERENCES expense_splits(id),
        project_id TEXT REFERENCES projects(id),
        note TEXT,
        voided_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attachment_logs (
        id TEXT PRIMARY KEY,
        expense_id TEXT NOT NULL REFERENCES expenses(id),
        file_id TEXT REFERENCES files(id),
        file_name TEXT,
        action TEXT NOT NULL,
        kind TEXT,
        note TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS account_preferences (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id),
        last_project_id TEXT REFERENCES projects(id),
        last_funding_type TEXT,
        last_funding_person_id TEXT REFERENCES people(id),
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        account_id TEXT,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        before_json TEXT,
        after_json TEXT,
        ip_address TEXT,
        request_id TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS idempotency_keys (
        key TEXT NOT NULL,
        account_id TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        response_status INTEGER,
        response_json TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (account_id, key)
      );
    `
  },
  {
    version: 2,
    name: 'reimbursement_direct_approval',
    sql: `
      INSERT INTO reimbursement_timeline (id, reimbursement_id, status, note, created_at)
      SELECT 'tl_' || lower(hex(randomblob(10))), r.id, 'approving', '审批中', COALESCE(r.submitted_at, r.updated_at)
      FROM reimbursements r
      WHERE r.status = 'submitted'
        AND NOT EXISTS (
          SELECT 1 FROM reimbursement_timeline t
          WHERE t.reimbursement_id = r.id AND t.status = 'approving'
        );

      UPDATE reimbursements
      SET status = 'approving',
          approving_at = COALESCE(approving_at, submitted_at, updated_at)
      WHERE status = 'submitted';

      UPDATE reimbursement_timeline
      SET note = '已提交申请'
      WHERE note = '已提交至财务';
    `
  },
  {
    version: 3,
    name: 'people_delete_instead_of_disable',
    sql: `
      UPDATE account_preferences
      SET last_funding_person_id = NULL
      WHERE last_funding_person_id IN (
        SELECT id FROM people WHERE is_self = 0 AND enabled = 0
      );

      DELETE FROM people
      WHERE is_self = 0 AND enabled = 0
        AND NOT EXISTS (SELECT 1 FROM projects WHERE planned_borrower_id = people.id)
        AND NOT EXISTS (SELECT 1 FROM advances WHERE debtor_id = people.id OR handler_id = people.id)
        AND NOT EXISTS (SELECT 1 FROM returns WHERE person_id = people.id)
        AND NOT EXISTS (SELECT 1 FROM expense_splits WHERE bearer_id = people.id OR payer_id = people.id)
        AND NOT EXISTS (SELECT 1 FROM reimbursements WHERE subject_id = people.id)
        AND NOT EXISTS (SELECT 1 FROM reimbursement_items WHERE bearer_id = people.id)
        AND NOT EXISTS (SELECT 1 FROM reimbursement_settlements WHERE payee_id = people.id)
        AND NOT EXISTS (SELECT 1 FROM clearances WHERE debtor_id = people.id)
        AND NOT EXISTS (SELECT 1 FROM internal_transfers WHERE payer_id = people.id OR payee_id = people.id)
        AND NOT EXISTS (SELECT 1 FROM recoveries WHERE target_type = 'person' AND target_id = people.id);

      UPDATE people SET enabled = 1 WHERE enabled = 0;
    `
  }
];
