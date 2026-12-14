import {bearer} from './auth';

export class BankError extends Error {
  constructor(message: string, public readonly definite: boolean) { super(message); }
}

export async function api(url: string, options: RequestInit = {}) {
  const token=await bearer();
  const headers=new Headers(options.headers);
  headers.set('Authorization',`Bearer ${token}`);
  const res=await fetch(url,{...options,headers,cache:'no-store'});
  const data=await res.json().catch(()=>({}));
  if(!res.ok){
    throw new BankError(
      data.error||data.detail||(res.status===401?'Session expired. Sign in again.':'Could not reach the banking API.'),
      [400,401,403,404,409].includes(res.status),
    );
  }
  return data;
}
