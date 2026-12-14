import {api} from '../api';
export function sendTransfer(payload:{amount:number;fromAccount:number;toAccount:number;mode:string},key:string,loseReply=false):Promise<{id:string;replayed?:boolean}>{
  return api('/api/transfers',{method:'POST',
    headers:{'Content-Type':'application/json','Idempotency-Key':key,...(loseReply?{'X-Lab-Fault':'lose-reply'}:{})},
    body:JSON.stringify(payload)});
}
