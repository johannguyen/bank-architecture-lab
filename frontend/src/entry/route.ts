const paymentKey='bank-oidc-return-payment';
export const validPaymentId=(value:string|null):value is string =>
  value!==null&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

export type BankRoute={kind:'payment';id:string|null}|{kind:'developer'|'simulation'|'customer'};
type PaymentStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;

export function resolveBankRoute(initialUrl:URL,storage:()=>PaymentStorage):BankRoute {
  const isDeveloper=/^\/developers\/?$/.test(initialUrl.pathname);
  const isSimulation=/^\/admin\/simulation\/?$/.test(initialUrl.pathname);
  const isPaymentPath=initialUrl.pathname==='/approve-payment';
  const oauthResult=initialUrl.searchParams.has('code')||
    new URLSearchParams(initialUrl.hash.slice(1)).has('code');
  let paymentId:string|null=isPaymentPath?initialUrl.searchParams.get('id'):null;
  try {
    if(isPaymentPath&&validPaymentId(paymentId)) storage().setItem(paymentKey,paymentId);
    else if(oauthResult&&!isDeveloper) paymentId=storage().getItem(paymentKey);
    else storage().removeItem(paymentKey);
  } catch { /* Without session storage a fresh approval link may be needed after login. */ }
  if(isPaymentPath||validPaymentId(paymentId)) return {kind:'payment',id:validPaymentId(paymentId)?paymentId:null};
  return {kind:isDeveloper?'developer':isSimulation?'simulation':'customer'};
}

export function forgetPaymentRoute(storage:()=>PaymentStorage) {
  try {storage().removeItem(paymentKey);} catch { /* In-memory route still works. */ }
}
