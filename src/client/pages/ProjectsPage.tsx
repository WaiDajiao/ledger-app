import { useInfiniteQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, Folder, LoaderCircle, Plus } from 'lucide-react';
import { api } from '../api';
import type { Project } from '@shared/types';
import { Money, PageTop } from '../App';

interface ProjectItem extends Project {
  summary?: { outstandingCents: number; totalExpenseCents: number };
}
interface ProjectsResponse {
  items: ProjectItem[];
  page: { page: number; pageSize: number; total: number };
}
const PAGE_SIZE = 50;

export function ProjectsPage() {
  const navigate = useNavigate();
  const query = useInfiniteQuery({
    queryKey: ['projects', 'paged'],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api.get<ProjectsResponse>(`/projects?page=${pageParam}&pageSize=${PAGE_SIZE}`),
    getNextPageParam: (last) => last.page.page * last.page.pageSize < last.page.total ? last.page.page + 1 : undefined
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.page.total ?? 0;
  return (
    <div className="page">
      <PageTop title="项目" sub={query.data ? `共 ${total} 个` : '所有借支与支出，都归到一个项目下'} action={<button className="icon-button" onClick={() => navigate('/projects/new')} aria-label="新建项目"><Plus size={21} /></button>} />
      {query.isLoading && <div className="loading-block"><LoaderCircle className="spin" size={21} /> 正在读取项目</div>}
      {query.error && <div className="form-error">项目读取失败，请刷新重试。</div>}
      {query.data && !items.length && (
        <div className="empty-state">
          <div className="empty-icon"><Folder size={24} /></div>
          <h3>还没有项目</h3>
          <p>项目是第一版的起点。建一个项目，借支、支出和报销才有归处。</p>
          <button className="btn primary" onClick={() => navigate('/projects/new')}>创建第一个项目</button>
        </div>
      )}
      <div className="project-cards">
        {items.map((project) => (
          <button className="project-card" key={project.id} onClick={() => navigate(`/projects/${project.id}`)}>
            <div className="project-card-top">
              <span className="project-card-mark">{project.name.slice(0, 1)}</span>
              <span className="project-card-title">{project.name}</span>
              <ChevronRight className="chev" size={17} />
            </div>
            <div className="project-card-meta"><span>{project.status}</span><span>计划借款人 {project.plannedBorrowerName || '—'}</span></div>
            <div className="project-card-foot">
              <div><small>未清借支</small><b><Money cents={project.summary?.outstandingCents || 0} /></b></div>
              <div><small>已发生支出</small><b><Money cents={project.summary?.totalExpenseCents || 0} /></b></div>
            </div>
          </button>
        ))}
      </div>
      {query.hasNextPage && (
        <button className="btn secondary block field-gap" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {query.isFetchingNextPage ? '加载中…' : `加载更多（已显示 ${items.length} / 共 ${total} 个）`}
        </button>
      )}
    </div>
  );
}
