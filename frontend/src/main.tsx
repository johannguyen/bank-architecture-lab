import React from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App';
import {BankIcon} from './banking/CustomerViews';
import {DeveloperPortal} from './developers/Portal';
import {HostedPayment} from './HostedPayment';
import {currentSubject,initializeAuth,login,logout,onSessionExpired} from './auth';
import './style.css';

const mount=document.getElementById('root');
if (!mount) throw new Error('Missing app mount.');
const root=createRoot(mount);

const paymentKey='bank-oidc-return-payment';
const initialUrl=new URL(window.location.href);
const isDeveloper=/^\/developers\/?$/.test(initialUrl.pathname);
const isSimulation=/^\/admin\/simulation\/?$/.test(initialUrl.pathname);
const isPaymentPath=initialUrl.pathname==='/approve-payment';
const oauthResult=initialUrl.searchParams.has('code')||
  new URLSearchParams(initialUrl.hash.slice(1)).has('code');
const validId=(value:string|null):value is string =>
  value!==null&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
let paymentId:string|null=isPaymentPath?initialUrl.searchParams.get('id'):null;
try {
  if(isPaymentPath&&validId(paymentId)) sessionStorage.setItem(paymentKey,paymentId);
  else if(oauthResult&&!isDeveloper) paymentId=sessionStorage.getItem(paymentKey);
  else sessionStorage.removeItem(paymentKey);
} catch { /* Without session storage a fresh approval link may be needed after login. */ }
const isPayment=isPaymentPath||validId(paymentId);

function showLogin(error?: string) {
  root.render(<div className="bank-login"><section className="bank-login-box">
      <span className="brand-mark"><BankIcon name="bank"/></span>
      <h1>{isPayment?'Approve payment':isDeveloper?'Developer portal':'Sign in to Bank'}</h1>
      {error && <p role="alert" className="bank-alert">{error}</p>}
      <button className="bank-primary" onClick={()=>void login().catch(()=>showLogin('Could not reach sign-in. Try again.'))}>Sign in</button>
      {!isDeveloper&&!isPayment&&<a className="bank-login-extra" href="/developers">Developer portal <BankIcon name="next"/></a>}
    </section></div>);
}

root.render(<main><p role="status">Connecting to sign-in…</p></main>);
onSessionExpired(()=>showLogin('Session expired. Sign in again.'));
initializeAuth().then(authenticated=>{
  if (!authenticated) {showLogin();return;}
  if(isPayment){
    if(!validId(paymentId)){
      root.render(<main><h1>Payment request unavailable</h1><p><a href="/">Back to Bank</a></p></main>);
      return;
    }
    try {sessionStorage.removeItem(paymentKey);} catch { /* In-memory route still works. */ }
    window.history.replaceState(null,'','/approve-payment?id='+encodeURIComponent(paymentId));
    root.render(<HostedPayment id={paymentId}/>);
    return;
  }
  if(isDeveloper){
    root.render(<DeveloperPortal signOut={()=>void logout()}/>);
    return;
  }
  root.render(<App simulation={isSimulation} subject={currentSubject()} signOut={()=>void logout()}/>);
}).catch(()=>showLogin('Could not reach sign-in. Try again.'));
