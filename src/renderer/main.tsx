import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { CaptureOverlayEntry } from './pages/CaptureOverlay';
import './styles.css';

/**
 * P2-2：截图覆盖层窗口加载的是**同一份 index.html**，靠查询参数区分角色：
 * `?capture=1` → 覆盖层/工具条；否则是正常控制台。
 * 这样不用打第二个前端入口，也不会让两套构建产物走偏。
 */
const isCaptureWindow = new URLSearchParams(window.location.search).get('capture') === '1';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <React.StrictMode>
      {isCaptureWindow ? <CaptureOverlayEntry /> : <App />}
    </React.StrictMode>
  );
}
