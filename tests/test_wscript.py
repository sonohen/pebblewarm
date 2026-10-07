"""Exercise build orchestration without requiring the Pebble SDK."""

from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch


class BuildContext:
    def __init__(self, fail=False):
        self.original_env = SimpleNamespace(
            TARGET_PLATFORMS=['aplite', 'basalt'])
        self.env = self.original_env
        self.all_envs = {
            name: SimpleNamespace(PLATFORM_NAME=name, BUILD_DIR=name)
            for name in self.original_env.TARGET_PLATFORMS
        }
        self.path = SimpleNamespace(ant_glob=lambda patterns: patterns)
        self.fail = fail
        self.builds = []
        self.bundle = None

    def load(self, name):
        pass

    def set_group(self, name):
        pass

    def pbl_build(self, **kwargs):
        if self.fail:
            raise RuntimeError('simulated build failure')
        self.builds.append(kwargs)

    def pbl_bundle(self, **kwargs):
        self.bundle = kwargs


class BuildTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source_path = Path(__file__).resolve().parents[1] / 'wscript'
        cls.namespace = {}
        exec(compile(source_path.read_text(), str(source_path), 'exec'),
             cls.namespace)

    def test_platform_bundles_with_and_without_worker(self):
        for worker in (False, True):
            with self.subTest(worker=worker):
                ctx = BuildContext()
                with patch('os.path.exists', return_value=worker):
                    self.namespace['build'](ctx)
                self.assertIs(ctx.env, ctx.original_env)
                self.assertEqual(len(ctx.builds), 4 if worker else 2)
                binaries = ctx.bundle['binaries']
                self.assertEqual([item['platform'] for item in binaries],
                                 ['aplite', 'basalt'])
                for item in binaries:
                    self.assertEqual('worker_elf' in item, worker)

    def test_failure_propagates_and_restores_environment(self):
        ctx = BuildContext(fail=True)
        with self.assertRaisesRegex(RuntimeError, 'simulated build failure'):
            self.namespace['build'](ctx)
        self.assertIs(ctx.env, ctx.original_env)
        self.assertIsNone(ctx.bundle)


if __name__ == '__main__':
    unittest.main()
