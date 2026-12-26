import React from 'react';
import ReactDOM from 'react-dom/client';
import { getScriptExecutor } from '@/shared/script-executor';
import App from './App';

function init() {
  // 确保 QuickJS Worker 执行器及其 WASM 资源进入扩展包；Worker 在首次 execute 时惰性创建。
  getScriptExecutor();
  const root = document.getElementById('root');
  if (root) {
    ReactDOM.createRoot(root).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
  }
}
init();
