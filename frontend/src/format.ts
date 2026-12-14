const euro=new Intl.NumberFormat('en-FI',{style:'currency',currency:'EUR'});
export const money=(n:number)=>euro.format(n/100);

export function parseCents(input:string){
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(input.trim())) return null;
  const [whole,fraction='']=input.trim().split('.');
  const cents=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  return Number.isSafeInteger(cents)&&cents<=100000000 ? cents : null;
}
