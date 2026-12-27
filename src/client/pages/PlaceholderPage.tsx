import { PageTop } from '../App';
import { Construction } from 'lucide-react';

export function PlaceholderPage({ title }: { title: string }) {
  return (
    <div className="page">
      <PageTop title={title} sub="P2 下一批接入" />
      <div className="empty-state">
        <div className="empty-icon"><Construction size={24} /></div>
        <h3>{title}正在搭建</h3>
        <p>这一步先把登录、项目和首页骨架跑通。借支、支出、报销会在下一批接进来。</p>
      </div>
    </div>
  );
}
