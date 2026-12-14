import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';

const probe=port=>fetch('http://127.0.0.1:'+port+'/health/ready',{signal:AbortSignal.timeout(4000)});
const compose=(...args)=>execFileSync('docker',['compose',...args],{stdio:'inherit'});
for (const [service,pinned,survivor] of [['bank',8082,'rust'],['bank-rust',8083,'dotnet']]){
  try {
    compose('stop',service);
    assert([502,504].includes((await probe(pinned)).status),'Pinned endpoint must not fall over');
    for(let n=0;n<3;n++){
      const res=await probe(8081);
      assert.equal(res.status,200);
      assert.equal(res.headers.get('x-bank-engine'),survivor);
    }
  } finally { compose('start',service); }
  let ready=false;
  for(let n=0;n<45;n++){
    try { if((await probe(pinned)).status===200){ready=true;break;} }catch{}
    await sleep(1000);
  }
  assert(ready,'Restarted backend did not become ready');

  // Do not stop the next API until the compare pool sees both as healthy
  // again. The reverse proxy temporarily marks a failed upstream down.
  const seen=new Set();
  for(let n=0;n<60 && seen.size<2;n++){
    try {
      const result=await probe(8081);
      const engine=result.headers.get('x-bank-engine');
      if(result.ok && engine) seen.add(engine);
    } catch {}
    if(seen.size<2) await sleep(250);
  }
  assert.deepEqual([...seen].sort(),['dotnet','rust']);
}
console.log('PASS: compare endpoint fails over when either API stops; pinned endpoints do not.');
