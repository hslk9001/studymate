import { mount } from './mount';
import { App } from './app';
import './styles.css';
import './glass.css';
import './apple.css';
import { watchForUpdates } from './update';

mount(<App />);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

watchForUpdates('./version.json');
