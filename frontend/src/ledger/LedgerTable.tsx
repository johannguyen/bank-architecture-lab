import React from "react";
import {money} from "../format";
import type {Dashboard} from "../banking/CustomerViews";

export function LedgerTable({dash}:{dash:Dashboard}) {
  return (
    <section className="panel"><h2>Double-entry journal</h2>
      {dash.journal?.length?<div className="scroll"><table><thead><tr><th>Reference</th><th>Posting</th><th>Debit</th><th>Credit</th><th>Amount</th></tr></thead>
      <tbody>{dash.journal.map(j=><tr key={j.transferId+j.kind}><td>{j.transferId.slice(0,8)}</td><td>{j.kind}</td><td>{j.debit}</td><td>{j.credit}</td><td>{money(j.amount)}</td></tr>)}</tbody></table></div>:<p>No postings yet.</p>}
    </section>
  );
}
