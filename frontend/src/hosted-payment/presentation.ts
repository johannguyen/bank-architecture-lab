type Status='AwaitingApproval'|'Pending'|'Settled'|'Rejected'|'Expired'|'Returned';
export type Payment={id:string; amount:number; currency:'EUR'; status:Status; payee:string; returnUrl?:string; requiresPin?:boolean};
export type Account={accountNumber:number;available:number;name:string};

export const labels:Record<Status,string>={
  AwaitingApproval:'Awaiting your approval',
  Pending:'Approved. Waiting for settlement.',
  Settled:'Payment complete',
  Rejected:'Payment declined or rejected',
  Expired:'Payment request expired',
  Returned:'Payment returned',
};
export const euros=(cents:number)=>new Intl.NumberFormat(undefined,{style:'currency',currency:'EUR'}).format(cents/100);

// The only destination is the Bank's vetted, persisted return URL, never a request parameter.
export function merchantReturn(candidate?:string):string|null {
  if (!candidate) return null;
  try {
    const target=new URL(candidate);
    if(target.username||target.password||target.hash) return null;
    const loopback=target.hostname==='localhost'||target.hostname==='127.0.0.1';
    return target.protocol==='https:'||(target.protocol==='http:'&&loopback) ? candidate : null;
  } catch { return null; }
}

export function canApprove(source:string, requiresPin:boolean|undefined, pin:string):boolean {
  return Boolean(source) && (!requiresPin || /^[0-9]{4}$/.test(pin));
}
