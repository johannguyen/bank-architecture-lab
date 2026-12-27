import React,{useEffect,useRef,useState} from 'react';
import {api} from './api';

import {canApprove,euros,labels,merchantReturn,type Account,type Payment} from './hosted-payment/presentation';
import {ApprovalForm} from './hosted-payment/ApprovalForm';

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
       (!decline&&!canApprove(source,payment.requiresPin,pin))) return;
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
        {payment.status==='AwaitingApproval'&&<ApprovalForm
          accounts={accounts} amount={payment.amount} requiresPin={payment.requiresPin}
          source={source} pin={pin} busy={busy} setSource={setSource} setPin={setPin}
          approve={()=>void decide(false)} decline={()=>void decide(true)}
        />}
      </>}
      {notice&&<p role="alert" className="error">{notice}</p>}
      <p>{returnUrl&&payment
        ? <a href={returnUrl} rel="noreferrer">Return to {payment.payee}</a>
        : <a href="/">Back to Bank</a>}</p>
    </section>
  </main>;
}
