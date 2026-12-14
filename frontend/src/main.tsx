import React from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App';
import {currentSubject,initializeAuth,login,logout,onSessionExpired} from './auth';
import './style.css';

const mount=document.getElementById('root');
if (!mount) throw new Error('Missing app mount.');
const root=createRoot(mount);

function showLogin(error?: string) {
  root.render(<main><header><h1>Bank Architecture Lab</h1></header>
    <section className="panel">
      {error && <p role="alert" className="error">{error}</p>}
      <button onClick={()=>void login().catch(()=>showLogin('Could not reach sign-in. Try again.'))}>Sign in</button>
    </section>
  </main>);
}

root.render(<main><p role="status">Connecting to sign-in…</p></main>);
onSessionExpired(()=>showLogin('Session expired. Sign in again.'));
initializeAuth().then(authenticated=>{
  if (!authenticated) {showLogin();return;}
  root.render(<App subject={currentSubject()} signOut={()=>void logout()}/>);
}).catch(()=>showLogin('Could not reach sign-in. Try again.'));
