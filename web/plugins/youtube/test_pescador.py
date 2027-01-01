"""python3 -m unittest discover -s plugins/youtube. Nothing here reaches YouTube, nor needs anything installed."""

import json
import os
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import pescador
from pescador import Door, Downloads, Libraries, Music, Song, Trouble, explain, seconds, signature

UPLOAD, RECORD = True, False


class Names(unittest.TestCase):
    def test_what_people_upload_is_read_as_a_record(self):
        for title, channel, song, artist in [
            ('Gilda - No me Arrepiento de este Amor (Video Oficial)', 'CumbiaTube', 'No me Arrepiento de este Amor', 'Gilda'),
            ('EL GORDO LUIS - LE HACE FALTA UN BESO - CON LETRA', 'Cumbia y Cuarteto', 'LE HACE FALTA UN BESO', 'EL GORDO LUIS'),
            ('Mario Pereyra - Perdoname', 'Mario Pereyra Oficial', 'Perdoname', 'Mario Pereyra'),
            # The name of who sings at the end, as some do.
            ('Bombon Asesino - Alma Bella de Nilver Huárac', 'Alma Bella', 'Bombon Asesino', 'Alma Bella de Nilver Huárac'),
            # Nothing to tell one from the other: it stays as it is.
            ('LOS PALMERAS BOMBON ASESINO', 'Anonimus Musik', 'LOS PALMERAS BOMBON ASESINO', 'Anonimus Musik'),
            ('Olvídala - En Vivo', 'Los Palmeras', 'Olvídala - En Vivo', 'Los Palmeras'),
            ('BOMBON ASESINO - Los Palmeras - (REMIX) - Tomi Rocha', 'Tomi', 'BOMBON ASESINO - Los Palmeras - (REMIX) - Tomi Rocha', 'Tomi'),
            # Words that are noise somewhere else can be the song.
            ('The Buggles - Video Killed the Radio Star', 'Retro', 'Video Killed the Radio Star', 'The Buggles'),
            ('Madonna - Music', 'Retro', 'Music', 'Madonna'),
            ('Madonna - Music | HD', 'Retro', 'Music', 'Madonna'),
        ]:
            with self.subTest(title):
                self.assertEqual(signature(title, [channel], UPLOAD), (song, [artist]))

    def test_records_keep_their_names(self):
        self.assertEqual(signature('Olvídala (En Vivo)', ['Los Palmeras'], RECORD), ('Olvídala (En Vivo)', ['Los Palmeras']))
        self.assertEqual(signature('Los Palmeras - Olvídala [HD]', ['Los Palmeras', 'AXEL'], RECORD), ('Olvídala', ['Los Palmeras', 'AXEL']))
        self.assertEqual(signature('Ayer - Hoy', ['Karina'], RECORD), ('Ayer - Hoy', ['Karina']))

    def test_lengths(self):
        self.assertEqual([seconds(x) for x in ('3:31', '1:02:09', None, '', 'en vivo')], [211, 3729, None, None, None])


class Words(unittest.TestCase):
    def test_every_failure_has_the_code_the_app_expects(self):
        for said, code in [
            ('ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies', 'rate-limited'),
            ("Video unavailable. This content isn't available, try again later. The current session has been rate-limited", 'rate-limited'),
            ('ERROR: [youtube] x: Video unavailable. This video is private', 'unavailable'),
            ('ERROR: [youtube] x: Join this channel to get access to members-only content', 'unavailable'),
            ("HTTPSConnectionPool(host='music.youtube.com'): Failed to resolve", 'offline'),
            ('<urlopen error [Errno 101] Network is unreachable>', 'offline'),
            ('ERROR: [youtube] x: Requested format is not available. Use --list-formats', 'broken'),
            ('ERROR: unable to download video data: HTTP Error 403: Forbidden', 'broken'),
            ('ERROR: [youtube] x: Failed to extract any player response', 'broken'),
        ]:
            with self.subTest(said):
                self.assertEqual(explain(RuntimeError(said)).code, code)
        mine = Trouble('unavailable', 'x')
        self.assertIs(explain(mine), mine)


