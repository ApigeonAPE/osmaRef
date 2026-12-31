import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { reportError } from './report-error';
import 'material-symbols/rounded.css';
import './styles/index.css';

const root = document.getElementById('root');
if (!root) throw new Error('root element is missing');

window.addEventListener('error', (event) => {
  reportError(
    event.message,
    event.error instanceof Error ? event.error.stack : undefined,
  );
});

window.addEventListener('unhandledrejection', (event) => {
  const reason: unknown = event.reason;
  reportError(
    reason instanceof Error ? reason.message : String(reason),
    reason instanceof Error ? reason.stack : undefined,
  );
});

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);