import type {Application} from './api';
import type {PortalModel} from './portal-controller';

const date = (value: string) => {
  const d = new Date(value);
  return Number.isNaN(+d) ? '—' : new Intl.DateTimeFormat(undefined, {dateStyle:'medium',timeStyle:'short'}).format(d);
};
const credentialLabel = (app: Application) => app.credentialStatus === 'NotIssued' ? 'Not issued' : app.credentialStatus === 'RecoveryRequired' ? 'Recovery required' : app.credentialStatus;

const canRotate = (app: Application) => app.credentialStatus==='Active'||app.credentialStatus==='RecoveryRequired';

type Props=Pick<PortalModel,'operatorView'|'visible'|'waiting'|'loading'|'pending'|'refresh'|'ask'>&{developer:boolean};

export function ApplicationsPanel({operatorView,visible,waiting,loading,pending,refresh,ask,developer}:Props){
  return <section className="bank-surface portal-panel" aria-labelledby="applications-title">
        <div className="portal-section-head"><div><h2 id="applications-title">{operatorView?'Application review':'My applications'}</h2>
          {operatorView && <small>{waiting} pending</small>}</div>
          <button type="button" className="bank-secondary" disabled={loading || !!pending} onClick={refresh}>{loading?'Refreshing…':'Refresh'}</button></div>
        {!visible.length && <p className="portal-empty">{operatorView?'No applications to review.':'No applications yet.'}</p>}
        <ul className="portal-apps">{visible.map(app=><li key={app.id} className="portal-app">
          <div className="portal-section-head"><div><h3>{app.name}</h3><code>{app.clientId}</code></div>
            <span className={`portal-status status-${app.status.toLowerCase()}`}>{app.status}</span></div>
          <dl><dt>Receiving account</dt><dd>{app.receivingAccount}</dd><dt>Return URL</dt><dd><code>{app.returnUrl}</code></dd>
            {operatorView && app.ownerUsername && <><dt>Owner</dt><dd>{app.ownerUsername}</dd></>}
            <dt>Submitted</dt><dd>{date(app.createdAt)}</dd>
            {app.reviewedAt && <><dt>Reviewed</dt><dd>{date(app.reviewedAt)}</dd></>}
            {app.reason && <><dt>Review note</dt><dd>{app.reason}</dd></>}
            {app.status==='Approved' && <><dt>Credential</dt><dd>{credentialLabel(app)}{app.issuedAt ? ' · '+date(app.issuedAt) : ''}</dd></>}</dl>
          {operatorView && app.status==='Pending' && <div className="portal-actions">
            <button type="button" className="bank-primary" disabled={loading || !!pending} onClick={event=>ask(app,'approve',event.currentTarget)}>Approve</button>
            <button type="button" className="bank-secondary" disabled={loading || !!pending} onClick={event=>ask(app,'reject',event.currentTarget)}>Reject</button>
          </div>}
          {!operatorView && developer && app.status==='Approved' && <div className="portal-actions">
            <button type="button" className="bank-primary" disabled={loading || !!pending} onClick={event=>ask(app,canRotate(app)?'rotate':'issue',event.currentTarget)}>
              {canRotate(app)?'Rotate credential':'Issue credential'}
            </button>
            {canRotate(app) && <button className="bank-secondary" type="button" disabled={loading || !!pending} onClick={event=>ask(app,'revoke',event.currentTarget)}>Revoke credential</button>}
          </div>}
        </li>)}</ul>
      </section>;
}
