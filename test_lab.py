from concurrent.futures import ThreadPoolExecutor
from tempfile import TemporaryDirectory
import unittest
from bank import Bank
from lab import Lab

class BankingTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.lab = Lab(folder.name)

    def pay(self, key='key', amount=10000):
        return self.lab.a.initiate('alice',key,'bob',amount,0)

    def test_end_to_end_and_duplicate_settlement(self):
        ref = self.pay()
        self.assertEqual(self.pay(), ref)
        with self.assertRaises(ValueError):
            self.pay(amount=11000)
        self.assertEqual(self.lab.a.balance('alice')['available'],40000)
        self.assertTrue(self.lab.dispatch(ref))
        self.assertFalse(self.lab.dispatch(ref))
        self.lab.reconcile(ref)
        self.assertEqual(self.lab.a.balance('alice'),dict(posted=40000,reserved=0,available=40000))
        self.assertEqual(self.lab.b.balance('bob')['posted'],30000)
        self.assertEqual(self.lab.rail.liquidity(),{'A':990000,'B':1010000})
        self.assertEqual(len(self.lab.a.journal()),1)
        self.assertEqual(len(self.lab.b.journal()),1)

    def test_only_one_of_two_distinct_debits_can_reserve(self):
        def try_pay(key):
            try:
                return self.pay(key,30000)
            except ValueError:
                return None
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(try_pay,['first','second']))
        self.assertEqual(sum(r is not None for r in outcomes),1)
        self.assertEqual(self.lab.a.balance('alice')['available'],20000)

    def test_outbox_survives_restart_before_dispatch(self):
        ref = self.pay()
        self.lab.a = Bank(self.lab.a.path)
        self.assertEqual(self.lab.a.inspect(ref)['dispatch'],'Ready')
        self.assertTrue(self.lab.dispatch(ref))

    def test_expired_unsent_instruction_is_not_dispatched(self):
        ref = self.pay()
        self.lab.a.restore_unconfirmed(10)
        self.assertFalse(self.lab.dispatch(ref))
        self.assertIsNone(self.lab.rail.status(ref))
        self.assertEqual(self.lab.a.balance('alice')['available'],50000)

    def test_lost_confirmation_and_late_success(self):
        ref = self.pay()
        self.assertFalse(self.lab.dispatch(ref,lose_reply=True))
        self.assertIsNotNone(self.lab.rail.status(ref))
        self.assertEqual(self.lab.a.inspect(ref)['state'],'Pending')
        self.lab.a.restore_unconfirmed(9)
        self.assertEqual(self.lab.a.balance('alice')['available'],40000)
        self.lab.a.restore_unconfirmed(10)
        self.assertEqual(self.lab.a.balance('alice')['available'],50000)
        self.assertEqual(self.lab.a.inspect(ref)['state'],'UnconfirmedRestored')
        self.lab.reconcile(ref)
        self.lab.reconcile(ref)
        self.assertEqual(self.lab.a.inspect(ref)['state'],'Settled')
        self.assertEqual(self.lab.a.balance('alice')['available'],50000)
        self.assertEqual(self.lab.b.balance('bob')['available'],30000)
        self.assertEqual(self.lab.rail.liquidity(),{'A':990000,'B':1010000})
        self.assertEqual(len(self.lab.a.journal()),1)
        self.assertEqual(self.lab.a.journal()[0]['debit'],'LateSettlementReview')

    def test_amount_mismatch_does_not_post(self):
        ref = self.pay()
        with self.assertRaises(ValueError):
            self.lab.a.settle_outgoing(ref,11000)
        self.assertEqual(self.lab.a.journal(),[])
        self.assertEqual(self.lab.a.balance('alice')['reserved'],10000)

if __name__=='__main__':
    unittest.main()
