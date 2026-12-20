import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles.css';

// Apply the saved theme before React renders so there is no flash of the
// wrong theme. Supported values: 'dark' | 'light' (defaults to 'dark').
const THEME_KEY = 'nero.theme';
try {
  const saved = window.localStorage.getItem(THEME_KEY);
  const theme = saved === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
} catch {
  document.documentElement.setAttribute('data-theme', 'dark');
}

// The profile drives the accent colour (dev = neon blue). The main process
// hands it over through the preload bridge so the first paint is already
// correct; App keeps it in sync when the profile changes at runtime.
document.documentElement.setAttribute('data-profile', window.nero?.initialProfile ?? 'dev');

const container = document.getElementById('root');
if (!container) throw new Error('Root element not found');
createRoot(container).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
