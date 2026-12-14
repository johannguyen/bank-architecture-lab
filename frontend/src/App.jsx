import React,{useEffect,useRef,useState} from 'react';
import {api} from './api';
import {AccountCards} from './accounts/AccountCards';
import {AccountForm} from './accounts/AccountForm';
import {TransferForm} from './transfers/TransferForm';
import {TransferTable} from './transfers/TransferTable';
import {sendTransfer} from './transfers/transferApi';
import {LedgerTable} from './ledger/LedgerTable';

const codes=new Set(['normal','late','reject']);
const sameRequest=(a,b)=>a.fromAccount===b.fromAccount&&a.toAccount===b.toAccount&&a.amount===b.amount&&a.mode===b.mode;

export function App({subject,signOut}){
  const retryKey='bank-transfer-retry-v3:'+subject;
  const raceRecoveryKey='bank-race-recovery-v3:'+subject;
  const [dash,setDash]=useState(null), [busy,setBusy]=useState(false), [offline,setOffline]=useState(false);
  const [action,setAction]=useState(''), [failed,setFailed]=useState('');
  const pending=useRef(null), inFlight=useRef(false);
  useEffect(()=>{
    try{pending.current=JSON.parse(sessionStorage.getItem(retryKey));}catch{pending.current=null;}
    let alive=true,timer;
    async function refresh(){
      try{const data=await api('/api/dashboard');if(alive){setDash(data);setOffline(false);}}
      catch{if(alive)setOffline(true);}
      finally{if(alive)timer=setTimeout(refresh,1000);}
    }
    refresh();
    return ()=>{alive=false;clearTimeout(timer);};
  },[retryKey]);
  function storeAttempt(value){
    pending.current=value;
    if(value) sessionStorage.setItem(retryKey,JSON.stringify(value));
    else sessionStorage.removeItem(retryKey);
  }
  async function perform(task){
    if(inFlight.current)return false;
    inFlight.current=true;setBusy(true);setAction('');setFailed('');
    try{await task();return true;}
    catch(error){setFailed(error.message);return false;}
    finally{inFlight.current=false;setBusy(false);}
  }
  async function run(details,scenario){
    return perform(async()=>{
      const payload={...details,mode:codes.has(scenario)?scenario:'normal'};
      if(pending.current&&(!sameRequest(pending.current.payload,payload)||scenario==='race'))
        throw Error('A previous submission is unresolved. Retry the original accounts, amount and scenario before starting another.');
      let savedGroup=null;
      try{savedGroup=JSON.parse(sessionStorage.getItem(raceRecoveryKey));}catch{}
      if(savedGroup&&(scenario!=='race'||!sameRequest(savedGroup[0].payload,payload)))
        throw Error('A competing-transfer test is unresolved. Retry that test with the same accounts and amount.');
      if(scenario==='race'){
        // Persist both independent request IDs before attempting a parallel test.
        const group=savedGroup??[{payload,key:crypto.randomUUID()},{payload,key:crypto.randomUUID()}];
        sessionStorage.setItem(raceRecoveryKey,JSON.stringify(group));
        const outcomes=await Promise.allSettled(group.map(x=>sendTransfer(x.payload,x.key)));
        const accepted=outcomes.filter(x=>x.status==='fulfilled').length;
        const unknown=outcomes.filter(x=>x.status==='rejected'&&!x.reason.definite).length;
        if(!unknown) sessionStorage.removeItem(raceRecoveryKey);
        setAction(`Competing transfers: ${accepted} queued, ${2-accepted-unknown} rejected${unknown?', '+unknown+' unresolved':''}.`);
        return;
      }
      const attempt=pending.current??{payload,key:crypto.randomUUID()};
      storeAttempt(attempt);
      try{
        let result;
        if(scenario==='duplicate'){
          const responses=await Promise.all([sendTransfer(payload,attempt.key),sendTransfer(payload,attempt.key)]);
          if(responses[0].id!==responses[1].id)throw Error('The API returned different references for the same key.');
          result=responses[0];
        } else if(scenario==='retry'){
          try{await sendTransfer(payload,attempt.key,true);}
          catch(e){if(e.definite)throw e;}
          result=await sendTransfer(payload,attempt.key);
        } else result=await sendTransfer(payload,attempt.key);
        storeAttempt(null);
        setAction(`Transfer ${result.id.slice(0,8)} queued${result.replayed?' (existing request)':scenario==='duplicate'?' (one reference for both requests)':''}.`);
      }catch(error){
        if(error.definite)storeAttempt(null);
        throw Error(error.definite?error.message:'Response unavailable. Retry with the same accounts, amount and scenario to reuse the original request ID.');
      }
    });
  }
  const create=data=>perform(async()=>{
    const account=await api('/api/accounts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    setAction(`Created ${account.name} · account ${account.accountNumber}.`);
  });
  const sendReturn=id=>perform(async()=>{
    await api(`/api/transfers/${id}/return`,{method:'POST'});setAction('Return recorded.');
  });
  return <main>
    <header><span className="tag">SYSTEM DESIGN LAB</span><h1>Bank transfer console</h1>
      <p>Create test accounts and follow their simulated payments from reservation to settlement.</p>
      <div className="console-links"><a href="/developers">Developers</a><button type="button" className="secondary" onClick={signOut}>Sign out</button></div></header>
    {offline&&<p role="alert" className="error">API unavailable. Displayed data may be stale.</p>}
    <AccountCards dash={dash}/>
    <AccountForm {...{create,offline,busy}}/>
    <TransferForm accounts={dash?.accounts??[]} {...{run,offline,busy}}/>
    {action&&<p role="status" className="panel">{action}</p>}
    {failed&&<p role="alert" className="panel error">{failed}</p>}
    <TransferTable {...{dash,offline,sendReturn}}/>
    <LedgerTable dash={dash}/>
  </main>;
}
