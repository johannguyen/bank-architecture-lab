"""Bank-side application service and ledger. All money is integer EUR cents."""
from contextlib import contextmanager
import sqlite3
import uuid

SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts(
 id TEXT PRIMARY KEY, posted INTEGER NOT NULL CHECK(posted>=0),
 reserved INTEGER NOT NULL DEFAULT 0 CHECK(reserved>=0 AND reserved<=posted));
CREATE TABLE IF NOT EXISTS transfers(
 ref TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts(id),
 idem TEXT NOT NULL, recipient TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
 deadline INTEGER NOT NULL, state TEXT NOT NULL, restored INTEGER NOT NULL DEFAULT 0,
 UNIQUE(owner, idem));
CREATE TABLE IF NOT EXISTS outbox(
 ref TEXT PRIMARY KEY REFERENCES transfers(ref), state TEXT NOT NULL DEFAULT 'Ready');
CREATE TABLE IF NOT EXISTS journal(
 ref TEXT NOT NULL, kind TEXT NOT NULL, debit TEXT NOT NULL, credit TEXT NOT NULL,
 amount INTEGER NOT NULL CHECK(amount>0), PRIMARY KEY(ref, kind));
"""

class Bank:
    def __init__(self, path):
        self.path = path
        with self.tx() as c:
            c.executescript(SCHEMA)

    @contextmanager
    def tx(self):
        c = sqlite3.connect(self.path, isolation_level=None, timeout=5)
        c.row_factory = sqlite3.Row
        c.execute('PRAGMA foreign_keys=ON')
        try:
            # One writer at a time in this lab. SQL Server can use a narrower scope.
            c.execute('BEGIN IMMEDIATE')
            yield c
            if c.in_transaction:
                c.commit()
        except BaseException:
            if c.in_transaction:
                c.rollback()
            raise
        finally:
            c.close()

    def open_account(self, account, cents):
        with self.tx() as c:
            c.execute('INSERT INTO accounts VALUES (?,?,0)', (account,cents))

    def balance(self, account):
        with self.tx() as c:
            r = c.execute('SELECT * FROM accounts WHERE id=?',(account,)).fetchone()
            return dict(posted=r['posted'], reserved=r['reserved'],
                        available=r['posted']-r['reserved'])

    def initiate(self, owner, idem, recipient, amount, now):
        if type(amount) is not int or amount<=0 or not idem or not recipient:
            raise ValueError('Positive integer cents, recipient and key required')
        with self.tx() as c:
            prior = c.execute('SELECT * FROM transfers WHERE owner=? AND idem=?',
                              (owner,idem)).fetchone()
            if prior:
                if (prior['recipient'],prior['amount']) != (recipient,amount):
                    raise ValueError('Idempotency key already used for different details')
                return prior['ref']
            updated = c.execute('''UPDATE accounts SET reserved=reserved+?
                   WHERE id=? AND posted-reserved>=?''',(amount,owner,amount))
            if updated.rowcount!=1:
                raise ValueError('Account unavailable or insufficient funds')
            ref = uuid.uuid4().hex
            c.execute('INSERT INTO transfers VALUES (?,?,?,?,?,?,?,0)',
                      (ref,owner,idem,recipient,amount,now+10,'Pending'))
            c.execute('INSERT INTO outbox(ref) VALUES (?)',(ref,))
            return ref

    def inspect(self, ref):
        with self.tx() as c:
            return dict(c.execute('''SELECT transfers.*, outbox.state AS dispatch
                 FROM transfers JOIN outbox USING(ref) WHERE ref=?''',(ref,)).fetchone())

    def claim(self, ref):
        with self.tx() as c:
            return c.execute("UPDATE outbox SET state='Attempted' WHERE ref=? AND state='Ready'",
                             (ref,)).rowcount==1

    def restore_unconfirmed(self, now):
        with self.tx() as c:
            for t in c.execute("SELECT * FROM transfers WHERE state='Pending' AND deadline<=?",
                               (now,)).fetchall():
                c.execute('UPDATE accounts SET reserved=reserved-? WHERE id=?',
                          (t['amount'],t['owner']))
                c.execute("UPDATE transfers SET state='UnconfirmedRestored', restored=1 WHERE ref=?",
                          (t['ref'],))
                c.execute("UPDATE outbox SET state='ClosedUnsent' WHERE ref=? AND state='Ready'",
                          (t['ref'],))

    def settle_outgoing(self, ref, amount):
        with self.tx() as c:
            t = c.execute('SELECT * FROM transfers WHERE ref=?',(ref,)).fetchone()
            if t['amount']!=amount:
                raise ValueError('Network amount mismatch; needs review')
            if t['state']=='Settled':
                return False
            if t['restored']:
                # Training policy: record the cash movement to a review account.
                # No automatic customer re-debit; a real institution defines this policy.
                debit = 'LateSettlementReview'
            else:
                c.execute('UPDATE accounts SET posted=posted-?, reserved=reserved-? WHERE id=?',
                          (amount,amount,t['owner']))
                debit = 'DepositLiability:'+t['owner']
            c.execute("INSERT INTO journal VALUES (?, 'Settlement', ?, 'SettlementCash', ?)",
                      (ref,debit,amount))
            c.execute("UPDATE transfers SET state='Settled' WHERE ref=?",(ref,))
            c.execute("UPDATE outbox SET state='Final' WHERE ref=?",(ref,))
            return True

    def credit_incoming(self, ref, recipient, amount):
        with self.tx() as c:
            insert = c.execute("""INSERT INTO journal VALUES (?, 'Incoming', 'SettlementCash', ?, ?)
                                 ON CONFLICT(ref,kind) DO NOTHING""",
                               (ref,'DepositLiability:'+recipient,amount))
            if insert.rowcount and c.execute('UPDATE accounts SET posted=posted+? WHERE id=?',
                                              (amount,recipient)).rowcount!=1:
                raise ValueError('Recipient unavailable')

    def journal(self):
        with self.tx() as c:
            return [dict(row) for row in c.execute('SELECT * FROM journal ORDER BY rowid')]
