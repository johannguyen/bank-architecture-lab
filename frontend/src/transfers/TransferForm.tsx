import React,{useState} from 'react';
import {parseCents} from '../format';
import type {Scenario,TransferDetails} from '../banking/CustomerViews';

const scenarios: [Scenario,string][]=[
  ['normal','Send normally'],
  ['reject','Simulate rejection'],
  ['late','Simulate late settlement'],
  ['retry','Simulate lost response + retry'],
  ['duplicate','Simulate duplicate submission'],
  ['race','Simulate competing transfers']
];
export function TransferForm({accounts,run,offline,busy}:{accounts:{id:string;name:string;accountNumber:number}[];run:(details:TransferDetails,scenario:Scenario)=>Promise<boolean>;offline:boolean;busy:boolean}){
  const [from,setFrom]=useState(''), [to,setTo]=useState('200000000001'), [amount,setAmount]=useState('100.00');
  const [error,setError]=useState('');
  function trigger(scenario:Scenario){
    const cents=parseCents(amount);
    const source=from || String(accounts[0]?.accountNumber??'');
    if(!cents||!source||!/^\d+$/.test(to)||source===to||!Number.isSafeInteger(Number(to))){setError('Choose two different accounts and enter a positive amount.');return;}
    setError('');
    run({amount:cents,fromAccount:Number(source),toAccount:Number(to)},scenario);
  }
  return <section className="panel"><h2>Transfer scenarios</h2>
    <form onSubmit={e=>{e.preventDefault();trigger('normal');}}>
      <label>From<select value={from || String(accounts[0]?.accountNumber??'')} onChange={e=>setFrom(e.target.value)}>
        {accounts.map(a=><option key={a.id} value={a.accountNumber}>{a.name} · {a.accountNumber}</option>)}</select></label>
      <label>To account number<input type="text" inputMode="numeric" list="owned-accounts" value={to} onChange={e=>setTo(e.target.value)} required/>
        <datalist id="owned-accounts">{accounts.map(a=><option key={a.id} value={a.accountNumber}>{a.name}</option>)}</datalist></label>
      <label>Amount (EUR)<input value={amount} onChange={e=>setAmount(e.target.value)} inputMode="decimal" required/></label>
      <div className="scenarios">
        {scenarios.map(([code,label])=><button type={code==='normal'?'submit':'button'}
          key={code} disabled={offline||busy||!accounts.length}
          className={code==='normal'?'':'secondary'}
          onClick={code==='normal'?undefined:()=>trigger(code)}>{label}</button>)}
      </div>
    </form>
    {error&&<p role="alert" className="error">{error}</p>}
  </section>;
}
