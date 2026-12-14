import React,{useEffect,useRef,useState} from 'react';
import {api} from './api';

type Status='AwaitingApproval'|'Pending'|'Settled'|'Rejected'|'Expired'|'Returned';
type Payment={id:string; amount:number; currency:'EUR'; status:Status; payee:string; returnUrl?:string; requiresPin?:boolean};
type Account={accountNumber:number;available:number;name:string};

const labels:Record<Status,string>={
  AwaitingApproval:'Awaiting your approval',
  Pending:'Approved. Waiting for settlement.',
  Settled:'Payment complete',
  Rejected:'Payment declined or rejected',
  Expired:'Payment request expired',
  Returned:'Payment returned',
};
const euros=(cents:number)=>new Intl.NumberFormat(undefined,{style:'currency',currency:'EUR'}).format(cents/100);

// The only destination is the Bank's vetted, persisted return URL, never a request parameter.
function merchantReturn(candidate?:string):string|null {
  if (!candidate) return null;
  try {
    const target=new URL(candidate);
    if(target.username||target.password||target.hash) return null;
    const loopback=target.hostname==='localhost'||target.hostname==='127.0.0.1';
    return target.protocol==='https:'||(target.protocol==='http:'&&loopback) ? candidate : null;
  } catch { return null; }
}

export function HostedPayment({id}:{id:string}) {
  const requestPath='/api/payment-intents/'+encodeURIComponent(id);
  const [payment,setPayment]=useState<Payment|null>(null);
  const [accounts,setAccounts]=useState<Account[]>([]);
  const [source,setSource]=useState('');
  const [pin,setPin]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const submitting=useRef(false);

  useEffect(()=>{
    let stopped=false;
    let timer:number|undefined;
    let seen=false;
    async function refresh(){
      if (submitting.current) {
        timer=window.setTimeout(refresh,1000);
        return;
      }
      try {
        const next=await api(requestPath) as Payment;
        if(stopped) return;
        if(submitting.current){
          timer=window.setTimeout(refresh,1000);
          return;
        }
        setPayment(next);
        if (!seen && next.status==='AwaitingApproval') {
          const list=await api('/api/accounts?limit=100') as {accounts:Account[]};
          if(!stopped) setAccounts(list.accounts);
        }
        seen=true;
        if (next.status==='AwaitingApproval'||next.status==='Pending') {
          timer=window.setTimeout(refresh,1500);
        }
      } catch {
        if(!stopped) setNotice('Could not load the payment request.');
      }
    }
    void refresh();
    return ()=>{stopped=true;window.clearTimeout(timer);};
  },[requestPath]);

  async function decide(decline:boolean){
    if (!payment || payment.status!=='AwaitingApproval' || submitting.current ||
       (!decline&&(!source||(payment.requiresPin&&!/^[0-9]{4}$/.test(pin))))) return;
    submitting.current=true;
    setBusy(true);
    setNotice('');
    try {
      const result=await api(requestPath+(decline?'/decline':'/authorize'),{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(decline?{}:{fromAccount:Number(source),...(payment.requiresPin?{pin}:{})}),
      }) as Payment;
      setPayment(result);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The bank could not record the decision.');
    } finally {
      submitting.current=false;
      setPin('');
      setBusy(false);
    }
  }

  const returnUrl=merchantReturn(payment?.returnUrl);

  return <main>
    <header><h1>Approve payment</h1></header>
    <section className="panel" aria-label="Payment details">
      {!payment&&!notice&&<p role="status">Loading payment…</p>}
      {payment&&<>
        <h2>{euros(payment.amount)}</h2>
        <p>Payee: {payment.payee}</p>
        <p role="status">{labels[payment.status]}</p>
        {payment.status==='AwaitingApproval'&&<>
          <form onSubmit={event=>{event.preventDefault();void decide(false);}}>
            <label>From account
              <select value={source} onChange={event=>setSource(event.target.value)} required>
                <option value="">Choose account</option>
                {accounts.map(account=><option key={account.accountNumber} value={account.accountNumber}>
                  {account.name} · {euros(account.available)} available
                </option>)}
              </select>
            </label>
            {payment.requiresPin&&<label>Demo approval PIN
              <input type="password" value={pin} onChange={event=>setPin(event.target.value)}
                inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" required/>
            </label>}
            <div className="scenarios">
              <button type="submit" disabled={!source||busy||Boolean(payment.requiresPin&&!/^[0-9]{4}$/.test(pin))}>Approve {euros(payment.amount)}</button>
              <button type="button" className="secondary" disabled={busy} onClick={()=>void decide(true)}>Decline</button>
            </div>
          </form>
          {!accounts.length&&<p>No bank accounts are available for this sign-in.</p>}
        </>}
      </>}
      {notice&&<p role="alert" className="error">{notice}</p>}
      <p>{returnUrl&&payment
        ? <a href={returnUrl} rel="noreferrer">Return to {payment.payee}</a>
        : <a href="/">Back to Bank</a>}</p>
    </section>
  </main>;
}
