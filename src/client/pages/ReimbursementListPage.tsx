import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, LoaderCircle, Plus, Receipt, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { ReimbursementSummary } from '@shared/types';
import { Money, PageTop } from '../App';

interface ReimbursementsResponse { items: ReimbursementSummary[]; page: { page: number; pageSize: number; total: number } }
const FILTERS = [
  { key: '', label: '全部' },
  { key: 'draft', label: '草稿' },
  { key: 'approving', label: '审批中' },
  { key: 'paper', label: '待清账' },
  { key: 'cleared', label: '已清账' }
];
const PAGE_SIZE = 50;
const SWIPE_WIDTH = 86;
const LONG_PRESS_MS = 480;
const MOVE_TOLERANCE = 10;

function canDelete(item: ReimbursementSummary): boolean {
  return item.status === 'draft' || item.status === 'rejected';
}

function CardBody({ item }: { item: ReimbursementSummary }) {
  return (
    <>
      <div className="expense-card-top">
        <span className="category-mark receipt-mark"><Receipt size={16} /></span>
        <span className="expense-card-main"><b>{item.number}</b><small>{item.projectName} · {item.subjectName}</small></span>
        <span className="expense-amount"><Money cents={item.claimAmountCents} /></span>
        <ChevronRight className="chev" size={17} />
      </div>
      <div className="expense-card-foot"><span className={`status-text ${item.status === 'cleared' ? 'green' : item.status === 'rejected' ? 'danger' : 'amber'}`}>{item.statusLabel}</span><span className="status-text muted">实际支出 <Money cents={item.actualCents} /></span></div>
    </>
  );
}

interface SwipeRowProps {
  item: ReimbursementSummary;
  open: boolean;
  deleting: boolean;
  onOpenChange: (open: boolean) => void;
  onNavigate: () => void;
  onDelete: () => void;
}

function SwipeRow({ item, open, deleting, onOpenChange, onNavigate, onDelete }: SwipeRowProps) {
  const gesture = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startOffset: number;
    translate: number;
    dragging: boolean;
    moved: boolean;
    timer: number | null;
  } | null>(null);
  const suppressClick = useRef(false);
  const [dragX, setDragX] = useState<number | null>(null);

  function clearTimer() {
    if (gesture.current?.timer) {
      window.clearTimeout(gesture.current.timer);
      gesture.current.timer = null;
    }
  }

  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (deleting) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    suppressClick.current = false;
    const startOffset = open ? -SWIPE_WIDTH : 0;
    const g = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffset,
      translate: startOffset,
      dragging: false,
      moved: false,
      timer: null as number | null
    };
    g.timer = window.setTimeout(() => {
      const current = gesture.current;
      if (!current || current.moved || current.dragging) return;
      current.timer = null;
      suppressClick.current = true;
      onOpenChange(true);
    }, LONG_PRESS_MS);
    gesture.current = g;
  }

  function onPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g) return;
    const dx = event.clientX - g.startX;
    const dy = event.clientY - g.startY;
    if (!g.dragging) {
      if (Math.abs(dx) > MOVE_TOLERANCE && Math.abs(dx) > Math.abs(dy)) {
        g.dragging = true;
        g.moved = true;
        clearTimer();
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer capture is best effort */ }
      } else if (Math.abs(dy) > MOVE_TOLERANCE) {
        g.moved = true;
        clearTimer();
        return;
      } else {
        return;
      }
    }
    suppressClick.current = true;
    const next = Math.max(-SWIPE_WIDTH, Math.min(0, g.startOffset + dx));
    g.translate = next;
    setDragX(next);
  }

  function finishGesture(event: ReactPointerEvent<HTMLButtonElement>) {
    const g = gesture.current;
    if (!g) return;
    clearTimer();
    gesture.current = null;
    if (!g.dragging) return;
    setDragX(null);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch { /* ignore */ }
    onOpenChange(g.translate <= -SWIPE_WIDTH / 2);
  }

  function cancelGesture() {
    clearTimer();
    gesture.current = null;
    setDragX(null);
  }

  function handleClick() {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (open) {
      onOpenChange(false);
      return;
    }
    onNavigate();
  }

  return (
    <div className={`swipe-row ${open ? 'open' : ''} ${dragX !== null ? 'dragging' : ''}`}>
      <button
        type="button"
        className="swipe-delete"
        onClick={onDelete}
        disabled={deleting}
        tabIndex={open ? 0 : -1}
        aria-hidden={!open}
        aria-label={`删除报销单 ${item.number}`}
      >
        {deleting ? <LoaderCircle className="spin" size={18} /> : <Trash2 size={18} />}
        <span>{deleting ? '删除中' : '删除'}</span>
      </button>
      <button
        type="button"
        className={`expense-card reimbursement-card swipe-content ${dragX !== null ? 'dragging' : ''}`}
        style={dragX !== null ? { transform: `translateX(${dragX}px)` } : undefined}
        onClick={handleClick}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishGesture}
        onPointerCancel={cancelGesture}
      >
        <CardBody item={item} />
      </button>
    </div>
  );
}

