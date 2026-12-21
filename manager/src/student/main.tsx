import { render } from 'preact';
import { StudentApp } from './StudentApp';
import '../styles.css';
import './student.css';
import '../glass.css';
import '../apple.css';
import { watchForUpdates } from '../update';

render(<StudentApp />, document.getElementById('app')!);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => {});
}

// 새 버전이 올라오면 알아서 새로고침 (매니저와 같은 빌드)
watchForUpdates('../version.json');
