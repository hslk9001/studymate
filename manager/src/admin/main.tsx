import { render } from 'preact';
import { AdminApp } from './AdminApp';
import '../styles.css';
import '../glass.css';
import '../apple.css';
import './admin.css';
import { watchForUpdates } from '../update';

render(<AdminApp />, document.getElementById('app')!);

watchForUpdates('../version.json');
