import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import PublicSite from './PublicSite';
import YoupiPaymentResult from './YoupiPaymentResult';
import './style.css';

const path = window.location.pathname.replace(/\/+$/, '') || '/';
const hostname = window.location.hostname.toLowerCase();
const isWorkspaceHost = hostname === 'workspace.bharatfinance.capital' || hostname === 'portal.bharatfinance.capital';
const isLoginPath = path === '/login' || path.startsWith('/login/');
const isYoupiResultPage = path === '/payment-result' && new URLSearchParams(window.location.search).get('provider') === 'youpi';
const isWorkspace = !isYoupiResultPage && (isWorkspaceHost || isLoginPath || path === '/workspace' || path.startsWith('/workspace/') ||
  (path === '/' && (window.location.hash.startsWith('#lead=') || new URLSearchParams(window.location.search).has('payment_return'))));

createRoot(document.getElementById('root')).render(
  <React.StrictMode>{isYoupiResultPage ? <YoupiPaymentResult /> : isWorkspace ? <App /> : <PublicSite />}</React.StrictMode>
);