import React,{useState} from 'react';
import {parseCents} from '../format';

export function AccountForm({create,offline,busy}:{create:(value:{name:string;startingAmount:number;bank:string})=>Promise<boolean>;offline:boolean;busy:boolean}){
  const [name,setName]=useState(''), [starting,setStarting]=useState('250.00'), [bank,setBank]=useState('A');
  const [error,setError]=useState('');
  async function submit(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();
    const startingAmount=parseCents(starting);
    if(startingAmount===null){setError('Enter an opening balance between €0 and €1,000,000.');return;}
    setError('');
    if(await create({name,startingAmount,bank}))setName('');
  }
  return <section className="panel"><h2>Add demo account</h2>
    <form onSubmit={submit}>
      <label>Name <input value={name} onChange={e=>setName(e.target.value)} maxLength={80} required/></label>
      <label>Opening balance (EUR)<input value={starting} onChange={e=>setStarting(e.target.value)} inputMode="decimal" required/></label>
      <label>Bank<select value={bank} onChange={e=>setBank(e.target.value)}><option>A</option><option>B</option></select></label>
      <button disabled={offline||busy}>Create account</button>
    </form>
    {error&&<p role="alert" className="error">{error}</p>}
  </section>;
}
