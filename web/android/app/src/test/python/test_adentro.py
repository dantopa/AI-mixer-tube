"""npm run test:pescador. In a computer, without Android and without leaving it: the other sites are a server in here."""

import hashlib
import io
import json
import os
import re
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WEB = Path(__file__).resolve().parents[5]
sys.path[:0] = [str(WEB / 'plugins/youtube'), str(WEB / 'android/app/src/main/python')]
import adentro  # noqa: E402
from adentro import Inside, Notebook, OtherNet, Wheels, order  # noqa: E402
from pescador import Song, Trouble  # noqa: E402


class Elsewhere(unittest.TestCase):
    """Some site in the world."""

    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.pages, self.asked = {}, []
        test = self

        class Answer(BaseHTTPRequestHandler):
            def do_GET(self):
                test.asked.append((self.path, self.headers.get('Range')))
                status, headers, body = test.pages[self.path](self.headers) if self.path in test.pages else (404, {}, b'')
                self.send_response(status)
                for name, value in {**headers, 'Content-Length': str(len(body))}.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), Answer)
        threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.01}, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.origin = f'http://127.0.0.1:{server.server_port}'
        self.enterContext(unittest.mock.patch.dict(os.environ, {'no_proxy': '*'}))


class Renewing(Elsewhere):
    def setUp(self):
        super().setUp()
        self.enterContext(unittest.mock.patch.object(Wheels, 'INDEX', f'{self.origin}/{{}}/json'))
        # What came with the app, which in a computer is not installed.
        self.came = {'yt-dlp': '2026.12.12', 'ytmusicapi': '1.12.5'}
        self.enterContext(unittest.mock.patch.object(adentro.importlib.metadata, 'version', lambda name: self.came[name]))
        for name, version in {**self.came, 'yt-dlp-ejs': '0.9.0'}.items():
            self.publish(name, version)
        self.libraries = Wheels(self.home)
        known = {name: module for name, module in sys.modules.items() if name.partition('.')[0] in Wheels.NAMES}
        self.addCleanup(lambda: (self.libraries.forget(), sys.modules.update(known)))
        self.addCleanup(lambda path=list(sys.path): sys.path.__setitem__(slice(None), path))

    def publish(self, name, version, python='>=3.10', spoiled=False):
        module, data = name.replace('-', '_'), io.BytesIO()
        with zipfile.ZipFile(data, 'w') as wheel:
            wheel.writestr(f'{module}/__init__.py', f'version = {version!r}\n')
            wheel.writestr(f'{module}-{version}.dist-info/METADATA', f'Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n')
        file = f'{module}-{version}-py3-none-any.whl'
        about = {
            'info': {'name': name, 'version': version, 'requires_python': python, 'requires_dist': ['yt-dlp-ejs==0.9.0; extra == "pin"']},
            'urls': [
                {'filename': f'{module}-{version}.tar.gz', 'url': f'{self.origin}/no', 'digests': {'sha256': ''}},
                {'filename': file, 'url': f'{self.origin}/{file}', 'digests': {'sha256': hashlib.sha256(data.getvalue()).hexdigest()}},
            ],
        }
        self.pages[f'/{name}/json'] = self.pages[f'/{name}/{version}/json'] = lambda _: (200, {}, json.dumps(about).encode())
        self.pages[f'/{file}'] = lambda _: (200, {}, data.getvalue() + (b'x' if spoiled else b''))

    def loaded(self):
        import yt_dlp

        return yt_dlp.version

    def test_with_nothing_new_nothing_is_brought(self):
        self.assertEqual(self.libraries.age(), float('inf'))
        self.assertFalse(self.libraries.bring())
        self.assertEqual([path for path, _ in self.asked], ['/yt-dlp/json', '/ytmusicapi/json'])
        self.assertLess(self.libraries.age(), 5)
        self.libraries.settle()
        self.assertEqual(self.libraries.version(), '2026.12.12')

    def test_newer_ones_take_the_place_of_those_that_came_with_the_app(self):
        self.publish('yt-dlp', '2027.1.9')
        self.assertTrue(self.libraries.bring())
        self.libraries.settle()
        self.assertEqual((self.loaded(), self.libraries.version()), ('2027.1.9', '2027.1.9'))
        self.assertTrue((self.libraries.lib / 'yt_dlp_ejs').is_dir())
        # The next time it starts they are still there.
        again = Wheels(self.home)
        again.settle()
        self.assertEqual(again.version(), '2027.1.9')
        self.assertFalse(again.bring())

    def test_with_a_newer_app_what_was_brought_before_leaves(self):
        self.publish('yt-dlp', '2027.1.9')
        self.libraries.bring()
        self.libraries.settle()
        self.came['yt-dlp'] = '2027.2.1'
        newer = Wheels(self.home)
        newer.settle()
        self.assertFalse(newer.lib.exists())
        self.assertEqual(newer.version(), '2027.2.1')

    def test_what_does_not_arrive_whole_or_is_not_for_here_is_not_used(self):
        for more, words in [({'spoiled': True}, 'whole'), ({'python': '>=3.99'}, 'Python 3.99')]:
            with self.subTest(words):
                self.publish('yt-dlp', '2027.1.9', **more)
                with self.assertRaises(Trouble) as caught:
                    self.libraries.bring()
                self.assertIn(words, caught.exception.detail)
                self.libraries.settle()
                self.assertEqual(self.libraries.version(), '2026.12.12')

    def test_dates_are_compared_as_dates(self):
        self.assertLess(order('2026.9.1'), order('2026.12.12'))
        self.assertLess(order('2026.12.12'), order('2026.12.12.1'))
        self.assertLess(order(None), order('2026.9.1'))


