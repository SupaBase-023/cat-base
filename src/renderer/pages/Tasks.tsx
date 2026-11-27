import { useState } from 'react';
import type { TaskRecord, TaskStatus } from '../../shared/types';
import { Card, Chip, Dot, Empty, Icon, PageHead, fmtTime } from '../ui';

interface Props {
  tasks: TaskRecord[];
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
}

const STATUS_LABEL: Record<TaskStatus, string> = {
  queued: '排队中', running: '执行中', done: '已完成', failed: '失败', cancelled: '已取消'
};

const KIND_LABEL: Record<TaskRecord['kind'], string> = {
  bot: '机器人', component: '组件', remote: '远端', system: '系统'
};

function chipKind(s: TaskStatus): 'ok' | 'warn' | 'danger' | 'info' | 'plain' {
  if (s === 'done') return 'ok';
  if (s === 'failed') return 'danger';
  if (s === 'running') return 'info';
  if (s === 'queued') return 'warn';
  return 'plain';
}

export function TasksPage({ tasks, onToast }: Props): JSX.Element {
  const [filter, setFilter] = useState<'all' | 'running' | 'failed'>('all');

  const visible = tasks.filter((t) => {
    if (filter === 'running') return t.status === 'running' || t.status === 'queued';
    if (filter === 'failed') return t.status === 'failed';
    return true;
  });

  return (
    <div className="page">
      <PageHead
        eyebrow="TASKS"
        title="任务"
        desc="跨页面后台任务队列：启动、停止、组件操作与远端部署都会留下记录。"
        actions={
          <>
            <div className="seg">
              <button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>全部</button>
              <button className={filter === 'running' ? 'active' : ''} onClick={() => setFilter('running')}>进行中</button>
              <button className={filter === 'failed' ? 'active' : ''} onClick={() => setFilter('failed')}>失败</button>
            </div>
            <button className="btn" onClick={() => {
              void window.shellApi.v3TasksClear().then(() => onToast('已清理结束的任务', 'ok'));
            }}>清理</button>
          </>
        }
      />

      <Card>
        {visible.length === 0 ? (
          <Empty icon="list" text="还没有任务" hint="启动或停止一个机器人实例，任务会出现在这里" />
        ) : (
          <div className="task-list">
            {visible.map((t) => (
              <div className="task-row" key={t.id}>
                <span className="task-icon"><Icon name={t.kind === 'bot' ? 'bot' : t.kind === 'remote' ? 'server' : 'box'} size={15} /></span>
                <div className="grow">
                  <div className="row" style={{ gap: 8 }}>
                    <span className="task-title">{t.title}</span>
                    <Chip kind="plain">{KIND_LABEL[t.kind]}</Chip>
                  </div>
                  <div className="task-sub">
                    <Dot state={t.status === 'failed' ? 'err' : t.status === 'running' ? 'busy' : t.status === 'done' ? 'ok' : 'warn'} />
                    <span style={{ marginLeft: 6 }}>{STATUS_LABEL[t.status]}</span>
                    {t.detail ? <span> · {t.detail}</span> : null}
                  </div>
                </div>
                <span className="task-time">{fmtTime(t.updatedAt)}</span>
                <Chip kind={chipKind(t.status)}>{STATUS_LABEL[t.status]}</Chip>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
