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
if __name__=="__main__":
    unittest.main()
