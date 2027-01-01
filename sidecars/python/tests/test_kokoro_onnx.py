"""Kokoro on ONNX Runtime (tts/kokoro_onnx.py): the parts that need no model.

Chunking, phoneme ids, voice packs and the style row are checked with stand-ins;
the audio itself is compared with torch Kokoro in the parity tests, when the
models are present.
"""
import json
import os
import sys
import tempfile
import unittest
from dataclasses import dataclass

import numpy as np

sys_path_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if sys_path_dir not in sys.path:
    sys.path.insert(0, sys_path_dir)

from tts import kokoro_onnx as ko


@dataclass
class Tok:
    text: str
    phonemes: str | None
    whitespace: str = " "


def words(n, ps="abcd", end=None):
    toks = [Tok(f"w{i}", ps) for i in range(n)]
    if end:
        toks.append(Tok(end, end, " "))
    return toks


class TestChunking(unittest.TestCase):
    def test_short_text_is_one_chunk(self):
        toks = [Tok("Hello", "həlˈO"), Tok(".", ".", "")]
        toks[0].whitespace = ""
        self.assertEqual(list(ko.chunk_tokens(toks)), [("Hello.", "həlˈO.")])

    def test_every_chunk_fits_and_nothing_is_lost(self):
        toks = (words(60, end=".") + words(60, end=",") + words(60, end=".")) * 2
        chunks = list(ko.chunk_tokens(toks))
        self.assertGreater(len(chunks), 1)
        for _, ps in chunks:
            self.assertLessEqual(len(ps), ko.MAX_PHONEMES)
        text = " ".join(gs for gs, _ in chunks).split()
        self.assertEqual(len(text), len(toks))

    def test_prefers_sentence_end_over_comma(self):
        # 50 words ("abcd ") then '.', 30 words then ',', then enough to overflow.
        toks = words(50, end=".") + words(30, end=",") + words(40)
        first_text, first_ps = next(ko.chunk_tokens(toks))
        self.assertTrue(first_ps.endswith("."))
        self.assertEqual(first_text.split()[-1], ".")

    def test_none_phonemes_are_empty(self):
        toks = [Tok("x", None), Tok("y", "ab", "")]
        self.assertEqual(list(ko.chunk_tokens(toks)), [("x y", "ab")])


class TestIdsAndVoices(unittest.TestCase):
    def test_phoneme_ids_pad_and_drop_unknown(self):
        vocab = {"a": 5, "b": 6, " ": 16}
        self.assertEqual(ko.phoneme_ids("a b?", vocab), [0, 5, 16, 6, 0])

    def test_load_vocab(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "tokenizer.json")
            with open(p, "w", encoding="utf-8") as f:
                json.dump({"model": {"vocab": {"$": 0, "ə": 83}}}, f)
            self.assertEqual(ko.load_vocab(p), {"$": 0, "ə": 83})

    def test_voice_pack_shape_and_bad_size(self):
        with tempfile.TemporaryDirectory() as d:
            good = os.path.join(d, "v.bin")
            np.arange(510 * 256, dtype=np.float32).tofile(good)
            self.assertEqual(ko.load_voice_pack(good).shape, (510, 1, 256))
            bad = os.path.join(d, "bad.bin")
            np.zeros(300, dtype=np.float32).tofile(bad)
            with self.assertRaises(ValueError):
                ko.load_voice_pack(bad)

    def test_infer_feeds_style_row_len_minus_one(self):
        class FakeSession:
            def run(self, _names, feeds):
                self.feeds = feeds
                return [np.full((1, 2400), 0.5, dtype=np.float32)]

        k = ko.OnnxKokoro.__new__(ko.OnnxKokoro)
        k.vocab = {"a": 1}
        k.session = FakeSession()
        pack = np.arange(510 * 256, dtype=np.float32).reshape(510, 1, 256)
        k.voices = {"af_heart": pack}
        out = k.infer("aaa", "af_heart", 1.25)
        self.assertEqual(out.shape, (2400,))
        self.assertAlmostEqual(float(out[0]), 0.5 * ko.OUTPUT_GAIN, places=6)
        feeds = k.session.feeds
        self.assertEqual(feeds["input_ids"].tolist(), [[0, 1, 1, 1, 0]])
        np.testing.assert_array_equal(feeds["style"], pack[2])
        self.assertEqual(feeds["style"].shape, (1, 256))
        self.assertAlmostEqual(float(feeds["speed"][0]), 1.25)

    def test_unknown_voice_refused(self):
        k = ko.OnnxKokoro.__new__(ko.OnnxKokoro)
        k.voices = {}
        with self.assertRaises(KeyError):
            list(k("hello", voice="xx"))


if __name__ == "__main__":
    unittest.main()
