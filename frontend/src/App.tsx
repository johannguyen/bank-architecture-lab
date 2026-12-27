import {AccountForm} from './accounts/AccountForm';
import {TransferForm} from './transfers/TransferForm';
import {LedgerTable} from './ledger/LedgerTable';
import {TransferTable} from './transfers/TransferTable';
import {Activity,AccountOverview,SendDialog} from './banking/CustomerViews';
import {BankIcon} from './banking/BankIcon';
import {BankShell} from './banking/BankShell';

import {useCustomerController} from './banking/customer-controller';

const navigation = [
  ['overview','Overview','home'],
  ['accounts','Accounts','wallet'],
  ['activity','Activity','activity'],
  ['lab','Simulation','sliders'],
] as const;
export function App({subject,signOut,simulation=false}:{subject:string;signOut:()=>void;simulation?:boolean}){
  const {view,go,account,accounts,dash,openTransfer,offline,busy,denied,sendOpen,action,failed,setSelected,create,run,sendReturn,retry,closeTransfer,submitTransfer}=useCustomerController(subject,simulation);
  return <BankShell navLabel={simulation?"Simulation navigation":"Bank navigation"} signOut={signOut}
    navigation={<>
      {!simulation&&navigation.filter(([id])=>id!=='lab').map(([id,label,icon])=><button type="button" key={id}
        aria-current={view===id?'page':undefined} onClick={()=>go(id)}>
        <BankIcon name={icon}/><span>{label}</span>
      </button>)}
      {simulation&&<a href="/" className="bank-back-link"><BankIcon name="home"/>Back to Bank</a>}
    </>}>
      <header className="bank-page-header">
        <h1>{navigation.find(([id])=>id===view)?.[1]}</h1>
        {view!=='lab'&&<button type="button" className="bank-primary" disabled={offline||!accounts.length} onClick={openTransfer}>
          <BankIcon name="send"/>New transfer</button>}
      </header>
      {offline&&!denied&&<div role="alert" className="bank-alert">Connection lost. Balances may be out of date.</div>}
      {action&&!sendOpen&&<div role="status" className="bank-alert bank-success">{action}</div>}
      {failed&&!sendOpen&&<div role="alert" className="bank-alert">{failed}</div>}
      {view==='overview'&&<>
        <AccountOverview accounts={accounts} loading={!dash&&!offline} current={account}
          select={(number)=>setSelected(number)} openAccounts={()=>go('accounts')}/>
        <Activity dashboard={dash} preview openAll={()=>go('activity')}/>
      </>}
      {view==='accounts'&&<>
        <AccountOverview accounts={accounts} loading={!dash&&!offline} current={account}
          select={number=>setSelected(number)} full/>
      </>}
      {view==='activity'&&<Activity dashboard={dash}/>}
      {view==='lab'&&denied&&<div className="bank-surface bank-empty">You don’t have access to this page.</div>}
      {view==='lab'&&!denied&&!dash&&!offline&&<p role="status">Checking access…</p>}
      {view==='lab'&&!denied&&dash&&<div className="bank-simulation">
        <AccountForm {...{create,offline,busy}}/>
        <TransferForm accounts={accounts} {...{run,offline,busy}}/>
        <TransferTable {...{dash,offline,sendReturn}}/>
        <LedgerTable dash={dash}/>
      </div>}
      {sendOpen&&<SendDialog accounts={accounts} source={account?.accountNumber} disabled={offline||busy}
        busy={busy} error={failed} retry={retry}
        close={closeTransfer}
        submit={submitTransfer}/>}
  </BankShell>;
}
