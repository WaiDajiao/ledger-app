export type ProjectStatus = '筹备中' | '进行中' | '已完成' | '已归档';
export type ExpenseCategory = '采购' | '餐饮' | '交通' | '住宿' | '服务' | '办公' | '通讯' | '其他';
export type FundingType = 'personal' | 'custody' | 'other';
export type ReimbursementStatus = 'draft' | 'approving' | 'approved' | 'paper' | 'cleared' | 'rejected';
export type AttachmentKind = 'invoice' | 'voucher';

export interface Person {
  id: string;
  name: string;
  isSelf: boolean;
  note: string | null;
  version: number;
}

export interface Project {
  id: string;
  name: string;
  plannedBorrowerId: string;
  plannedBorrowerName?: string;
  status: ProjectStatus;
  note: string | null;
  isAcceptance: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface MetricSummary {
  outstandingCents: number;
  custodyCents: number;
  personalCents: number;
  missingCents: number;
  noInvoiceCents: number;
  reimbursingCents: number;
}

export interface DashboardData {
  metrics: MetricSummary;
  people: Person[];
  projects: Project[];
  recentExpenses: Array<{
    id: string;
    merchant: string;
    amountCents: number;
    date: string;
    projectName: string;
    category: ExpenseCategory;
    attachmentState: 'missing' | 'noInvoice' | 'invoiced';
  }>;
  recentReimbursements: Array<{
    id: string;
    number: string;
    projectName: string;
    subjectName: string;
    amountCents: number;
    status: ReimbursementStatus;
    statusLabel: string;
    date: string;
  }>;
  todos: Array<{
    key: string;
    label: string;
    count: number;
    tone: 'amber' | 'red' | 'blue' | 'green' | 'gray';
  }>;
}

export interface SessionInfo {
  accountId: string;
  expiresAt: string;
}

export type AdvanceStatus = 'void' | 'refund' | 'cleared' | 'waiting' | 'partial' | 'using';

export interface Advance {
  id: string;
  projectId: string;
  projectName?: string;
  debtorId: string;
  debtorName?: string;
  handlerId: string;
  handlerName?: string;
  amountCents: number;
  date: string;
  purpose: string;
  note: string | null;
  receivedCents: number;
  clearedCents: number;
  outstandingCents: number;
  status: AdvanceStatus;
  custodyBalanceCents: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface Receipt {
  id: string;
  amountCents: number;
  date: string;
  method: string;
  account: string | null;
  deposited: boolean;
  note: string | null;
  createdAt: string;
}

export interface AdvanceDetail extends Advance {
  receipts: Receipt[];
  clearances: Array<{ id: string; offsetCents: number; date: string; note: string | null; reimbursementId: string; createdAt: string }>;
}

export type ExpenseStatus = 'void' | 'missing' | 'settled' | 'reimbursing' | 'ready';

export interface ExpenseSummary {
  id: string;
  projectId: string;
  projectName?: string;
  date: string;
  totalCents: number;
  category: ExpenseCategory;
  merchant: string;
  note: string | null;
  status: ExpenseStatus;
  attachmentState: 'missing' | 'noInvoice' | 'invoiced';
  attachmentCount: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseDetail extends ExpenseSummary {
  amountLocked: boolean;
  amountLockedReason: string | null;
  splits: Array<{ id: string; bearerId: string; bearerName: string; amountCents: number; payerType: FundingType; payerId: string | null; payerName: string; settlementStatus: string }>;
  files: Array<{ id: string; linkId: string; kind: AttachmentKind; name: string; mime: string; size: number; createdAt: string; url: string }>;
  logs: Array<{ id: string; action: string; fileName: string | null; kind: string | null; note: string | null; createdAt: string }>;
}

export interface ReimbursementSummary {
  id: string;
  number: string;
  projectId: string;
  projectName?: string;
  subjectId: string;
  subjectName?: string;
  status: ReimbursementStatus;
  statusLabel: string;
  actualCents: number;
  claimAmountCents: number;
  personalContributionCents: number;
  rejectReason: string | null;
  noPaperReason: string | null;
  submittedAt: string | null;
  approvingAt: string | null;
  approvedAt: string | null;
  paperAt: string | null;
  clearedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}
