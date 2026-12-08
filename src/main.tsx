import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Tier 1 Defense: Google Maps Demo Key Quota Exhaustion Detection
declare global {
  interface Window {
    gm_authFailure?: () => void;
  }
}

window.gm_authFailure = () => {
  window.dispatchEvent(new Event('gmp-quota-exceeded'));
};

const origConsoleError = console.error;
console.error = (...args: unknown[]) => {
  origConsoleError.apply(console, args);
  const text = args.map((a) => String(a ?? '')).join(' ');
  if (/OverQuotaMapError|QuotaExceededError|quota/i.test(text) && /maps|google|gmp/i.test(text)) {
    window.dispatchEvent(new Event('gmp-quota-exceeded'));
  }
};

createRoot(document.getElementById('root')!).render(<App />);
