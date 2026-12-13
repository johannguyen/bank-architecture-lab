"""A separate settlement rail simulator. No access to either bank's database."""
from contextlib import closing
import sqlite3

class ConfirmationLost(Exception):
    pass

class Rail:
    def __init__(self, path):
        self.path = path
        with closing(sqlite3.connect(path)) as c, c:
            c.executescript("""
              CREATE TABLE IF NOT EXISTS liquidity(id TEXT PRIMARY KEY, cash INTEGER CHECK(cash>=0));
              INSERT OR IGNORE INTO liquidity VALUES ('A',1000000),('B',1000000);
              CREATE TABLE IF NOT EXISTS settlements(
                ref TEXT PRIMARY KEY, recipient TEXT NOT NULL, amount INTEGER NOT NULL);
            """)

    def send(self, ref, recipient, amount, lose_reply=False):
        with closing(sqlite3.connect(self.path)) as c, c:
            c.execute('BEGIN IMMEDIATE')
            previous = c.execute('SELECT recipient,amount FROM settlements WHERE ref=?',(ref,)).fetchone()
            if previous and previous != (recipient,amount):
                raise ValueError('Rail reference was reused with a different payload')
            if not previous:
                c.execute("UPDATE liquidity SET cash=cash-? WHERE id='A'",(amount,))
                c.execute("UPDATE liquidity SET cash=cash+? WHERE id='B'",(amount,))
                c.execute('INSERT INTO settlements VALUES (?,?,?)',(ref,recipient,amount))
        if lose_reply:
            raise ConfirmationLost('Rail settled, but the reply was lost')
        return self.status(ref)

    def status(self, ref):
        with closing(sqlite3.connect(self.path)) as c:
            row = c.execute('SELECT recipient,amount FROM settlements WHERE ref=?',(ref,)).fetchone()
            return (ref,*row) if row else None

    def liquidity(self):
        with closing(sqlite3.connect(self.path)) as c:
            return dict(c.execute('SELECT * FROM liquidity'))
