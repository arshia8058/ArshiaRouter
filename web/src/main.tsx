import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/vazirmatn/400.css';
import '@fontsource/vazirmatn/500.css';
import '@fontsource/vazirmatn/700.css';
import './index.css';
import { App } from './App';

try {
  const t = localStorage.getItem('arshia-theme') || 'dark';
  document.documentElement.classList.toggle('dark', t === 'dark');
} catch {
  /* ignore */
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
