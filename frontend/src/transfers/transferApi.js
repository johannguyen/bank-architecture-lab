import {api} from '../api';
export function sendTransfer(payload,key,loseReply=false){
  return api('/api/transfers',{method:'POST',
    headers:{'Content-Type':'application/json','Idempotency-Key':key,...(loseReply?{'X-Lab-Fault':'lose-reply'}:{})},
    body:JSON.stringify(payload)});
}
