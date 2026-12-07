import importlib.util
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("stream_video_probe", ROOT / "tools" / "stream-video-probe.py")
probe = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = probe
SPEC.loader.exec_module(probe)


class StreamVideoProbeTests(unittest.TestCase):
    def test_segment_hysteresis_requires_repeated_evidence(self):
        state = probe.SegmentState(open_after=2, close_after=2, padding=1)
        self.assertEqual(state.push(0, True), [])
        self.assertEqual(state.push(2, False), [])
        self.assertEqual(state.push(4, True), [])
        self.assertEqual(state.push(6, True), [])
        self.assertEqual(state.push(8, False), [])
        self.assertEqual(state.push(10, False), [(3, 7)])

    def test_crop_parser_uses_resolution_independent_ratios(self):
        self.assertEqual(probe.parse_crop("0.1,0.2,0.9,0.8"), (.1, .2, .9, .8))
        with self.assertRaises(Exception):
            probe.parse_crop("20,0,10,1")


if __name__ == "__main__":
    unittest.main()
