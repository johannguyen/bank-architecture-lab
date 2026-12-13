import React from 'react';
import {money} from '../format';
export function AccountCards({dash}){
  return <section className="cards" aria-label="Accounts">
    {(dash?.accounts??[]).map(a=><article key={a.id}><span>{a.name} · Bank {a.bank}</span>
      <code className="account-number">{a.accountNumber}</code>
      <strong>{money(a.available)}</strong><small>Available · {money(a.reserved)} reserved · {money(a.posted)} posted</small>
    </article>)}
    {!dash&&<p>Loading accounts…</p>}
  </section>;
}