def card(video, title='Tema', **more):
    return {'videoId': video, 'title': title, 'artists': [{'name': 'Banda'}], 'videoType': 'MUSIC_VIDEO_TYPE_ATV', 'duration_seconds': 200, **more}


class Api:
    """Answers what it is told, by the name of the question, and writes down what it was asked."""

    def __init__(self, **answers):
        self.answers, self.asked = answers, []

    def __getattr__(self, question):
        def answer(*about, **options):
            self.asked.append((question, *about))
            result = self.answers[question]
            result = result(*about, **options) if callable(result) else result
            if isinstance(result, Exception):
                raise result
            return result

        return answer


class TheSea(unittest.TestCase):
    def test_records_come_first_and_each_song_once(self):
        pages = {'songs': [card('a'), card('b')], 'videos': [card('b'), card('c', videoType='MUSIC_VIDEO_TYPE_UGC', title='Gilda - Fuiste')]}
        found = Music(Api(search=lambda text, filter, limit: pages[filter])).search('x')['tracks']
        self.assertEqual([t['id'] for t in found], ['a', 'b', 'c'])
        self.assertEqual((found[2]['title'], found[2]['artists']), ('Fuiste', ['Gilda']))
        self.assertEqual(found[0]['credit']['url'], 'https://music.youtube.com/watch?v=a')

    def test_one_kind_is_enough_and_none_is_a_failure(self):
        def half(text, filter, limit):
            return [card('a')] if filter == 'videos' else KeyError('contents')

        self.assertEqual(len(Music(Api(search=half)).search('x')['tracks']), 1)
        with self.assertRaises(KeyError):
            Music(Api(search=KeyError('contents'))).search('x')

    def test_a_page_instead_of_an_answer_is_asked_again(self):
        tries = iter([json.JSONDecodeError('x', '', 0), [card('a')]])
        since = time.monotonic()
        self.assertEqual(Music(Api(search=lambda *_, **__: next(tries))).ask('search', 'x'), [card('a')])
        self.assertLess(time.monotonic() - since, 1)

    def test_nobody_waits_for_the_slow_half_of_a_search(self):
        def half(text, filter, limit):
            time.sleep(8 if filter == 'songs' else 0)
            return [card('a')]

        since = time.monotonic()
        self.assertEqual(len(Music(Api(search=half)).search('x')['tracks']), 1)
        self.assertLess(time.monotonic() - since, 6)

    def test_pages_and_more_pages_is_a_no(self):
        with self.assertRaises(Trouble) as caught:
            Music(Api(search=json.JSONDecodeError('x', '', 0))).ask('search', 'x')
        self.assertEqual(caught.exception.code, 'rate-limited')

    def test_one_that_hangs_does_not_hold_the_others(self):
        tries = iter([5, 0])

        def slow(*_, **__):
            time.sleep(next(tries))
            return [card('a')]

        since = time.monotonic()
        Music(Api(search=slow)).ask('search', 'x')
        self.assertLess(time.monotonic() - since, 3)

    def test_links(self):
        songs = {'tracks': [card('a')]}
        about = {'videoDetails': {'title': 'Fuiste', 'author': 'Gilda', 'lengthSeconds': '183'}}
        listed = {**songs, 'title': 'Una lista'}
        api = Api(get_song=about, get_playlist=listed, get_album=listed, get_watch_playlist=songs, get_artist={'name': 'Gilda', 'radioId': 'RDEM1'})
        music = Music(api)
        for link, asked, name in [
            ('https://music.youtube.com/watch?v=abc123&si=xyz', ('get_song', 'abc123'), None),
            ('Escuchá Fuiste en YouTube Music https://youtu.be/abc123?si=xyz', ('get_song', 'abc123'), None),
            ('https://www.youtube.com/shorts/abc123', ('get_song', 'abc123'), None),
            ('https://music.youtube.com/playlist?list=PL1&si=xyz', ('get_playlist', 'PL1'), 'Una lista'),
            ('https://www.youtube.com/watch?v=abc123&list=PL1', ('get_playlist', 'PL1'), 'Una lista'),
            ('https://music.youtube.com/watch?v=abc123&list=RDAMVMabc123', ('get_watch_playlist', 'abc123', 'RDAMVMabc123'), 'Radio'),
            ('https://music.youtube.com/browse/MPREb_1', ('get_album', 'MPREb_1'), 'Una lista'),
            ('https://music.youtube.com/channel/UC1', ('get_watch_playlist',), 'Gilda'),
        ]:
            with self.subTest(link):
                found = music.search(link)
                self.assertEqual(api.asked[-1], asked)
                self.assertEqual(found.get('list', {}).get('name'), name)
                self.assertEqual(len(found['tracks']), 1)
        for link in ('https://open.spotify.com/track/1', 'https://music.youtube.com/playlist?list=LM', 'https://music.youtube.com/explore'):
            with self.subTest(link), self.assertRaises(Trouble) as caught:
                music.search(link)
            self.assertEqual(caught.exception.code, 'unavailable')

    def test_a_private_list_says_what_to_do(self):
        with self.assertRaises(Trouble) as caught:
            Music(Api(get_playlist=KeyError("Unable to find 'contents'"))).search('https://music.youtube.com/playlist?list=PL1')
        self.assertIn('pública', caught.exception.words)

    def test_the_radio_leaves_out_what_is_not_to_dance(self):
        tracks = [
            card('seed'),
            card('a', length='3:31', duration_seconds=None),
            card('b', 'Fuiste (Karaoke)'),
            card('c', 'Enganchados', duration_seconds=3600),
            card('d', 'Separador', duration_seconds=12),
            card('e', isAvailable=False),
        ]
        api = Api(get_watch_playlist={'tracks': tracks})
        found = Music(api).similar('seed', 'Tema', 'Banda')['tracks']
        self.assertEqual([(t['id'], t['durationSec'], t['playable']) for t in found], [('a', 211, True), ('e', 200, False)])

    def test_the_radio_of_a_song_of_somebody_else_goes_by_its_name(self):
        api = Api(search=[card('found')], get_watch_playlist={'tracks': [card('found'), card('a')]})
        self.assertEqual([t['id'] for t in Music(api).similar(None, 'Fuiste', 'Gilda')['tracks']], ['a'])
        self.assertIn(('search', 'Fuiste Gilda'), api.asked)


