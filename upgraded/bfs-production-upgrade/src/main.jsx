import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import PublicSite from './PublicSite';
import './style.css';

const path = window.location.pathname.replace(/\/+$/, '') || '/';
const hostname = window.location.hostname.toLowerCase();
const isWorkspaceHost = hostname === 'workspace.bharatfinance.capital' || hostname === 'portal.bharatfinance.capital';
const isNetlifyAppHost = hostname === 'bharatfinservadmin.netlify.app' || /^deploy-preview-\d+--bharatfinservadmin\.netlify\.app$/.test(hostname);
const isLoginPath = path === '/login' || path.startsWith('/login/');
const isWorkspace = isWorkspaceHost || isNetlifyAppHost || isLoginPath || path === '/workspace' || path.startsWith('/workspace/') ||
  (path === '/' && (window.location.hash.startsWith('#lead=') || new URLSearchParams(window.location.search).has('payment_return')));

createRoot(document.getElementById('root')).render(
  <React.StrictMode>{isWorkspace ? <App /> : <PublicSite />}</React.StrictMode>
);