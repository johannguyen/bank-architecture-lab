import {BankIcon} from '../banking/BankIcon';
import {BankShell} from '../banking/BankShell';
import {usePortalController} from './portal-controller';
import {RegistrationForm} from './RegistrationForm';
import {ConfirmActionForm} from './ConfirmActionForm';
import {CredentialPanel} from './CredentialPanel';
import {ApplicationsPanel} from './ApplicationsPanel';
import './portal.css';

export function DeveloperPortal({signOut}:{signOut:()=>void}){
  const model=usePortalController(signOut);
  const {profile,operatorView,issue,notice,confirm,secret,loading,refresh,exit,switchView}=model;
  return <BankShell navLabel="Developer navigation" portal contentClass="developer-portal"
    signOut={exit}
    navigation={<>
      {(!profile||profile.developer||!profile.operator)&&<button type="button" aria-current={!operatorView?'page':undefined}
        onClick={()=>switchView('developer')}><BankIcon name="code"/>Applications</button>}
      {profile?.operator&&<button type="button" aria-current={operatorView?'page':undefined}
        onClick={()=>switchView('operator')}><BankIcon name="activity"/>Review queue</button>}
    </>}>
    <header className="bank-page-header portal-heading"><h1>Developer portal</h1>
      <div className="portal-identity"><span className="portal-status">Sandbox</span>
        {profile&&<span className="portal-user">{profile.username}</span>}</div>
    </header>
    {issue && !confirm && <div role="alert" className="portal-error">{issue}</div>}
    {notice && <div role="status" className="portal-notice">{notice}</div>}
    {!profile ? <section className="bank-surface portal-panel">
      {loading ? <p role="status">Loading developer access…</p> : <button type="button" className="bank-secondary" onClick={refresh}>Retry</button>}
    </section> : !profile.developer && !profile.operator ? <section className="bank-surface portal-panel"><h2>Access required</h2><p>Your Bank identity does not have developer or operator access.</p></section> : <>

      {!operatorView && profile.developer && <RegistrationForm form={model.form} edit={model.edit} pending={model.pending} save={model.save}/>}
      {confirm && <ConfirmActionForm confirm={confirm} confirmationRef={model.confirmationRef} issue={issue}
        reason={model.reason} setReason={model.setReason} pending={model.pending} execute={model.execute} closeConfirm={model.closeConfirm}/>}
      {secret && !operatorView && <CredentialPanel secret={secret} secretRef={model.secretRef} copied={model.copied}
        hideCredentials={model.hideCredentials} copyCredentials={model.copyCredentials}/>}
      <ApplicationsPanel developer={profile.developer} operatorView={operatorView} visible={model.visible}
        waiting={model.waiting} loading={loading} pending={model.pending} refresh={refresh} ask={model.ask}/>
    </>}
  </BankShell>;
}
