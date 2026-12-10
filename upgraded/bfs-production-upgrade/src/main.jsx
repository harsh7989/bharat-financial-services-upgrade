import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import PublicSite from './PublicSite';
import './style.css';

const path = window.location.pathname.replace(/\/+$/, '') || '/';
const isWorkspace = path === '/workspace' || path.startsWith('/workspace/');

createRoot(document.getElementById('root')).render(
  <React.StrictMode>{isWorkspace ? <App /> : <PublicSite />}</React.StrictMode>
);