import {currentSubject,initializeAuth,login,logout,onSessionExpired} from '../auth';
import {forgetPaymentRoute,resolveBankRoute,type BankRoute} from './route';

export type EntryState =
  | {screen:'connecting'}
  | {screen:'login';route:BankRoute;error?:string;onLogin:()=>void}
  | {screen:'payment-missing'}
  | {screen:'payment';id:string}
  | {screen:'developer';signOut:()=>void}
  | {screen:'customer';simulation:boolean;subject:string;signOut:()=>void};

export function startSession(show:(state:EntryState)=>void){
  const route=resolveBankRoute(new URL(window.location.href),()=>sessionStorage);
  function showLogin(error?:string) {
    show({screen:'login',route,error,onLogin:()=>void login().catch(()=>showLogin('Could not reach sign-in. Try again.'))});
  }
  show({screen:'connecting'});
  onSessionExpired(()=>showLogin('Session expired. Sign in again.'));
  initializeAuth().then(authenticated=>{
    if(!authenticated){showLogin();return;}
    if(route.kind==='payment'){
      if(!route.id){show({screen:'payment-missing'});return;}
      forgetPaymentRoute(()=>sessionStorage);
      window.history.replaceState(null,'','/approve-payment?id='+encodeURIComponent(route.id));
      show({screen:'payment',id:route.id});
      return;
    }
    const signOut=()=>void logout();
    if(route.kind==='developer'){show({screen:'developer',signOut});return;}
    show({screen:'customer',simulation:route.kind==='simulation',subject:currentSubject(),signOut});
  }).catch(()=>showLogin('Could not reach sign-in. Try again.'));
}
