import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import PublicSite from './PublicSite';
import ManualUpiPayment from './ManualUpiPayment';
import PhonePePaymentResult from './PhonePePaymentResult';
import './style.css';

const path = window.location.pathname.replace(/\/+$/, '') || '/';
const hostname = window.location.hostname.toLowerCase();
const isWorkspaceHost = hostname === 'workspace.bharatfinance.capital' || hostname === 'portal.bharatfinance.capital';
const isLoginPath = path === '/login' || path.startsWith('/login/');
const isManualUpiPage = path === '/pay-upi';
const isPhonePeResultPage = path === '/payment-result';
const isWorkspace = !isManualUpiPage && !isPhonePeResultPage && (isWorkspaceHost || isLoginPath || path === '/workspace' || path.startsWith('/workspace/') ||
  (path === '/' && (window.location.hash.startsWith('#lead=') || new URLSearchParams(window.location.search).has('payment_return'))));

createRoot(document.getElementById('root')).render(
  <React.StrictMode>{isManualUpiPage ? <ManualUpiPayment /> : isPhonePeResultPage ? <PhonePePaymentResult /> : isWorkspace ? <App /> : <PublicSite />}</React.StrictMode>
);