import { mount } from '../mount';
import { AdminApp } from './AdminApp';
import '../styles.css';
import '../glass.css';
import '../apple.css';
import './admin.css';
import { watchForUpdates } from '../update';

mount(<AdminApp />);

watchForUpdates('../version.json');
