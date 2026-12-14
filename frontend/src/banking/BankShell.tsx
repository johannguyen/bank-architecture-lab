import type {ReactNode} from 'react';
import {BankIcon} from './BankIcon';
import './customer.css';

type Props = {
  navLabel: string; navigation: ReactNode; children: ReactNode;
  signOut: () => void; portal?: boolean; contentClass?: string;
};

export function BankShell({navLabel,navigation,children,signOut,portal=false,contentClass}:Props){
  return <div className={portal?'customer-bank bank-portal-shell':'customer-bank'}>
    <aside className="bank-sidebar">
      <a className="bank-brand" href="/" aria-label="Bank home">
        <span className="brand-mark"><BankIcon name="bank"/></span><span>Bank</span>
      </a>
      <nav aria-label={navLabel}>{navigation}</nav>
      <div className="bank-sidebar-footer">
        {portal?<a href="/"><BankIcon name="home"/>Back to Bank</a>:<a href="/developers"><BankIcon name="code"/>Developers</a>}
        <button type="button" onClick={signOut}><BankIcon name="logout"/>Sign out</button>
      </div>
    </aside>
    <main className={contentClass?'bank-content '+contentClass:'bank-content'}>{children}</main>
  </div>;
}
