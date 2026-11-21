import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PwaHost } from './pwa/PwaHost';
import { captureLaunchOffer } from './ui/pending-offer';

captureLaunchOffer();

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <App />
    <PwaHost />
  </StrictMode>,
);
