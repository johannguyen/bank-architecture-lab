import {App} from '../App';
import {BankIcon} from '../banking/BankIcon';
import {DeveloperPortal} from '../developers/Portal';
import {HostedPayment} from '../HostedPayment';
import type {EntryState} from './session-controller';

export function BankEntry({state}:{state:EntryState}){
  if(state.screen==='connecting')return <main><p role="status">Connecting to sign-in…</p></main>;
  if(state.screen==='payment-missing')return <main><h1>Payment request unavailable</h1><p><a href="/">Back to Bank</a></p></main>;
  if(state.screen==='payment')return <HostedPayment id={state.id}/>;
  if(state.screen==='developer')return <DeveloperPortal signOut={state.signOut}/>;
  if(state.screen==='customer')return <App simulation={state.simulation} subject={state.subject} signOut={state.signOut}/>;
  const {route,error,onLogin}=state;
  return <div className="bank-login"><section className="bank-login-box">
      <span className="brand-mark"><BankIcon name="bank"/></span>
      <h1>{route.kind==='payment'?'Approve payment':route.kind==='developer'?'Developer portal':'Sign in to Bank'}</h1>
      {error && <p role="alert" className="bank-alert">{error}</p>}
      <button className="bank-primary" onClick={onLogin}>Sign in</button>
      {route.kind!=='developer'&&route.kind!=='payment'&&<a className="bank-login-extra" href="/developers">Developer portal <BankIcon name="next"/></a>}
    </section></div>;
}
