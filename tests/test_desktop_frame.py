"""Bounds math is shared by every Windows resize handle."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str((Path(__file__).resolve().parents[1] / 'site') / 'studio'))
import desktop_host


class FrameTests(unittest.TestCase):
    def test_all_directions_on_secondary_display(self):
        start = (-1700, 35, 1200, 800)
        expected = {
            'w': (-1680, 35, 1180, 800), 'e': (-1700, 35, 1220, 800),
            'n': (-1700, 45, 1200, 790), 's': (-1700, 35, 1200, 810),
            'nw': (-1680, 45, 1180, 790), 'ne': (-1700, 45, 1220, 790),
            'sw': (-1680, 35, 1180, 810), 'se': (-1700, 35, 1220, 810),
        }
        self.assertEqual(set(desktop_host.EDGES), set(expected))
        for edge, result in expected.items():
            with self.subTest(edge=edge):
                self.assertEqual(desktop_host._resize_bounds(start, edge, 20, 10, (680, 520)), result)

    def test_opposite_edges_hold_at_minimum_size(self):
        start = (10, 20, 1000, 800)
        for edge in desktop_host.EDGES:
            with self.subTest(edge=edge):
                x, y, w, h = desktop_host._resize_bounds(
                    start, edge, 9999 if 'w' in edge else -9999,
                    9999 if 'n' in edge else -9999, (680, 520))
                self.assertEqual(w, 680 if 'w' in edge or 'e' in edge else 1000)
                self.assertEqual(h, 520 if 'n' in edge or 's' in edge else 800)
                if 'w' in edge:
                    self.assertEqual(x + w, 1010)
                if 'n' in edge:
                    self.assertEqual(y + h, 820)

