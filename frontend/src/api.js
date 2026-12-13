export async function api(url, options){
  const res=await fetch(url,options);
  const data=await res.json().catch(()=>({}));
  if(!res.ok){
    const err=new Error(data.error||data.detail||'Could not reach the banking API.');
    err.definite=[400,409].includes(res.status);
    throw err;
  }
  return data;
}
