#
# Default Pebble SDK build rules. C sources live in src/c and PebbleKit JS
# sources live in src/pkjs, matching `pebble new-project`.
#
import os.path

top = '.'
out = 'build'


def options(ctx):
    ctx.load('pebble_sdk')


def configure(ctx):
    ctx.load('pebble_sdk')


def build(ctx):
    ctx.load('pebble_sdk')
    build_worker = os.path.exists('worker_src')
    binaries = []
    cached_env = ctx.env
    try:
        for platform in ctx.env.TARGET_PLATFORMS:
            ctx.env = ctx.all_envs[platform]
            ctx.set_group(ctx.env.PLATFORM_NAME)
            app_elf = '{}/pebble-app.elf'.format(ctx.env.BUILD_DIR)
            ctx.pbl_build(
                source=ctx.path.ant_glob('src/c/**/*.c'),
                target=app_elf, bin_type='app')
            if build_worker:
                worker_elf = '{}/pebble-worker.elf'.format(ctx.env.BUILD_DIR)
                binaries.append({
                    'platform': platform, 'app_elf': app_elf,
                    'worker_elf': worker_elf})
                ctx.pbl_build(
                    source=ctx.path.ant_glob('worker_src/c/**/*.c'),
                    target=worker_elf, bin_type='worker')
            else:
                binaries.append({'platform': platform, 'app_elf': app_elf})
    finally:
        ctx.env = cached_env
    ctx.set_group('bundle')
    ctx.pbl_bundle(
        binaries=binaries,
        js=ctx.path.ant_glob([
            'src/pkjs/**/*.js',
            'src/pkjs/**/*.json',
            'src/common/**/*.js']),
        js_entry_file='src/pkjs/index.js')
