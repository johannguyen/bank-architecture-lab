import type {Credentials} from './api';
import type {PortalModel} from './portal-controller';

type Props=Pick<PortalModel,'secretRef'|'copied'|'hideCredentials'|'copyCredentials'>&{secret:Credentials};

export function CredentialPanel({secret,secretRef,copied,hideCredentials,copyCredentials}:Props){
  return <section className="bank-surface portal-panel portal-credentials" aria-labelledby="credentials-title" ref={secretRef} tabIndex={-1}>
        <div className="portal-section-head"><h2 id="credentials-title">Client credentials</h2>
          <button type="button" className="bank-secondary" onClick={hideCredentials}>Hide credentials</button></div>
        <p>Copy the secret now. It cannot be shown again. Keep it on your server.</p>
        <dl><dt>Client ID</dt><dd><code>{secret.clientId}</code></dd>
          <dt>Token endpoint</dt><dd><code>{secret.tokenEndpoint}</code></dd>
          <dt>API URL</dt><dd><code>{secret.apiUrl}</code></dd>
          <dt>Return URL</dt><dd><code>{secret.returnUrl}</code></dd>
          <dt>Roles</dt><dd>{secret.roles.join(', ')}</dd></dl>
        <label className="secret-field">Client secret <textarea rows={2} readOnly value={secret.clientSecret} autoComplete="off" spellCheck={false} /></label>
        <button type="button" className="bank-primary" onClick={copyCredentials}>Copy secret</button>
        {copied && <span className="copy-result" role="status">{copied}</span>}</section>;
}
