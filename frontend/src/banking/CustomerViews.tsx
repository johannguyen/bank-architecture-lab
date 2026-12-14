import {useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {money,parseCents} from '../format';

export type Section = 'overview'|'accounts'|'activity'|'lab';
export type Scenario = 'normal'|'late'|'reject'|'retry'|'duplicate'|'race';
export type TransferDetails = {amount:number;fromAccount:number;toAccount:number};
type Account = {id:string;name:string;bank:string;accountNumber:number;available:number;posted:number;reserved:number};
type Movement = TransferDetails & {id:string;state:string;createdAt:string;mode:string;restored:boolean};
type Posting = {transferId:string;kind:string;debit:string;credit:string;amount:number};
export type Dashboard = {accounts:Account[];transfers:Movement[];journal?:Posting[]};

type IconName='bank'|'home'|'wallet'|'activity'|'sliders'|'code'|'logout'|'send'|'next'|'incoming'|'outgoing'|'close'|'search';
const icons:Record<IconName,ReactNode>={
  bank:<><path d="M3 9h18L12 3 3 9Zm0 12h18M6 17v-5m6 5v-5m6 5v-5"/></>,
  home:<><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
  wallet:<><path d="M20 8V6a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h13a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a3 3 0 0 1-3-3V7"/><path d="M21 13h-4a2 2 0 0 0 0 4h4"/></>,
  activity:<><path d="M4 6h16M4 12h16M4 18h16"/><path d="M8 3v6m8 0v6m-7 0v6"/></>,
  sliders:<><path d="M5 4v7m0 4v5m7-16v11m0 4v1m7-16v3m0 4v9"/><circle cx="5" cy="13" r="2"/><circle cx="12" cy="17" r="2"/><circle cx="19" cy="9" r="2"/></>,
  code:<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18"/>,
  logout:<path d="M11 5H5v14h6m3-12 5 5-5 5m5-5H9"/>,
  send:<path d="m3 11 18-8-7 18-3-8-8-2Zm8 2 10-10"/>,
  next:<path d="M4 12h15m-6-6 6 6-6 6"/>,
  incoming:<path d="M18 6 6 18m0-8v8h8"/>,
  outgoing:<path d="M6 18 18 6m-8 0h8v8"/>,
  close:<path d="M6 6l12 12M6 18 18 6"/>,
  search:<><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></>,
};

export function BankIcon({name}:{name:IconName}){
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>;
}

const display = (n:number)=>String(n).replace(/(\d{4})(?=\d)/g,'$1 ');
const dateFormat = new Intl.DateTimeFormat('en-FI',{day:'numeric', month:'short',year:'numeric'});
const date = (timestamp:string) => {
  const value=new Date(timestamp);
  return Number.isNaN(value.valueOf())?'—':dateFormat.format(value);
};
const stateLabels:Record<string,string>={Pending:'Pending',Settled:'Settled',Rejected:'Rejected',
  Returned:'Returned',RestoredUnconfirmed:'Under review'};

export function AccountOverview({accounts,loading,current,select,openAccounts,full}:{
  accounts:Account[];loading:boolean;current?:Account;select:(n:number)=>void;openAccounts?:()=>void;full?:boolean
}){
  const shown=full?accounts:accounts.slice(0,4);
  return <section className="bank-account-layout" aria-label="Account balances">
    <article className="balance-card">
      <div className="balance-header"><span>{current?.name??'Account balance'}</span><BankIcon name="wallet"/></div>
      {current?<><div className="balance-label">Available balance</div><strong>{money(current.available)}</strong>
        <div className="balance-meta"><span>{display(current.accountNumber)}</span><span>EUR</span></div>
        {current.reserved>0&&<div className="balance-reserved">{money(current.reserved)} on hold</div>}</>:
        <p>{loading?'Loading balance…':'No accounts available'}</p>}
    </article>
    <div className="bank-surface account-list">
      <div className="bank-section-head"><h2>{full?'All accounts':'Your accounts'}</h2>
      {openAccounts&&<button type="button" className="bank-link" onClick={openAccounts}>View all <BankIcon name="next"/></button>}</div>
      {shown.length===0&&<p className="bank-empty">{loading?'Loading accounts…':'No accounts to show.'}</p>}
      {shown.map(account=><button type="button" className="account-row" key={account.id}
        aria-pressed={account.accountNumber===current?.accountNumber} onClick={()=>select(account.accountNumber)}>
        <span className="bank-tile-icon"><BankIcon name="wallet"/></span><span className="account-row-name">
          <strong>{account.name}</strong><small>Bank {account.bank} · •••• {String(account.accountNumber).slice(-4)}</small>
        </span><span className="account-row-balance">{money(account.available)}</span>
      </button>)}
    </div>
  </section>;
}

export function Activity({dashboard,preview=false,openAll}:{
  dashboard:Dashboard|null;preview?:boolean;openAll?:()=>void
}){
  const [query,search]=useState('');
  const [state,filter]=useState('');
  const q=query.trim().toLowerCase();
  const accounts=new Map(dashboard?.accounts.map(a=>[a.accountNumber,a.name]));
  const all=dashboard?.transfers??[];
  const items=preview?all.slice(0,5):all.filter(t=>
    (!state||t.state===state)&&(!q||[t.id,t.toAccount,t.fromAccount,accounts.get(t.toAccount),accounts.get(t.fromAccount)]
      .some(x=>String(x??'').toLowerCase().includes(q))));
  return <section className="bank-surface activity-panel" aria-label={preview?'Recent activity':'Transfers'}>
    <div className="bank-section-head"><h2>{preview?'Recent activity':'Transfers'}</h2>
      {openAll&&<button type="button" className="bank-link" onClick={openAll}>View activity <BankIcon name="next"/></button>}
    </div>
    {!preview&&<div className="activity-filters"><label><span>Search transfers</span><input type="search" value={query} onChange={event=>search(event.target.value)} placeholder="Account or reference"/></label>
      <label><span>Status</span><select value={state} onChange={event=>filter(event.target.value)}>
        <option value="">All statuses</option>{Object.entries(stateLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select></label></div>}
    {!items.length&&<p className="bank-empty">{!dashboard?'Loading activity…':state||q?'No transfers match.':'No transfers yet.'}</p>}
    {items.length>0&&<ul className="bank-activity-list">{items.map(t=>{
      const from=accounts.get(t.fromAccount), to=accounts.get(t.toAccount);
      const direction=from&&to?'internal':from?'outgoing':'incoming';
      const title=direction==='internal'?to:direction==='incoming'?(from??display(t.fromAccount)):(to??display(t.toAccount));
      return <li key={t.id} className="bank-transaction">
        <span className={'bank-tile-icon '+direction}><BankIcon name={direction==='incoming'?'incoming':'outgoing'}/></span>
        <span className="transaction-information"><strong>{title}</strong><small>{date(t.createdAt)} · {t.id.slice(0,8)}</small></span>
        <span className={'transaction-status '+t.state}>{stateLabels[t.state]??t.state}</span>
        <strong className={'transaction-amount '+direction}>{direction==='incoming'?'+':direction==='outgoing'?'−':''}{money(t.amount)}</strong>
      </li>;
    })}</ul>}
  </section>;
}

export function SendDialog({accounts,source,disabled,busy,error,retry,close,submit}:{
  accounts:Account[];source?:number;disabled:boolean;busy:boolean;error:string;
  retry?:TransferDetails;close:()=>void;submit:(value:TransferDetails)=>Promise<void>;
}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [from,setFrom]=useState(String(retry?.fromAccount??source??''));
  const [to,setTo]=useState(retry?String(retry.toAccount):'');
  const [amount,setAmount]=useState(retry?(retry.amount/100).toFixed(2):'');
  const [review,setReview]=useState<TransferDetails|null>(null);
  const [validation,setValidation]=useState('');
  useEffect(()=>{
    const element=dialog.current;
    element?.showModal();
    return ()=>{element?.close();};
  },[]);
  const owned=accounts.find(a=>a.accountNumber===Number(from));
  function handleReview(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const destination=to.replace(/\s/g,'');
    const cents=parseCents(amount.replace(',','.'));
    if(!owned||!/^\d+$/.test(destination)||!Number.isSafeInteger(Number(destination))||Number(destination)<1
      ||Number(destination)===owned.accountNumber||!cents){
      setValidation('Enter a different recipient account and an amount greater than €0.');
      return;
    }
    setValidation('');
    setReview({fromAccount:owned.accountNumber,toAccount:Number(destination),amount:cents});
  }
  return <dialog ref={dialog} className="bank-dialog" aria-labelledby="send-heading"
    onCancel={event=>{event.preventDefault();close();}}>
    <div className="bank-section-head"><h2 id="send-heading">{review?'Review transfer':'New transfer'}</h2>
      <button type="button" className="bank-icon-button" aria-label="Close" disabled={busy} onClick={close}><BankIcon name="close"/></button>
    </div>
    {review?<div className="transfer-review">
      <dl><div><dt>From</dt><dd>{owned?.name}</dd></div><div><dt>Recipient</dt><dd>{display(review.toAccount)}</dd></div>
        <div><dt>Amount</dt><dd>{money(review.amount)}</dd></div></dl>
      {error&&<p role="alert" className="bank-alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="bank-secondary" disabled={busy} onClick={()=>setReview(null)}>Back</button>
        <button type="button" className="bank-primary" disabled={disabled} onClick={()=>void submit(review)}>{busy?'Sending…':'Send transfer'}</button>
      </div>
    </div>:<form className="send-fields" onSubmit={handleReview}>
      <label>From account<select required value={from} onChange={event=>setFrom(event.target.value)}>
        {accounts.map(a=><option value={a.accountNumber} key={a.id}>{a.name} · {money(a.available)}</option>)}
      </select></label>
      <label>Recipient account number<input type="text" inputMode="numeric" autoComplete="off" required
        value={to} onChange={event=>setTo(event.target.value)}/></label>
      <label>Amount (EUR)<input type="text" inputMode="decimal" autoComplete="off" required
        value={amount} onChange={event=>setAmount(event.target.value)}/></label>
      {validation&&<p role="alert" className="bank-alert">{validation}</p>}
      <button className="bank-primary" disabled={disabled}>Review transfer</button>
    </form>}
  </dialog>;
}