class TheOtherNet(Elsewhere):
    SONG = bytes(range(256)) * 100

    def setUp(self):
        super().setUp()
        self.enterContext(unittest.mock.patch.object(OtherNet, 'PART', 10_000))
        found = {'url': f'{self.origin}/song', 'ext': 'webm', 'title': 'Olvídala', 'headers': {'User-Agent': 'x'}}
        self.net = OtherNet(unittest.mock.Mock(find=lambda video: json.dumps(found)), self.home)

    def part(self, headers):
        first, last = map(int, re.match(r'bytes=(\d+)-(\d+)', headers['Range']).groups())
        body = self.SONG[first : last + 1]
        return 206, {'Content-Range': f'bytes {first}-{first + len(body) - 1}/{len(self.SONG)}'}, body

    def test_it_is_brought_in_parts(self):
        self.pages['/song'] = self.part
        song = Song()
        file = self.net('abc123', song)
        self.assertEqual((file.name, file.read_bytes()), ('abc123.webm', self.SONG))
        self.assertEqual([r for _, r in self.asked], ['bytes=0-9999', 'bytes=10000-19999', 'bytes=20000-29999'])
        self.assertEqual((song.title, song.got, song.total), ('Olvídala', len(self.SONG), len(self.SONG)))

    def test_or_whole_if_they_do_not_know_about_parts(self):
        self.pages['/song'] = lambda _: (200, {}, self.SONG)
        self.assertEqual(self.net('abc123', Song()).read_bytes(), self.SONG)
        self.assertEqual(len(self.asked), 1)

    def test_nothing_is_left_of_one_that_does_not_get_here(self):
        answers = iter([self.part, lambda _: (403, {}, b'')])
        self.pages['/song'] = lambda headers: next(answers)(headers)
        with self.assertRaises(urllib.error.HTTPError):
            self.net('abc123', Song())
        self.assertEqual(list(self.home.iterdir()), [])


class TheNotebook(unittest.TestCase):
    def test_the_latest_part_is_what_stays(self):
        home, heard = Path(self.enterContext(tempfile.TemporaryDirectory())), []
        self.enterContext(unittest.mock.patch.object(Notebook, 'MOST', 2000))
        notebook = Notebook(home / 'bitacora.txt', heard.append)
        for n in range(200):
            notebook.write(f'line {n}, así de larga')
        pages = notebook.file.read_text('utf-8').splitlines()
        self.assertLess(notebook.file.stat().st_size, 2100)
        self.assertEqual(pages[-1], heard[-1])
        self.assertRegex(pages[0], r'^\d\d/\d\d \d\d:\d\d:\d\d  line \d+, así de larga$')


class OneLife(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(unittest.mock.patch.object(adentro.importlib.metadata, 'version', lambda name: '2026.12.12'))
        self.enterContext(unittest.mock.patch.dict(os.environ))
        # He does not go out.
        for name in ('bring', 'gather'):
            self.enterContext(unittest.mock.patch.object(Wheels, name, lambda *_: False))
        self.ears = unittest.mock.Mock()
        self.he = Inside(str(self.home / 'casa'), '/bin/echo', self.ears, [unittest.mock.Mock(getName=lambda: 'con otra')])
        self.addCleanup(self.he.sleep)

    def knock(self, address):
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(address, timeout=5) as answer:
            return answer.read()

    def test_he_wakes_up_falls_asleep_and_wakes_up_again_in_the_same_place(self):
        self.assertEqual(self.he.news(), 'null')
        self.he.wake(0, 'despertalo', 'un-bagre://arriba')
        news = json.loads(self.he.news())
        self.assertEqual((news['toBeAdded'], news['coming'], news['resting']), (True, [], 0))
        self.assertIn(b'despertalo', self.knock(news['plugin'].replace('.json', '.js')))
        self.assertEqual(json.loads(self.knock(news['plugin']))['wake'], 'un-bagre://arriba')
        self.knock(news['plugin'].replace('plugin.json', 'hello?plugin=' + json.loads(self.knock(news['plugin']))['version']))
        self.assertFalse(json.loads(self.he.news())['toBeAdded'])
        since = time.monotonic()
        self.he.sleep()
        self.assertLess(time.monotonic() - since, 1)
        self.assertEqual(self.he.news(), 'null')
        # Bagracho remembers the address: it has to be the same one.
        port = int(news['plugin'].split(':')[2].split('/')[0])
        for _ in range(50):
            try:
                self.he.wake(port, 'despertalo', 'un-bagre://arriba')
                break
            except OSError:
                time.sleep(0.02)
        self.assertEqual(json.loads(self.he.news())['plugin'], news['plugin'])

    def test_he_can_bring_songs_in_every_way_and_run_javascript(self):
        self.he.wake(0, '', '')
        self.assertEqual([name for name, _ in self.he.fisherman.downloads.ways], ['sin JavaScript', 'con JavaScript', 'con otra'])
        self.assertEqual(adentro.pescador.runtimes(self.he.libraries.lib)['quickjs']['path'], str(self.home / 'casa/bin/qjs'))


if __name__ == '__main__':
    unittest.main()
