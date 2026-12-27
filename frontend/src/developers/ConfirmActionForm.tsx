import type {Confirmation,PortalModel} from './portal-controller';

type Props=Pick<PortalModel,'confirmationRef'|'issue'|'reason'|'setReason'|'pending'|'execute'|'closeConfirm'>&{confirm:Confirmation};

export function ConfirmActionForm({confirm,confirmationRef,issue,reason,setReason,pending,execute,closeConfirm}:Props){
  return <section className="bank-surface portal-panel portal-confirm" ref={confirmationRef} tabIndex={-1} aria-labelledby="confirm-title">
        <h2 id="confirm-title">{confirm.action[0].toUpperCase()+confirm.action.slice(1)} {confirm.action==='approve'||confirm.action==='reject' ? 'application' : 'credential'}</h2>
        {issue && <div className="portal-error" role="alert">{issue}</div>}
        <p>{confirm.application.name}{confirm.action==='rotate' ? ' · Replaces the current secret.' : confirm.action==='revoke' ? ' · Disables this credential.' : ''}</p>
        <form className="portal-form" onSubmit={execute}>
          {confirm.action==='reject' && <label>Reason (optional) <input maxLength={200} value={reason} onChange={event=>setReason(event.target.value)} /></label>}
          <div className="portal-actions">
            <button type="submit" className="bank-primary" disabled={!!pending}>{pending===confirm.action?'Working…':'Confirm'}</button>
            <button type="button" className="bank-secondary" onClick={closeConfirm} disabled={!!pending}>Back</button>
          </div>
        </form></section>;
}
