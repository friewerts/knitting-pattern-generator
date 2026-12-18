import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initInstallPrompt } from './state/app';
import { initAccount } from './sync/account';
import './styles.css';

initInstallPrompt();
// Optionaler Login und Synchronisierung (nur, wenn der Server einen Login anbietet)
void initAccount();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
