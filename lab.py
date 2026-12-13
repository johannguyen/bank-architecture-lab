"""Composition, fault injection, and deterministic example."""
from pathlib import Path
from tempfile import TemporaryDirectory
from bank import Bank
from rail import Rail, ConfirmationLost

class Lab:
    def __init__(self, folder):
        folder = Path(folder)
        self.a = Bank(folder/'bank-a.sqlite')
        self.b = Bank(folder/'bank-b.sqlite')
        self.rail = Rail(folder/'rail.sqlite')
        self.a.open_account('alice',50000)
        self.b.open_account('bob',20000)

    def apply_report(self, report, notify_origin=True):
        if report:
            ref, recipient, amount = report
            if notify_origin:
                self.a.settle_outgoing(ref,amount)
            self.b.credit_incoming(ref,recipient,amount)

    def dispatch(self, ref, lose_reply=False):
        if not self.a.claim(ref):
            return False
        t = self.a.inspect(ref)
        try:
            report = self.rail.send(ref,t['recipient'],t['amount'],lose_reply)
        except ConfirmationLost:
            # In this fault scenario Bank B gets its separate confirmation.
            self.apply_report(self.rail.status(ref),notify_origin=False)
            return False
        self.apply_report(report)
        return True

    def reconcile(self, ref):
        # A missing rail record alone is not proof of failure; do not resend.
        self.apply_report(self.rail.status(ref))

def demo(lose_reply=False):
    with TemporaryDirectory() as folder:
        lab = Lab(folder)
        ref = lab.a.initiate('alice','example-key','bob',10000,now=0)
        print('Authorized:', lab.a.balance('alice'), lab.a.inspect(ref)['state'])
        lab.dispatch(ref,lose_reply)
        if lose_reply:
            lab.a.restore_unconfirmed(10)
            print('10 seconds, no confirmation:',lab.a.balance('alice'),lab.a.inspect(ref)['state'])
            lab.reconcile(ref)
            print('Late settlement confirmed: record review entry; notify customer in a real bank')
        lab.reconcile(ref) # Duplicate report must not create another ledger posting.
        print('Bank A:', lab.a.balance('alice'),lab.a.journal())
        print('Bank B:', lab.b.balance('bob'),lab.b.journal())
        print('Separate rail accounts:',lab.rail.liquidity())

if __name__=='__main__':
    print('NORMAL TRANSFER (amounts in cents)')
    demo()
    print('\nLOST CONFIRMATION (amounts in cents)')
    demo(True)
