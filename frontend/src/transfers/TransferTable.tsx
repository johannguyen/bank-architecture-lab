import React from "react";
import {money} from "../format";
import type {Dashboard} from "../banking/CustomerViews";

const caption:Record<string,string>={Pending:'Pending',Settled:'Settled',Rejected:'Rejected',Returned:'Returned',RestoredUnconfirmed:'Unconfirmed · funds restored'};

export function TransferTable({dash,offline,sendReturn}:{dash:Dashboard|null;offline:boolean;sendReturn:(id:string)=>Promise<boolean>}) {
  return (
    <section className="panel"><h2>Transfers</h2>
      {dash?.transfers.length?<div className="scroll"><table><thead><tr><th>Reference</th><th>Route</th><th>Amount</th><th>Scenario</th><th>Interbank state</th><th>Action</th></tr></thead>
      <tbody>{dash.transfers.map(t=><tr key={t.id}><td title={t.id}>{t.id.slice(0,8)}</td><td>{t.fromAccount} → {t.toAccount}</td><td>{money(t.amount)}</td><td>{t.mode}</td>
        <td><span className="pill">{caption[t.state]??t.state}</span>{t.restored&&t.state==='Settled'&&<small>Late settlement booked to review account</small>}</td>
        <td>{t.state==='Settled'&&dash.accounts.some(a=>a.accountNumber===t.fromAccount)&&<button type="button" className="secondary" disabled={offline} onClick={()=>sendReturn(t.id)}>Simulate return</button>}</td></tr>)}</tbody></table></div>:<p>No transfers yet.</p>}
    </section>
  );
}
