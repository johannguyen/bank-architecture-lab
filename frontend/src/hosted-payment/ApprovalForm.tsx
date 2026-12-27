import {canApprove,euros,type Account} from './presentation';

type Props={
  accounts:Account[];
  amount:number;
  requiresPin?:boolean;
  source:string;
  pin:string;
  busy:boolean;
  setSource:(value:string)=>void;
  setPin:(value:string)=>void;
  approve:()=>void;
  decline:()=>void;
};

export function ApprovalForm({accounts,amount,requiresPin,source,pin,busy,setSource,setPin,approve,decline}:Props) {
  return <>
    <form onSubmit={event=>{event.preventDefault();approve();}}>
      <label>From account
        <select value={source} onChange={event=>setSource(event.target.value)} required>
          <option value="">Choose account</option>
          {accounts.map(account=><option key={account.accountNumber} value={account.accountNumber}>
            {account.name} · {euros(account.available)} available
          </option>)}
        </select>
      </label>
      {requiresPin&&<label>Demo approval PIN
        <input type="password" value={pin} onChange={event=>setPin(event.target.value)}
          inputMode="numeric" autoComplete="off" maxLength={4} pattern="[0-9]{4}" required/>
      </label>}
      <div className="scenarios">
        <button type="submit" disabled={busy||!canApprove(source,requiresPin,pin)}>Approve {euros(amount)}</button>
        <button type="button" className="secondary" disabled={busy} onClick={()=>decline()}>Decline</button>
      </div>
    </form>
    {!accounts.length&&<p>No bank accounts are available for this sign-in.</p>}
  </>;
}
