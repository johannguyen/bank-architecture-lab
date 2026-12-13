import React,{useState} from 'react';
import {parseCents} from '../format';

const scenarios=[
  ['normal','Send normally'],
  ['reject','Simulate rejection'],
  ['late','Simulate late settlement'],
  ['retry','Simulate lost response + retry'],
  ['duplicate','Simulate duplicate submission'],
  ['race','Simulate competing transfers']
];
export function TransferForm({accounts,run,offline,busy}){
  const [from,setFrom]=useState('100000000001'), [to,setTo]=useState('200000000001'), [amount,setAmount]=useState('100.00');
  const [error,setError]=useState('');
  function trigger(scenario){
    const cents=parseCents(amount);
    if(!cents||!from||!to||from===to){setError('Choose two different accounts and enter a positive amount.');return;}
    setError('');
    run({amount:cents,fromAccount:Number(from),toAccount:Number(to)},scenario);
  }
  return <section className="panel"><h2>Transfer between test accounts</h2>
    <form onSubmit={e=>{e.preventDefault();trigger('normal');}}>
      <label>From<select value={from} onChange={e=>setFrom(e.target.value)}>
        {accounts.map(a=><option key={a.id} value={a.accountNumber}>{a.name} · {a.accountNumber}</option>)}</select></label>
      <label>To<select value={to} onChange={e=>setTo(e.target.value)}>
        {accounts.map(a=><option key={a.id} value={a.accountNumber}>{a.name} · {a.accountNumber}</option>)}</select></label>
      <label>Amount (EUR)<input value={amount} onChange={e=>setAmount(e.target.value)} inputMode="decimal" required/></label>
      <div className="scenarios">
        {scenarios.map(([code,label])=><button type={code==='normal'?'submit':'button'}
          key={code} disabled={offline||busy||accounts.length<2}
          className={code==='normal'?'':'secondary'}
          onClick={code==='normal'?undefined:()=>trigger(code)}>{label}</button>)}
      </div>
    </form>
    <small>Competing transfers use two different request IDs. Both can succeed if there are enough funds. Returns are on the transfer rows.</small>
    {error&&<p role="alert" className="error">{error}</p>}
  </section>;
}
