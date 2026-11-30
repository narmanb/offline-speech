import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location("probe",Path(__file__).resolve().parents[1]/"scripts/chatterbox-probe.py")
probe=importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)

class ContractTests(unittest.TestCase):
    def test_native(self):
        for variant in ("nano","turbo"):
            self.assertEqual(probe.validate_text(probe.NATIVE,variant),probe.NATIVE)
    def test_no_false_emotions(self):
        for variant in probe.MODELS:
            for command in ("angry=85%","scared=100%","nervous=100%","pitch+2"):
                with self.assertRaises(ValueError):
                    probe.validate_text("Hello ["+command+"] world.",variant)
        with self.assertRaises(ValueError):
            probe.validate_text(probe.NATIVE,"original")
    def test_invalid(self):
        for text in ("", "[laugh]", "hello [laugh", "x"*401):
            with self.assertRaises(ValueError):
                probe.validate_text(text,"nano")
    def test_request_contract(self):
        base={"id":1,"action":"synthesize","text":"Hello."}
        self.assertEqual(probe.validate_request(base,"nano"),("Hello.",42,{}))
        self.assertEqual(probe.validate_request({**base,"settings":{"exaggeration":.85}},"original")[2],{"exaggeration":.85})
        for changes in ({"seed":-1},{"text":None},{"settings":{"speed":2}},{"settings":{"exaggeration":.85}},{"settings":{"temperature":float("nan")}},{"settings":{"temperature":True}}):
            with self.assertRaises(ValueError):
                probe.validate_request({**base,**changes},"nano")
    def test_transport(self):
        class Mock:
            features=probe.capabilities("nano")
            def synthesize(self,request):
                probe.validate_request(request,"nano")
                return b"test audio",{"sample_rate":24000}
        e=Mock()
        self.assertEqual(probe.handle_request(e,{"id":1,"action":"capabilities"})["capabilities"]["exaggeration"],False)
        reply=probe.handle_request(e,{"id":2,"action":"synthesize","text":"Hello."})
        self.assertEqual(reply["wav_base64"],"dGVzdCBhdWRpbw==")
        self.assertEqual(reply["id"],2)
        with self.assertRaises(ValueError):
            probe.handle_request(e,{"action":"synthesize","text":"[angry] Hello."})
if __name__=="__main__":
    unittest.main()