export function ReimbursementListPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const query = useInfiniteQuery({
    queryKey: ['reimbursements', status],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ page: String(pageParam), pageSize: String(PAGE_SIZE) });
      if (status) params.set('status', status);
      return api.get<ReimbursementsResponse>(`/reimbursements?${params.toString()}`);
    },
    getNextPageParam: (last) => last.page.page * last.page.pageSize < last.page.total ? last.page.page + 1 : undefined
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.page.total ?? 0;

  function handleOpen(item: ReimbursementSummary) {
    if (openId && openId !== item.id) {
      setOpenId(null);
      return;
    }
    navigate(`/reimbursements/${item.id}`);
  }

  async function remove(item: ReimbursementSummary) {
    if (!window.confirm(`确认删除报销单 ${item.number}？删除后不能恢复，包含的支出会回到可报销状态。`)) return;
    setError('');
    setDeletingId(item.id);
    try {
      await api.delete(`/reimbursements/${item.id}`);
      setOpenId(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reimbursements'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['todos'] }),
        queryClient.invalidateQueries({ queryKey: ['expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['expense'] }),
        queryClient.invalidateQueries({ queryKey: ['eligible-expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['project'] }),
        queryClient.invalidateQueries({ queryKey: ['project-expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['project-reimbursements'] }),
        queryClient.invalidateQueries({ queryKey: ['vouchers'] })
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除报销单失败');
    } finally {
      setDeletingId('');
    }
  }

  return (
    <div className="page">
      <PageTop title="报销" sub={query.data ? `共 ${total} 张` : undefined} action={<button className="icon-button" onClick={() => navigate('/reimbursements/new')} aria-label="新建报销"><Plus size={21} /></button>} />
      <div className="filter-chips">
        {FILTERS.map((item) => <button key={item.key} className={`filter-chip ${status === item.key ? 'active' : ''}`} onClick={() => { setStatus(item.key); setOpenId(null); setError(''); }}>{item.label}</button>)}
      </div>
      {error && <div className="form-error">{error}</div>}
      {query.isLoading && <div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取报销</div>}
      {query.error && <div className="form-error">报销读取失败，请刷新重试。</div>}
      {query.data && !items.length && (
        <div className="empty-state">
          <div className="empty-icon"><Receipt size={24} /></div>
          <h3>{status ? '这里没有报销单' : '还没有报销单'}</h3>
          <p>{status ? '换一个状态筛选，或新建一张。' : '先勾选有附件的支出，再发起第一张报销。'}</p>
          <button className="btn primary" onClick={() => navigate('/reimbursements/new')}>新建报销</button>
        </div>
      )}
      {items.some(canDelete) && <div className="swipe-tip">草稿报销单可长按或左滑，显示删除按钮。</div>}
      <div className="expense-list">
        {items.map((item) => canDelete(item) ? (
          <SwipeRow
            key={item.id}
            item={item}
            open={openId === item.id}
            deleting={deletingId === item.id}
            onOpenChange={(open) => setOpenId(open ? item.id : null)}
            onNavigate={() => handleOpen(item)}
            onDelete={() => void remove(item)}
          />
        ) : (
          <button className="expense-card reimbursement-card" key={item.id} onClick={() => handleOpen(item)}>
            <CardBody item={item} />
          </button>
        ))}
      </div>
      {query.hasNextPage && (
        <button className="btn secondary block field-gap" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {query.isFetchingNextPage ? '加载中…' : `加载更多（已显示 ${items.length} / 共 ${total} 张）`}
        </button>
      )}
    </div>
  );
}
