import {api} from '../api';
import type {Dashboard} from './CustomerViews';

export type NewAccount = {name:string;startingAmount:number;bank:string};
export type CreatedAccount = {name:string;accountNumber:number};

export const readDashboard=(simulation:boolean):Promise<Dashboard>=>api(simulation?'/api/admin/simulation':'/api/dashboard');
export const addAccount=(data:NewAccount):Promise<CreatedAccount>=>api('/api/accounts',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),
});
export const returnTransfer=(id:string):Promise<unknown>=>api(`/api/transfers/${id}/return`,{method:'POST'});
