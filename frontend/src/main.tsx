import '@fontsource-variable/inter';
import 'bootstrap-icons/font/bootstrap-icons.min.css';
import './styles/lithelp.css';
import './styles/cardcapture.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { Toasts } from './ui';

createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><Toasts><App /></Toasts></BrowserRouter></StrictMode>);

if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});
