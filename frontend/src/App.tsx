import {useEffect,useRef,useState} from 'react';
import {api,BankError} from './api';
import {sendTransfer} from './transfers/transferApi';
import {AccountForm} from './accounts/AccountForm';
import {TransferForm} from './transfers/TransferForm';
import {LedgerTable} from './ledger/LedgerTable';
import {TransferTable} from './transfers/TransferTable';
import {Activity,AccountOverview,BankIcon,SendDialog,type Dashboard,type Section,type Scenario,type TransferDetails} from './banking/CustomerViews';
import './banking/customer.css';

type TransferPayload = TransferDetails & {mode:'normal'|'late'|'reject'};
type Attempt = {payload:TransferPayload; key:string};
type NewAccount = {name:string;startingAmount:number;bank:string};

const navigation = [
  ['overview','Overview','home'],
  ['accounts','Accounts','wallet'],
  ['activity','Activity','activity'],
  ['lab','Simulation','sliders'],
] as const;
const sameRequest=(a:TransferPayload,b:TransferPayload)=>a.fromAccount===b.fromAccount&&a.toAccount===b.toAccount&&a.amount===b.amount&&a.mode===b.mode;

export function App({subject,signOut,simulation=false}:{subject:string;signOut:()=>void;simulation?:boolean}){
  const retryKey='bank-transfer-retry-v3:'+subject;
  const raceRecoveryKey='bank-race-recovery-v3:'+subject;
  const [dash,setDash]=useState<Dashboard|null>(null), [busy,setBusy]=useState(false), [offline,setOffline]=useState(false);
  const [view,setView]=useState<Section>(simulation?'lab':'overview');
  const [denied,setDenied]=useState(false);
  const [sendOpen,setSendOpen]=useState(false);
  const [selected,setSelected]=useState<number>();
  const [action,setAction]=useState(''), [failed,setFailed]=useState('');
  const pending=useRef<Attempt|null>(null), inFlight=useRef(false);
  useEffect(()=>{
    try{pending.current=JSON.parse(sessionStorage.getItem(retryKey)??'null');}catch{pending.current=null;}
    let alive=true,timer:ReturnType<typeof setTimeout>;
    async function refresh(){
      try{const data=await api(simulation?'/api/admin/simulation':'/api/dashboard');if(alive){setDash(data);setOffline(false);setDenied(false);}}
      catch(error){if(alive){setOffline(true);if(simulation&&error instanceof BankError&&error.definite)setDenied(true);}}
      finally{if(alive)timer=setTimeout(refresh,1000);}
    }
    refresh();
    return ()=>{alive=false;clearTimeout(timer);};
  },[retryKey,simulation]);
  function storeAttempt(value:Attempt|null){
    pending.current=value;
    if(value) sessionStorage.setItem(retryKey,JSON.stringify(value));
    else sessionStorage.removeItem(retryKey);
  }
  async function perform(task:()=>Promise<void>){
    if(inFlight.current)return false;
    inFlight.current=true;setBusy(true);setAction('');setFailed('');
    try{await task();return true;}
    catch(error){setFailed(error instanceof Error?error.message:'Could not complete the request.');return false;}
    finally{inFlight.current=false;setBusy(false);}
  }
  async function run(details:TransferDetails,scenario:Scenario){
    return perform(async()=>{
      const payload:TransferPayload={...details,mode:scenario==='late'||scenario==='reject'?scenario:'normal'};
      if(pending.current&&(!sameRequest(pending.current.payload,payload)||scenario==='race'))
        throw Error('A previous submission is unresolved. Retry the original accounts, amount and scenario before starting another.');
      let savedGroup:Attempt[]|null=null;
      try{savedGroup=JSON.parse(sessionStorage.getItem(raceRecoveryKey)??'null');}catch{}
      if(savedGroup&&(scenario!=='race'||!savedGroup[0]||!sameRequest(savedGroup[0].payload,payload)))
        throw Error('A competing-transfer test is unresolved. Retry that test with the same accounts and amount.');
      if(scenario==='race'){
        // Persist both independent request IDs before attempting a parallel test.
        const group=savedGroup??[{payload,key:crypto.randomUUID()},{payload,key:crypto.randomUUID()}];
        sessionStorage.setItem(raceRecoveryKey,JSON.stringify(group));
        const outcomes=await Promise.allSettled(group.map(x=>sendTransfer(x.payload,x.key)));
        const accepted=outcomes.filter(x=>x.status==='fulfilled').length;
        const unknown=outcomes.filter(x=>x.status==='rejected'&&!(x.reason instanceof BankError&&x.reason.definite)).length;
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
          catch(e){if(e instanceof BankError&&e.definite)throw e;}
          result=await sendTransfer(payload,attempt.key);
        } else result=await sendTransfer(payload,attempt.key);
        storeAttempt(null);
        setAction(`Transfer queued · ${result.id.slice(0,8)}${result.replayed?' (existing request)':scenario==='duplicate'?' (one reference for both requests)':''}.`);
      }catch(error){
        const definite=error instanceof BankError&&error.definite;
        if(definite)storeAttempt(null);
        throw Error(definite?error.message:'Response unavailable. Retry with the same accounts, amount and scenario to reuse the original request ID.');
      }
    });
  }
  const create=(data:NewAccount)=>perform(async()=>{
    const account=await api('/api/accounts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    setAction(`Created ${account.name} · account ${account.accountNumber}.`);
  });
  const sendReturn=(id:string)=>perform(async()=>{
    await api(`/api/transfers/${id}/return`,{method:'POST'});setAction('Return recorded.');
  });
  const accounts=dash?.accounts??[];
  const account=accounts.find(a=>a.accountNumber===selected)??accounts[0];
  const go=(next:Section)=>{setView(next);setAction('');setFailed('');};
  function openTransfer(){
    setAction('');setFailed('');setSendOpen(true);
  }
  return <div className="customer-bank">
    <aside className="bank-sidebar">
      <a className="bank-brand" href="/" aria-label="Bank home"><span className="brand-mark"><BankIcon name="bank"/></span><span>Bank</span></a>
      <nav aria-label={simulation?"Simulation navigation":"Bank navigation"}>
        {!simulation&&navigation.filter(([id])=>id!=='lab').map(([id,label,icon])=><button type="button" key={id}
          aria-current={view===id?'page':undefined} onClick={()=>go(id)}>
          <BankIcon name={icon}/><span>{label}</span>
        </button>)}
        {simulation&&<a href="/" className="bank-back-link"><BankIcon name="home"/>Back to Bank</a>}
      </nav>
      <div className="bank-sidebar-footer">
        <a href="/developers"><BankIcon name="code"/>Developers</a>
        <button type="button" onClick={signOut}><BankIcon name="logout"/>Sign out</button>
      </div>
    </aside>
    <main className="bank-content">
      <header className="bank-page-header">
        <h1>{navigation.find(([id])=>id===view)?.[1]}</h1>
        {view!=='lab'&&<button type="button" className="bank-primary" disabled={offline||!accounts.length} onClick={openTransfer}>
          <BankIcon name="send"/>New transfer</button>}
      </header>
      {offline&&!denied&&<div role="alert" className="bank-alert">Connection lost. Balances may be out of date.</div>}
      {action&&!sendOpen&&<div role="status" className="bank-alert bank-success">{action}</div>}
      {failed&&!sendOpen&&<div role="alert" className="bank-alert">{failed}</div>}
      {view==='overview'&&<>
        <AccountOverview accounts={accounts} loading={!dash&&!offline} current={account}
          select={(number)=>setSelected(number)} openAccounts={()=>go('accounts')}/>
        <Activity dashboard={dash} preview openAll={()=>go('activity')}/>
      </>}
      {view==='accounts'&&<>
        <AccountOverview accounts={accounts} loading={!dash&&!offline} current={account}
          select={number=>setSelected(number)} full/>
      </>}
      {view==='activity'&&<Activity dashboard={dash}/>}
      {view==='lab'&&denied&&<div className="bank-surface bank-empty">You don’t have access to this page.</div>}
      {view==='lab'&&!denied&&!dash&&!offline&&<p role="status">Checking access…</p>}
      {view==='lab'&&!denied&&dash&&<div className="bank-simulation">
        <AccountForm {...{create,offline,busy}}/>
        <TransferForm accounts={accounts} {...{run,offline,busy}}/>
        <TransferTable {...{dash,offline,sendReturn}}/>
        <LedgerTable dash={dash}/>
      </div>}
      {sendOpen&&<SendDialog accounts={accounts} source={account?.accountNumber} disabled={offline||busy}
        busy={busy} error={failed} retry={pending.current?.payload.mode==='normal'?pending.current.payload:undefined}
        close={()=>{if(!inFlight.current)setSendOpen(false);}}
        submit={async details=>{if(await run(details,'normal'))setSendOpen(false);}}/>}
    </main>
  </div>;
}
