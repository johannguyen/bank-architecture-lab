import {execFileSync} from 'node:child_process';
import {chmodSync, constants, lstatSync, mkdirSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const [clientId,payee,returnUri,...flags]=process.argv.slice(2);
const allowLocal=flags.includes('--allow-loopback-http');
const payout=flags.includes('--allow-payout');
if (!clientId || !/^[a-z][a-z0-9-]{1,39}-checkout$/.test(clientId) ||
    !payee || !/^\d{12}$/.test(payee) || !returnUri ||
    flags.some(flag=>!['--allow-loopback-http','--allow-payout'].includes(flag))) {
  throw Error('Usage: node --env-file=.env scripts/register-merchant.mts <client-id-ending-in-checkout> <12-digit-bank-account> <exact-return-url> [--allow-loopback-http] [--allow-payout]');
}
const callback=new URL(returnUri);
if (callback.username || callback.password || callback.hash || callback.search || callback.href!==returnUri ||
    (callback.protocol!=='https:' && !(allowLocal && callback.protocol==='http:' &&
      ['localhost','127.0.0.1'].includes(callback.hostname) && callback.port))) {
  throw Error('Register an exact HTTPS callback, or an explicit loopback HTTP callback for this demo only.');
}
const keycloakPort=Number(process.env.BANK_KEYCLOAK_PORT ?? 8191);
const gatewayPort=Number(process.env.BANK_COMPARE_PORT ?? 8081);
if (![keycloakPort,gatewayPort].every(v=>Number.isInteger(v)&&v>0&&v<=65535)) throw Error('Invalid local Bank port.');
const origin='http://localhost:'+keycloakPort;
const realm='banking-lab';
const roles=['intents:create','intents:read','intents:refund',...(payout?['intents:payout']:[])];
const repository=fileURLToPath(new URL('../',import.meta.url));
const password=process.env.BANK_KEYCLOAK_ADMIN_PASSWORD;
if(!password) throw Error('Start Bank Lab and load its own .env with --env-file=.env.');
const auth=await fetch(origin+'/realms/master/protocol/openid-connect/token',{
  method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
  body:new URLSearchParams({client_id:'admin-cli',grant_type:'password',username:'bank-lab-admin',password}),
});
if(!auth.ok) throw Error('The local Bank identity administrator rejected the Bank .env credentials.');
const {access_token: token}=await auth.json();
if(typeof token!=='string') throw Error('The local identity administrator returned no access token.');

async function admin<T>(path:string,method='GET',body?:unknown):Promise<T>{
  const r=await fetch(origin+'/admin/realms/'+realm+'/'+path,{
    method, redirect:'error', signal:AbortSignal.timeout(8000),
    headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  // Do not surface response bodies: admin service errors can contain private information.
  if(!r.ok) throw Error(`Bank identity registration failed at ${method} ${path.split('?')[0]} (HTTP ${r.status}).`);
  if(!r.headers.get('content-type')?.includes('application/json')) return undefined as T;
  return r.json();
}
type Client={id:string;clientId:string;publicClient?:boolean;serviceAccountsEnabled?:boolean;standardFlowEnabled?:boolean;directAccessGrantsEnabled?:boolean;implicitFlowEnabled?:boolean;fullScopeAllowed?:boolean;enabled?:boolean};
type Role={id:string;name:string};
const clients = async (id:string) => (await admin<Client[]>('clients?clientId='+encodeURIComponent(id))).find(c=>c.clientId===id);
const resource=await clients('bank-api');
if(!resource) throw Error('The local banking-lab realm has no Bank API resource.');
const wanted=await Promise.all(roles.map(role=>admin<Role>('clients/'+resource.id+'/roles/'+encodeURIComponent(role))));
let client=await clients(clientId);
if(client && (!client.enabled || client.publicClient || !client.serviceAccountsEnabled ||
    client.standardFlowEnabled || client.directAccessGrantsEnabled || client.implicitFlowEnabled || client.fullScopeAllowed)) {
  throw Error('Existing client is not a restricted confidential service account; its settings were not changed.');
}
if(client) {
  const identity=await admin<{id:string}>('clients/'+client.id+'/service-account-user');
  const current=await admin<Role[]>('users/'+identity.id+'/role-mappings/clients/'+resource.id);
  if(current.some(r=>!roles.includes(r.name))) throw Error('Existing client has wider Bank permissions; register with matching settings or choose a separate client ID.');
}

// The Bank ledger binding is installed first, and verified on replays. A failed
// identity step leaves an inert merchant registration, not a credential.
const sqlText=(s:string)=>"N'"+s.replaceAll("'","''")+"'";
const sql=`SET NOCOUNT ON; EXEC dbo.RegisterPaymentMerchant @clientId=${sqlText(clientId)},
 @payeeAccount=${payee}, @returnUrl=${sqlText(returnUri)}, @allowPayout=${payout?1:0}, @allowLoopbackHttp=${allowLocal?1:0};`;
execFileSync('docker',['compose','exec','-T','sql','sh','-c',
  'exec /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -C -I -b -d BankLab -Q "$1"',
  'register-merchant',sql],{cwd:repository,stdio:['ignore','ignore','inherit'],timeout:15000});

if(!client){
  await admin('clients','POST',{
    clientId,protocol:'openid-connect',clientAuthenticatorType:'client-secret',enabled:true,publicClient:false,
    standardFlowEnabled:false,directAccessGrantsEnabled:false,implicitFlowEnabled:false,
    serviceAccountsEnabled:true,fullScopeAllowed:false,
    protocolMappers:[{name:'bank API audience',protocol:'openid-connect',protocolMapper:'oidc-audience-mapper',
      config:{'included.client.audience':'bank-api','access.token.claim':'true','id.token.claim':'false'}}],
  });
  client=await clients(clientId);
  if(!client) throw Error('The merchant client could not be verified after creation.');
}
const identity=await admin<{id:string}>('clients/'+client.id+'/service-account-user');
for(const path of ['clients/'+client.id+'/scope-mappings/clients/'+resource.id,
                    'users/'+identity.id+'/role-mappings/clients/'+resource.id]){
  const current=await admin<Role[]>(path);
  const missing=wanted.filter(role=>!current.some(c=>c.id===role.id));
  if(missing.length) await admin(path,'POST',missing);
}
const secret=(await admin<{value:string}>('clients/'+client.id+'/client-secret')).value;
if(!/^[A-Za-z0-9_-]{20,}$/.test(secret)) throw Error('Unexpected credential format; no environment file was written.');
const check=await fetch(origin+'/realms/'+realm+'/protocol/openid-connect/token',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
  body:new URLSearchParams({client_id:clientId,client_secret:secret,grant_type:'client_credentials'}),
});
if(!check.ok) throw Error('The merchant client could not obtain a token.');
const access=(await check.json()).access_token;
const claims=JSON.parse(Buffer.from(access.split('.')[1],'base64url').toString('utf8'));
if(claims.azp!==clientId || ![claims.aud].flat().includes('bank-api') ||
   JSON.stringify((claims.resource_access?.['bank-api']?.roles ?? []).sort())!==JSON.stringify([...roles].sort())){
  throw Error('Merchant token did not have the expected identity, audience, and exact Bank roles.');
}
const dir=new URL('../.merchant-credentials/',import.meta.url);
mkdirSync(dir,{recursive:true,mode:0o700});
if(!lstatSync(dir).isDirectory()) throw Error('Merchant credential directory must not be a symlink.');
chmodSync(dir,0o700);
const file=new URL(clientId+'.env',dir);
const config=[
  '# Copy these values into the merchant backend environment only. Do not commit this file.',
  'BANK_API_URL=http://host.docker.internal:'+gatewayPort,
  'BANK_TOKEN_ENDPOINT=http://host.docker.internal:'+keycloakPort+'/realms/'+realm+'/protocol/openid-connect/token',
  'BANK_APPROVAL_ORIGIN=http://localhost:'+gatewayPort,
  'BANK_MERCHANT_CLIENT_ID='+clientId,
  'BANK_MERCHANT_CLIENT_SECRET='+secret,
  'BOOKING_BANK_RETURN_URL='+returnUri,
  'BANK_ALLOW_INSECURE_HTTP=true',
].join('\n')+'\n';
writeFileSync(file,config,{mode:0o600,flag:constants.O_WRONLY|constants.O_CREAT|constants.O_TRUNC|constants.O_NOFOLLOW});
chmodSync(file,0o600);
console.log('Merchant verified. Private connection details: .merchant-credentials/'+clientId+'.env');
const allowed=(process.env.BANK_MERCHANT_CLIENT_IDS ?? 'booking-checkout,webshop-checkout').split(',').map(s=>s.trim());
if(!allowed.includes(clientId)) console.log('Add this merchant to BANK_MERCHANT_CLIENT_IDS in Bank .env and recreate the Bank APIs before use.');
