import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import Mock

PATH = Path(__file__).resolve().parents[1] / 'ops/site-telegram/tick.py'
class TimerTest(unittest.TestCase):
    def test_no_redirect_or_success_on_wrong_response(self):
        self.assertTrue(PATH.is_file(), 'dedicated timer caller shipped')
        spec=importlib.util.spec_from_file_location('tick', PATH)
        assert spec is not None and spec.loader is not None
        tick=importlib.util.module_from_spec(spec);spec.loader.exec_module(tick)
        for status, body, expected in [(200,{'processed':0,'unknown':0,'retrying':0,'pending':0,'overdue':0},True), (200,{},False),(302,{},False),(503,{'unknown':1},False)]:
            conn=Mock();resp=conn.getresponse.return_value;resp.status=status;resp.read.return_value=json.dumps(body).encode()
            self.assertEqual(tick.request(conn,'fixture',False),expected)
            self.assertEqual(conn.request.call_count,1);args=conn.request.call_args;self.assertEqual(args.args,('POST','/api/cron/site-telegram'));self.assertEqual(args.kwargs['headers']['Authorization'],'Bearer fixture')
if __name__=='__main__':unittest.main()
