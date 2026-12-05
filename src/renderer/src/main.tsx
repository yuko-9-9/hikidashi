// 画面の入口。見た目は style.css（前の版と同じクラス名）で決めている。
import { createRoot } from 'react-dom/client';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { App } from './App';

// StrictMode は使わない（開発中に起動の処理が2回走り、端末や Claude の読み込みが重なるため）
createRoot(document.getElementById('root') as HTMLElement).render(<App />);
