import { render } from 'preact';
import { App } from './app';
import './styles.css';
import './glass.css';
import './apple.css';
import { watchForUpdates } from './update';

render(<App />, document.getElementById('app')!);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

watchForUpdates('./version.json');