class Bringing(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def downloads(self, fetch, **more):
        d = Downloads(self.folder / 'temas', self.folder / 'lib', **more)
        d.fetch = fetch
        return d

    def write(self, d, name, size=10):
        file = d.folder / name
        file.write_bytes(b'x' * size)
        return file

    def test_it_is_brought_once_and_kept(self):
        brought = []
        d = self.downloads(lambda address, song: brought.append(address) or self.write(d, 'abc123.webm'))
        first = d.song('abc123')
        self.assertIs(d.song('abc123'), first)
        self.assertTrue(first.over.wait(5))
        self.assertEqual(brought, ['https://www.youtube.com/watch?v=abc123'])
        # On another day, it is still there.
        self.assertTrue(Downloads(self.folder / 'temas', self.folder / 'lib').song('abc123').file)

    def test_one_that_was_lost_is_tried_again_and_the_mechanic_hears_about_it(self):
        broken = []
        d = self.downloads(lambda *_: (_ for _ in ()).throw(RuntimeError('HTTP Error 403')), on_broken=lambda: broken.append(1))
        first = d.song('abc123')
        first.over.wait(5)
        self.assertEqual(first.trouble.code, 'broken')
        self.assertIsNot(d.song('abc123'), first)
        d.songs['abc123'].over.wait(5)
        time.sleep(0.05)
        self.assertEqual(len(broken), 2)

    def test_when_youtube_asks_for_a_break_it_gets_one(self):
        tries = []

        def refuse(address, song):
            tries.append(address)
            raise RuntimeError('ERROR: Sign in to confirm you’re not a bot. Use --cookies')

        d = self.downloads(refuse)
        for video in ('abc123', 'abc123', 'def456', 'abc123'):
            song = d.song(video)
            self.assertTrue(song.over.wait(5))
            self.assertEqual((song.trouble.code, song.trouble.words[:7]), ('rate-limited', 'YouTube'))
        self.assertEqual(len(tries), 1)
        # Once it is over, one more try, and a longer break.
        d.quiet_until = 0
        d.song('def456').over.wait(5)
        self.assertEqual(len(tries), 2)
        self.assertGreater(d.quiet_until - time.time(), 110)

    def test_old_ones_leave_when_there_is_no_room(self):
        d = self.downloads(None)
        d.KEPT = 25
        old, recent, latest = (self.write(d, f'{n}.webm') for n in ('old', 'recent', 'latest'))
        for age, file in ((9000, old), (4000, recent)):
            os.utime(file, (time.time() - age,) * 2)
        d.tidy(latest)
        self.assertEqual({f.name for f in d.folder.iterdir()}, {'recent.webm', 'latest.webm'})

    def test_out_of_what_youtube_offers_it_takes_the_original_in_opus(self):
        try:
            from yt_dlp import YoutubeDL
        except ImportError:
            self.skipTest('yt-dlp is not installed')
        d = Downloads(self.folder / 'temas', self.folder / 'lib')

        def sound(name, codec, ext, rate, **more):
            return {
                **{'format_id': name, 'url': f'https://x.test/{name}', 'ext': ext, 'protocol': 'https'},
                **{'acodec': codec, 'vcodec': 'none', 'abr': rate, 'quality': 3, 'language': 'es', 'language_preference': 10, **more},
            }

        # As yt-dlp describes them: the compressed one ("drc") and the dubbed one are worth less whatever their size.
        offered = [
            sound('250', 'opus', 'webm', 65, quality=2),
            sound('251', 'opus', 'webm', 130),
            sound('251-drc', 'opus', 'webm', 131, quality=2.5),
            sound('251-dub', 'opus', 'webm', 132, language='en', language_preference=-1),
            sound('140', 'mp4a.40.2', 'm4a', 129),
            sound('234', 'mp4a.40.2', 'mp4', 128, protocol='m3u8_native'),
            {'format_id': '18', 'url': 'https://x.test/18', 'ext': 'mp4', 'acodec': 'mp4a.40.2', 'vcodec': 'avc1', 'protocol': 'https', 'tbr': 500},
        ]
        ydl = YoutubeDL({'format': d.FORMAT, 'quiet': True, 'simulate': True})

        def choose(formats):
            info = {'id': 'x', 'title': 'x', 'extractor': 'youtube', 'extractor_key': 'Youtube', 'formats': [dict(f) for f in formats]}
            return ydl.process_video_result(info, download=False)['format_id']

        self.assertEqual(choose(offered), '251')
        self.assertEqual(choose([f for f in offered if f['acodec'] != 'opus']), '140')
        self.assertEqual(choose(offered[-2:]), '234')
        self.assertEqual(choose(offered[-1:]), '18')


class Knocking(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.downloads = Downloads(folder / 'temas', folder / 'lib')
        self.hellos = []
        music = Music(Api(search=[card('a')]))
        self.door = Door(0, 'una-clave', music, self.downloads, on_hello=self.hellos.append)
        threading.Thread(target=self.door.serve_forever, daemon=True).start()
        self.addCleanup(self.door.server_close)
        self.addCleanup(self.door.shutdown)

    def ask(self, path, origin=None, **headers):
        """Status, headers and body, whatever it answers."""
        request = urllib.request.Request(f'{origin or self.door.origin}{path}', headers={k.replace('_', '-'): v for k, v in headers.items()})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(request, timeout=5) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def test_only_who_knows_the_key_comes_in(self):
        self.assertEqual(self.ask('/una-clave/hello?plugin=1.0.0')[0], 200)
        self.assertEqual(self.hellos, ['1.0.0'])
        for path in ('/otra/hello', '//hello', '/una-clav/hello', '/una-clave2/hello'):
            self.assertEqual(self.ask(path)[0], 403, path)
        # Another site whose name points to this device.
        self.assertEqual(self.ask('/una-clave/hello', Host=f'malo.com:{self.door.server_port}')[0], 403)
        # Whoever looks without it sees that it is on, and no key.
        status, _, body = self.ask('/')
        self.assertEqual(status, 200)
        self.assertNotIn(b'una-clave', body)

    def test_the_plugin_knows_where_it_came_from(self):
        manifest = json.loads(self.ask('/una-clave/plugin.json')[2])
        self.assertEqual(manifest['hosts'][0], self.door.origin)
        code = self.ask('/una-clave/plugin.js')[2].decode()
        self.assertIn(f"const HOME = '{self.door.address}'", code)
        self.assertIn('abrí la terminal y corré pescador.py', code)
        # It tells which one it is, so that an old one can be told from this.
        self.assertIn(f"const VERSION = '{manifest['version']}'", code)
        for left in ('la-llave', ':8765', 'prendelo de nuevo'):
            self.assertNotIn(left, code)

    def test_a_song_from_start_to_end(self):
        go = threading.Event()

        def fetch(address, song):
            song.got, song.total = 1, 4
            go.wait(5)
            file = self.downloads.folder / 'abc123.webm'
            file.write_bytes(b'opus')
            return file

        self.downloads.fetch = fetch
        self.assertEqual(json.loads(self.ask('/una-clave/song/abc123')[2]), {'here': False, 'got': 1, 'total': 4})
        self.assertEqual(self.ask('/una-clave/audio/abc123')[0], 404)
        go.set()
        self.assertTrue(json.loads(self.ask('/una-clave/song/abc123')[2])['here'])
        status, headers, body = self.ask('/una-clave/audio/abc123')
        self.assertEqual((status, headers['Content-Type'], body), (200, 'audio/webm', b'opus'))
        self.assertEqual(headers['Access-Control-Allow-Origin'], '*')

    def test_what_goes_wrong_is_told_in_the_terms_of_the_app(self):
        self.downloads.fetch = lambda *_: (_ for _ in ()).throw(RuntimeError('ERROR: Video unavailable'))
        status, _, body = self.ask('/una-clave/song/abc123')
        self.assertEqual(status, 502)
        self.assertEqual(json.loads(body)['code'], 'unavailable')

    def test_nothing_else_can_be_asked_for(self):
        for path in ('/una-clave/audio/..%2F..%2Fllave', '/una-clave/song/a;rm', '/una-clave/pescador.py', '/una-clave/', '/una-clave/audio/nada12'):
            self.assertEqual(self.ask(path)[0], 404, path)


class Freshness(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.libraries = Libraries(self.home)
        self.brought = []
        self.libraries.pip = self.pip

    def pip(self, *packages, version='2026.12.12'):
        self.brought.append(packages)
        folder = self.libraries.next / f'yt_dlp-{version}.dist-info'
        folder.mkdir(parents=True, exist_ok=True)
        requires = "Requires-Dist: yt-dlp-ejs==0.9.0; extra == 'default'"
        (folder / 'METADATA').write_text(f'Metadata-Version: 2.1\nName: yt-dlp\nVersion: {version}\n{requires}\n')

    def test_the_solver_is_the_one_yt_dlp_asks_for(self):
        self.assertTrue(self.libraries.bring())
        self.assertEqual(self.brought[:2], [('yt-dlp', 'ytmusicapi'), ('yt-dlp-ejs==0.9.0',)])
        self.libraries.settle()
        self.assertTrue(self.libraries.there())
        self.assertEqual(self.libraries.version(), '2026.12.12')
        self.assertFalse(self.libraries.bring())

    def test_an_update_cut_short_changes_nothing(self):
        self.libraries.bring()
        self.libraries.settle()

        def cut(*_):
            self.pip(version='2027.1.1')
            raise Trouble('broken', 'no network')

        self.libraries.pip = cut
        with self.assertRaises(Trouble):
            self.libraries.bring()
        self.libraries.settle()
        self.assertEqual(self.libraries.version(), '2026.12.12')


if __name__ == '__main__':
    unittest.main()
