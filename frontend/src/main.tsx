import {createRoot} from 'react-dom/client';
import {BankEntry} from './entry/BankEntry';
import {startSession} from './entry/session-controller';
import './style.css';

const mount=document.getElementById('root');
if (!mount) throw new Error('Missing app mount.');
const root=createRoot(mount);
startSession(state=>root.render(<BankEntry state={state}/>));
