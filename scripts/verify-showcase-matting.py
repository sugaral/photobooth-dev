"""CPU-only regressions for exhibition matting. No model download required."""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bin"))
import matting_core as matting


class CountingModel:
    def __init__(self, model_path):
        self.engines = {"birefnet": SimpleNamespace(
            model_path=str(model_path), display_name="test", suitable_for="test")}
        self.device_mode = "cpu"
        self.calls = 0
        self.fallback = False
        self.empty = False

    def resolve_engine_name(self, name):
        return "birefnet"

    def predict(self, photo, engine, auto_fallback):
        self.calls += 1
        im = Image.new("RGBA", photo.size)
        if not self.empty:
            ImageDraw.Draw(im).rectangle((30, 5, 69, 99), (160, 80, 40, 128))
        return im, {"quality": matting.inspect_quality(im), "fallback": self.fallback}


class ShowcaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.source, self.output = self.work / "source.png", self.work / "out.png"
        Image.new("RGB", (100, 100), "#aaddee").save(self.source)
        self.model = self.work / "fixture.onnx"
        self.model.write_bytes(b"test")
        self.manager = CountingModel(self.model)
        env = patch.dict(os.environ, PHOTOBOOTH_CACHE_DIR=str(self.work))
        env.start()
        self.addCleanup(env.stop)
        self.addCleanup(matting._CUTOUT_RAM_CACHE.clear)

    def render(self, **kwargs):
        return matting.process_with_manager(
            self.manager, str(self.source), str(self.output), engine="birefnet",
            min_output_width=100, min_output_height=100, **kwargs)

    def test_cache_invalidates_on_new_bytes_or_weights(self):
        self.assertTrue(self.render()["success"])
        cached = self.render()
        self.assertTrue(cached["cache"])
        self.assertTrue(cached["quality"]["valid"])
        matting._CUTOUT_RAM_CACHE.clear()
        self.assertTrue(self.render()["cache"])
        self.assertEqual(self.manager.calls, 1)
        Image.new("RGB", (100, 100), "#112233").save(self.source)
        self.assertTrue(self.render()["success"])
        self.assertEqual(self.manager.calls, 2)
        stamp = self.model.stat().st_mtime_ns + 2000000000
        os.utime(self.model, ns=(stamp, stamp))
        self.assertTrue(self.render()["success"])
        self.assertEqual(self.manager.calls, 3)

    def test_bad_or_fallback_results_never_become_primary_cache(self):
        self.manager.empty = True
        self.assertFalse(self.render()["success"])
        self.assertFalse(self.output.exists())
        self.manager.empty = False
        self.manager.fallback = True
        self.assertTrue(self.render()["success"])
        self.manager.fallback = False
        self.assertTrue(self.render()["success"])
        self.assertEqual(self.manager.calls, 3)

    def test_alpha_is_applied_only_once(self):
        self.assertTrue(self.render(person_offset_x=.1)["success"])
        with Image.open(self.output) as image:
            self.assertEqual(image.getpixel((60, 45))[3], 128)
        black = self.work / "black_half.jpg"
        Image.new("RGB", (100, 100)).save(black)
        fg = Image.new("RGBA", (100, 100), (200, 100, 50, 128))
        out = matting.composite_natural_portrait(
            fg, str(black), harmonize=False, dof_mode="off", detail_mode="off")
        self.assertAlmostEqual(out.getpixel((50, 50))[0], 100, delta=4)

    def test_cover_output_and_native_cutout(self):
        scene = self.work / "garden_half.png"
        Image.new("RGB", (620, 360), (75, 120, 95)).save(scene)
        out = self.work / "merged.jpg"
        for width, height, expected in [(1280, 720, (2560, 1440)), (720, 1280, (1440, 2560)),
                                        (640, 480, (2560, 1920)), (3840, 2160, (3840, 2160))]:
            self.assertEqual(matting._resolve_output_size(width, height)[:2], expected)
        self.assertEqual(matting._resolve_output_size(1280, 720, 1920, 1080)[:2], (1920, 1080))
        self.assertTrue(self.render()["success"])
        result = matting.process_with_manager(self.manager, str(self.source), str(out),
                                              str(scene), engine="birefnet", min_output_width=480,
                                              min_output_height=480, person_offset_x=.1)
        self.assertTrue(result["success"], result)
        self.assertEqual(result["quality"]["output_size"], [480, 480])
        self.assertEqual(result["quality"]["dof_mode"], "off")
        self.assertEqual(self.manager.calls, 1)
        with Image.open(out) as merged, Image.open(self.output) as cutout:
            self.assertEqual(merged.size, (480, 480))
            self.assertEqual(cutout.size, (100, 100))

    def test_dof_and_framing(self):
        import numpy as np
        tex = np.indices((160, 320))[1] % 4 < 2
        bg = Image.fromarray(np.repeat((tex * 255).astype("uint8")[:, :, None], 3, axis=2)).convert("RGBA")
        self.assertIs(matting._apply_background_dof(bg), bg)
        for mode in ("natural", "strong"):
            self.assertLess(np.asarray(matting._apply_background_dof(bg, mode))[:, :, 0].std(), 127.5)
        canvas = Image.new("RGBA", (400, 200))
        layer = Image.new("RGBA", (200, 100), (36, 52, 89, 127))
        matting._place_layer(canvas, layer, .5, .25, 0)
        self.assertEqual(canvas.getbbox(), (200, 50, 400, 150))
        self.assertEqual(canvas.getpixel((300, 100))[3], 127)
        matting._place_layer(canvas, layer, 5.0, -1., .2)
        self.assertEqual(canvas.getbbox(), (0, 0, 400, 200))

    def test_alpha_and_directional_light(self):
        import numpy as np
        a = np.zeros((120, 240), dtype=np.uint8)
        a[:, 28:212] = 255
        a[:, 27], a[:, 28] = 30, 235
        a[:, 8] = 130
        result = matting._refine_matte(a, np.zeros_like(a, dtype="float32"), None)
        self.assertTrue((result[:, 8] == 130).all())
        self.assertTrue((result[:, :8] == 0).all())
        self.assertTrue((result[:, 80:120] == 255).all())
        self.assertLess(int(result[50, 28]) - int(result[50, 27]), 205)
        lum = np.full(a.shape, 130., dtype="float32")
        light = np.tile(np.linspace(30., 220., 240, dtype="float32"), (120, 1))
        field = matting._match_scene_light(lum, a, lum * 0, light, None, .52)
        self.assertGreater(field[:, 175].mean(), field[:, 65].mean())
        self.assertLessEqual(np.max(np.abs(field)), 9.)

    def test_remove_edge_spill_preserves_strands_and_interior(self):
        import numpy as np
        src = np.zeros((80, 100, 4), dtype=np.uint8)
        src[:, 40:] = (170, 178, 186, 255)
        src[:, 37:40] = (61, 158, 224, 130)
        src[:, 10] = (46, 92, 167, 120)
        fixed = np.asarray(matting._remove_edge_spill(Image.fromarray(src)))
        np.testing.assert_array_equal(fixed[:, :, 3], src[:, :, 3])
        np.testing.assert_array_equal(fixed[:, 40:], src[:, 40:])
        np.testing.assert_array_equal(fixed[:, 10], src[:, 10])
        self.assertLess(int(fixed[40, 38, 2]) - int(fixed[40, 38, 0]), 25)

    def test_high_resolution_detail_and_alpha(self):
        import numpy as np
        bg = self.work / "slate_half.png"
        Image.new("RGB", (180, 130), (50, 55, 65)).save(bg)
        layer = Image.new("RGBA", (1500, 850), (230, 160, 88, 255))
        out = matting.composite_natural_portrait(layer, str(bg), person_scale=.6,
                                                person_offset_x=.1, output_size=(1664, 944))
        self.assertEqual(out.size, (1664, 944))
        self.assertLess(abs(np.asarray(out)[30:90, 20:200, 0].mean() - 50), 2)
        self.assertGreater(np.asarray(out)[430:500, 920:1000, 0].mean(), 125)

    def test_showcase_scenes(self):
        folder = ROOT / "resources/img"
        scenes = list((folder / "templates").glob("scene_00_*_half.jpg"))
        self.assertGreaterEqual(len(scenes), 6)
        for scene in scenes:
            with Image.open(scene) as image:
                self.assertGreaterEqual(min(image.size), 2048)
                image.verify()
            self.assertTrue((folder / "half-thumbs" / scene.name).is_file())


if __name__ == "__main__":
    unittest.main()
