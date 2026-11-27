/** 渲染层共享的只读格式化工具。 */
export function maskUin(uin?: string): string {
  if (!uin) return '—';
  if (uin.length <= 4) return '••••';
  return `${uin.slice(0, 3)}****${uin.slice(-2)}`;
}

const STATUS_LABEL: Record<string, string> = {
  unconfigured: '未配置',
  discovered: '已发现',
  idle: '未运行',
  needsSelection: '待选号',
  starting: '已启动',
  portPending: '探活中',
  running: '运行中',
  stopping: '停止中',
  error: '异常'
};

export function statusLabel(status?: string): string {
  return (status && STATUS_LABEL[status]) || '检测中';
}
