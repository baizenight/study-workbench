import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import 'katex/dist/katex.min.css';
import './styles/tokens.css';
import './styles/app.css';
import './styles/chat.css';
import './styles/workspace-files.css';
import './styles/markdown-editor.css';
import './styles/todo.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('找不到应用挂载节点');
}

createRoot(container).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>
);
