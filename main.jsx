import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import './style.css';

const euro=new Intl.NumberFormat('en-FI',{style:'currency',currency:'EUR'});
const money=n=>euro.format(n/100);
const caption={Pending:'Pending',Settled:'Settled',Rejected:'Rejected',Returned:'Returned',RestoredUnconfirmed:'Unconfirmed · funds restored'};

async function api(url, options){
  const res=await fetch(url,options);
  const data=await res.json().catch(()=>({}));
  if(!res.ok){
    const err=new Error(data.error||data.detail||'Could not reach the banking API.');
    err.definite=[400,409].includes(res.status);
    throw err;
  }
  return data;
}

function App(){
  const [dash,setDash]=useState(null), [amount,setAmount]=useState('100.00'), [mode,setMode]=useState('normal');
  const [action,setAction]=useState(''), [failed,setFailed]=useState(''), [offline,setOffline]=useState(false);
  const attempt=useRef(null), inFlight=useRef(false);
  useEffect(()=>{
    try { attempt.current=JSON.parse(sessionStorage.getItem('bank-transfer-retry')); }
    catch { attempt.current=null; }
    let alive=true, timer;
    function tick(){
      api('/api/dashboard').then(d=>{if(alive){setDash(d);setOffline(false);}})
        .catch(()=>{if(alive)setOffline(true);})
        .finally(()=>{if(alive)timer=setTimeout(tick,1000);});
    }
    tick();
    return ()=>{alive=false;clearTimeout(timer);};
  },[]);
  const resetAttempt=()=>{attempt.current=null;sessionStorage.removeItem('bank-transfer-retry');};
  async function submit(e){
    e.preventDefault();
    if(inFlight.current)return;
    const raw=amount.trim();
    if(!/^\d{1,7}(\.\d{1,2})?$/.test(raw)){setFailed('Enter an amount with at most two decimal places.');return;}
    const [whole,fraction='']=raw.split('.');
    const cents=Number(whole)*100+Number(fraction.padEnd(2,'0'));
    if(!Number.isSafeInteger(cents)||cents<1||cents>100000000){setFailed('Enter a positive amount up to €1,000,000.');return;}
    if(attempt.current&&(attempt.current.amount!==cents||attempt.current.mode!==mode)){
      setFailed('A previous submission is unresolved. Retry its original amount and scenario before starting another.');return;
    }
    if(!attempt.current){
      attempt.current={key:crypto.randomUUID(),amount:cents,mode};
      sessionStorage.setItem('bank-transfer-retry',JSON.stringify(attempt.current));
    }
    inFlight.current=true;setAction('Submitting…');setFailed('');
    try{
      const data=await api('/api/transfers',{method:'POST',
        headers:{'Content-Type':'application/json','Idempotency-Key':attempt.current.key},
        body:JSON.stringify({amount:cents,mode})});
      resetAttempt();
      setAction(`Transfer ${data.id.slice(0,8)} queued${data.replayed?' (existing request)':''}.`);
    }catch(error){
      if(error.definite)resetAttempt();
      setAction('');setFailed(error.definite?error.message:'Response unavailable. Retry with the same amount and scenario; the app will reuse its request ID.');
    }finally{inFlight.current=false;}
  }
  async function sendReturn(id){
    if(inFlight.current)return;
    inFlight.current=true;setAction('Requesting simulated return…');setFailed('');
    try{await api(`/api/transfers/${id}/return`,{method:'POST'});setAction('Return recorded.');}
    catch(e){setAction('');setFailed(e.message);}
    finally{inFlight.current=false;}
  }
  return <main>
    <header><span className="tag">SYSTEM DESIGN LAB</span><h1>Bank transfer console</h1>
      <p>Follow a simulated payment through fund reservation, settlement and the ledger. No real money moves.</p></header>
    {offline&&<p role="alert" className="error">API unavailable. Displayed data may be stale.</p>}
    <section className="cards" aria-label="Accounts">
      {(dash?.accounts??[]).map(a=><article key={a.id}><span>{a.id==='alice'?'Alice · Bank A':'Bob · Bank B'}</span>
        <strong>{money(a.available)}</strong><small>Available · {money(a.reserved)} reserved · {money(a.posted)} posted</small></article>)}
      {!dash&&<p>Loading accounts…</p>}
    </section>
    <section className="panel"><h2>Send from Alice to Bob</h2>
      <form onSubmit={submit}>
        <label>Amount (EUR)<input value={amount} onChange={e=>setAmount(e.target.value)} inputMode="decimal" required /></label>
        <label>Payment scenario<select value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="normal">Normal settlement</option>
          <option value="late">Late confirmation (after funds are restored)</option>
          <option value="reject">Interbank rejection</option>
        </select></label>
        <button type="submit" disabled={offline}>Send simulated payment</button>
      </form>
      {action&&<p role="status">{action}</p>}{failed&&<p role="alert" className="error">{failed}</p>}
    </section>
    <section className="panel"><h2>Transfers</h2>
      {dash?.transfers.length?<div className="scroll"><table><thead><tr><th>Reference</th><th>Amount</th><th>Scenario</th><th>Interbank state</th><th>Action</th></tr></thead>
      <tbody>{dash.transfers.map(t=><tr key={t.id}><td title={t.id}>{t.id.slice(0,8)}</td><td>{money(t.amount)}</td><td>{t.mode}</td>
        <td><span className="pill">{caption[t.state]??t.state}</span>{t.restored&&t.state==='Settled'&&<small>Late settlement booked to review account</small>}</td>
        <td>{t.state==='Settled'&&<button type="button" className="secondary" disabled={offline} onClick={()=>sendReturn(t.id)}>Simulate return</button>}</td></tr>)}</tbody></table></div>:<p>No transfers yet.</p>}
    </section>
    <section className="panel"><h2>Double-entry journal</h2>
      {dash?.journal.length?<div className="scroll"><table><thead><tr><th>Reference</th><th>Posting</th><th>Debit</th><th>Credit</th><th>Amount</th></tr></thead>
      <tbody>{dash.journal.map(j=><tr key={j.transferId+j.kind}><td>{j.transferId.slice(0,8)}</td><td>{j.kind}</td><td>{j.debit}</td><td>{j.credit}</td><td>{money(j.amount)}</td></tr>)}</tbody></table></div>:<p>No postings yet.</p>}
    </section>
  </main>;
}
createRoot(document.getElementById('root')).render(<App/>);
