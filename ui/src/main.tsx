import '@fontsource-variable/podkova';
import '@fontsource-variable/golos-text';
import '@fontsource/pt-mono';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './app';

createRoot(document.getElementById('root')!).render(<App />);
