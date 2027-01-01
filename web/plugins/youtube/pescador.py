#!/usr/bin/env python3
"""
El pescador: brings songs from YouTube Music to Bagracho, on the very device where the app is open.

It is a small server that only this device can reach. The app asks it for songs through the plugin that goes with it
(plugin.json and plugin.js, served from here); it finds them with ytmusicapi and brings them with yt-dlp. No account is
used, and nothing goes through anybody else's computer.

    python3 pescador.py                 starts it
    python3 pescador.py prueba          tries every step, for when something does not work
    python3 pescador.py actualizar      brings the latest version of what it uses

Python 3.10 or later, on a phone (Termux) or on a computer. What it needs it installs in a folder of its own, ~/.bagracho.
"""

import argparse
import functools
import hmac
import importlib.metadata
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import webbrowser
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

VERSION = '1.0.0'
PORT = 8765
HERE = Path(__file__).resolve().parent
ON_TERMUX = 'com.termux' in os.environ.get('PREFIX', '')

DAY = 86_400
MB = 1_000_000


class Trouble(Exception):
    """What went wrong in the app's terms: one of its codes, a detail for the log and, when there is something better to
    say than what the code says, words for the person. They go after the name of the source: "YouTube Music: ..."."""

    def __init__(self, code, detail, words=None):
        super().__init__(detail)
        self.code, self.detail, self.words = code, detail, words


def explain(e):
    """Any failure as a [Trouble]. Neither library has codes of its own, so it goes by what they say."""
    if isinstance(e, Trouble):
        return e
    detail = re.sub(r'\x1b\[[0-9;]*m', '', f'{type(e).__name__}: {e}').replace('\n', ' ')[:400]
    said = detail.lower()

    def says(*words):
        return any(w in said for w in words)

    if says('not a bot', 'error 429', 'http 429', 'too many requests', 'rate-limited', 'try again later'):
        return Trouble('rate-limited', detail, 'YouTube pidió un respiro. Probá en un rato, o pasá de wifi a datos')
    if says('resolve', 'timed out', 'timeout', 'unreachable', 'connection', 'temporary failure', 'no address associated'):
        return Trouble('offline', detail, 'no llego a YouTube. Fijate si hay internet')
    # No sound among what it offers is not a song that is gone: it is YouTube having changed something.
    if not says('requested format') and says(
        'unavailable', 'not available', 'private video', 'been removed', 'members-only', 'confirm your age', 'premium', 'copyright', 'drm'
    ):
        return Trouble('unavailable', detail, 'ese tema no se puede traer')
    return Trouble('broken', detail, 'YouTube cambió algo y me estoy poniendo al día. Probá de nuevo en un minuto')


# ---- what it uses -----------------------------------------------------------------------------------------------------


def runtimes(lib):
    """Programs that can run YouTube's own JavaScript, which some formats take. yt-dlp does without, for now."""
    path = os.pathsep.join([str(lib / 'bin'), os.environ.get('PATH', '')])
    found = {name: shutil.which(program, path=path) for name, program in [('deno', 'deno'), ('node', 'node'), ('bun', 'bun')]}
    return {name: {'path': where} for name, where in found.items() if where}


class Libraries:
    """yt-dlp and ytmusicapi, in a folder of their own. YouTube changes every few weeks and they follow, so they are
    renewed often: the new ones are put together apart, and take the place of the old ones once they are all there."""

    def __init__(self, home):
        self.lib, self.next = home / 'lib', home / 'lib.next'

    def settle(self):
        """Puts the newest ones in place and makes them importable. Before anything of them is in use."""
        if (self.next / 'whole').exists():
            shutil.rmtree(self.lib, ignore_errors=True)
            self.next.rename(self.lib)
        if str(self.lib) not in sys.path:
            sys.path.insert(0, str(self.lib))

    def there(self):
        return (self.lib / 'whole').exists()

    def age(self):
        """Seconds since they were brought."""
        return time.time() - (self.lib / 'whole').stat().st_mtime if self.there() else float('inf')

    def version(self, folder=None):
        found = importlib.metadata.distributions(name='yt-dlp', path=[str(folder or self.lib)])
        return next((d.version for d in found), None)

    def bring(self):
        """Brings the latest ones; tells whether yt-dlp is another than the one in use."""
        shutil.rmtree(self.next, ignore_errors=True)
        self.pip('yt-dlp', 'ytmusicapi')
        [yt_dlp] = importlib.metadata.distributions(name='yt-dlp', path=[str(self.next)])
        # What solves YouTube's puzzles goes apart, and has to be the very version this yt-dlp was made for.
        solver = next((r.split(';')[0].strip() for r in yt_dlp.requires or [] if r.startswith('yt-dlp-ejs')), 'yt-dlp-ejs')
        self.pip(solver)
        if not ON_TERMUX and not runtimes(self.lib):
            try:
                self.pip('deno')
            except Trouble:
                pass  # It does without.
        (self.next / 'whole').touch()
        return self.version(self.next) != self.version()

    def pip(self, *packages):
        command = [sys.executable, '-m', 'pip', 'install', '--target', str(self.next), '--upgrade', '--no-cache-dir']
        command += ['--disable-pip-version-check', '--quiet', *packages]
        done = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False)
        if done.returncode != 0:
            last = (done.stderr.strip() or 'pip failed').splitlines()[-1]
            raise Trouble('broken', f'pip install {" ".join(packages)}: {last}')


# ---- what things are called -------------------------------------------------------------------------------------------

# What people add to a title that says nothing about the song: "(Video Oficial)", "| con letra", "- HD". On its own after a
# dash only what cannot be a name: there is a song called "Music", and another one called "Video".
_NOISE = r'(?:v[ií]deo|audio|clip|videoclip|lyrics?|letras?|con|official|oficial|music|visuali[sz]er|m/?v|hd|hq|4k|full|20\d\d)'
_SURE = r'(?:videoclip|lyrics|letras?|official|oficial|hd|hq|4k)'
NOISE = re.compile(rf'\s*(?:[(\[]\s*{_NOISE}(?:\s+{_NOISE})*\s*[)\]]|[-–—|•/]+\s*(?:{_NOISE}(?:\s+{_NOISE})+|{_SURE})\s*$)', re.I)
DASH = re.compile(r'\s+[-–—]\s+')
# "Olvídala - En Vivo": what comes after the dash is not the name of the song.
VERSION_WORDS = re.compile(
    r'^\W*(en vivo|live|remix|acoustic|ac[uú]stic[oa]|versi[oó]n|cover|karaoke|radio edit|extended|instrumental|remaster)', re.I
)
NOT_A_SONG = re.compile(r'karaoke|tutorial|c[oó]mo tocar|reacci[oó]n|entrevista|tr[aá]iler|cap[ií]tulo|podcast|\d+ horas?\b', re.I)
LEAST_WORDS = {'los', 'las', 'la', 'el', 'the', 'de', 'del', 'y', 'and', 'feat', 'ft', 'oficial', 'official', 'grupo', 'banda', 'topic', 'vevo'}


def telling_words(text):
    folded = unicodedata.normalize('NFD', text.lower())
    words = re.findall(r'\w+', ''.join(c for c in folded if not unicodedata.combining(c)))
    return {w for w in words if w not in LEAST_WORDS} or set(words)


def alike(name, others):
    """Whether [name] is one of [others], however each one writes it."""
    words = telling_words(name)
    return any(len(words & theirs) >= max(1, min(len(words), len(theirs)) * 0.6) for theirs in map(telling_words, others))


def signature(title, artists, upload):
    """Title and artists as a record would have them. In what people upload the artist is whoever did it, and the title
    carries the real one: "Gilda - No me arrepiento de este amor (Video Oficial)", by Cumbia del Recuerdo."""
    title = title.strip()
    while (clean := NOISE.sub('', title).strip()) and clean != title:
        title = clean
    artists = [re.sub(r'\s*(- topic|vevo|\boficial|\bofficial)$', '', a, flags=re.I).strip() or a for a in artists]
    parts = DASH.split(title)
    if len(parts) != 2 or not all(parts):
        return title, artists
    left, right = parts
    if alike(left, artists):
        return right, [left] if upload else artists
    if alike(right, artists):
        return left, [right] if upload else artists
    return (right, [left]) if upload and not VERSION_WORDS.match(right) else (title, artists)


def seconds(text):
    """ "3:31" as 211."""
    return functools.reduce(lambda total, part: total * 60 + int(part), text.split(':'), 0) if re.fullmatch(r'\d+(:\d\d)+', text or '') else None


# ---- what there is ----------------------------------------------------------------------------------------------------


class Music:
    """YouTube Music, as anybody sees it without an account."""

    # Songs of a list that are worth bringing: past this, it is a library.
    MOST = 300

    def __init__(self, api=None):
        self.api = api or self.line()
        self.hands, self.errands = ThreadPoolExecutor(12), ThreadPoolExecutor(4)

    @staticmethod
    def line():
        import requests
        from ytmusicapi import YTMusic

        session = requests.Session()
        # On its own it would wait for ever.
        session.request = functools.partial(session.request, timeout=(6, 12))
        return YTMusic(requests_session=session)

    def ask(self, question, *about, **options):
        """It answers in half a second or, now and then, refuses after ten: past two, it is asked again meanwhile."""
        waiting, refusal = set(), None
        for patience in (2, 2, 8):
            waiting.add(self.hands.submit(getattr(self.api, question), *about, **options))
            until = time.monotonic() + patience
            while waiting and (left := until - time.monotonic()) > 0:
                over, waiting = wait(waiting, timeout=left, return_when=FIRST_COMPLETED)
                for one in over:
                    try:
                        return one.result()
                    except (ValueError, OSError) as e:
                        refusal = e  # A page instead of an answer, or nobody there.
        if isinstance(refusal, ValueError):
            raise Trouble('rate-limited', f'{question}: a page instead of an answer', 'YouTube Music no quiso contestar. Probá en un rato')
        raise refusal or Trouble('timeout', f'{question}: no answer')

    def search(self, text):
        address = re.search(r'https?://\S+', text)
        if address:
            return self.open(address[0])
        # Records first and then what people upload: a lot of cumbia is only there.
        asked = [self.errands.submit(self.ask, 'search', text, filter=kind, limit=20) for kind in ('songs', 'videos')]
        # The app does not wait for long: whoever has not answered by now stays out.
        over, _ = wait(asked, timeout=5)
        if not any(one in over and not one.exception() for one in asked):
            raise next((one.exception() for one in over), None) or Trouble('timeout', 'search: no answer')
        records, uploads = (one.result() if one in over and not one.exception() else [] for one in asked)
        return {'tracks': self.tracks(records[:20] + uploads[: 10 if len(records) > 9 else 20])}

    def open(self, address):
        """What is at an address somebody shared: a song, a list, an album, an artist."""
        url = urlsplit(address)
        host = (url.hostname or '').removeprefix('www.').removeprefix('m.').removeprefix('music.')
        if host not in ('youtube.com', 'youtu.be'):
            raise Trouble('unavailable', f'not an address of YouTube: {host}', 'ese link no es de YouTube')
        query = parse_qs(url.query)
        path = [unquote(p) for p in url.path.split('/') if p]
        try:
            if 'list' in query:
                return self.playlist(query['list'][0], query.get('v', [None])[0])
            if host == 'youtu.be' and path:
                return self.song(path[0])
            if 'v' in query:
                return self.song(query['v'][0])
            if len(path) == 2 and path[0] in ('shorts', 'live', 'embed'):
                return self.song(path[1])
            if len(path) == 2 and path[0] == 'browse' and path[1].startswith('MPRE'):
                album = self.ask('get_album', path[1])
                return self.named(album['title'], album['tracks'], album.get('thumbnails'))
            if len(path) == 2 and path[0] in ('channel', 'browse') and path[1].startswith('UC'):
                return self.artist(path[1])
        except KeyError as e:
            # That is how the library says that the page is not the one it expected.
            raise Trouble('unavailable', f'{address}: {str(e)[:200]}', 'no pude abrir ese link. Si es una lista privada, ponela pública') from e
        raise Trouble('unavailable', f'nothing known at {address}', 'ese link no es de un tema, un disco ni una lista')

    def song(self, video):
        about = self.ask('get_song', video).get('videoDetails') or {}
        if not about.get('title'):
            raise Trouble('unavailable', f'no details of {video}', 'ese tema ya no está')
        kind = about.get('musicVideoType') or 'MUSIC_VIDEO_TYPE_UGC'
        song = {'videoId': video, 'title': about['title'], 'artists': [{'name': about.get('author', '')}], 'videoType': kind}
        return {'tracks': self.tracks([{**song, 'duration_seconds': int(about.get('lengthSeconds') or 0)}])}

    def playlist(self, name, video):
        if name in ('LM', 'LL', 'WL'):
            raise Trouble('unavailable', f'{name} is private', 'esa lista solo la ves vos. Pasá los temas a una pública')
        if name.startswith('RD'):
            return {'tracks': self.tracks(self.ask('get_watch_playlist', video, name, limit=50)['tracks']), 'list': {'name': 'Radio'}}
        found = self.ask('get_playlist', name, limit=self.MOST)
        return self.named(found['title'], found['tracks'][: self.MOST], None)

    def artist(self, channel):
        about = self.ask('get_artist', channel)
        songs = about.get('songs') or {}
        if songs.get('browseId'):
            return self.named(about['name'], self.ask('get_playlist', songs['browseId'], limit=100)['tracks'], None)
        if about.get('radioId'):
            return self.named(about['name'], self.ask('get_watch_playlist', playlistId=about['radioId'], limit=50)['tracks'], None)
        return self.named(about['name'], songs.get('results', []) + (about.get('videos') or {}).get('results', []), None)

    def similar(self, video, title, artist):
        """The radio YouTube would play after a song: of its own, or of any other, by its name."""
        found = []
        if video:
            try:
                found = self.ask('get_watch_playlist', videoId=video, radio=True, limit=50)['tracks']
            except Exception as e:
                if explain(e).code in ('offline', 'rate-limited') or not title:
                    raise
        if not found:
            first = next(iter(self.search(f'{title} {artist}'.strip())['tracks']), None)
            if not first:
                return {'tracks': []}
            video = first['id']
            found = self.ask('get_watch_playlist', videoId=video, radio=True, limit=50)['tracks']
        return {'tracks': [t for t in self.tracks(found) if t['id'] != video and self.for_a_dj(t)]}

    @staticmethod
    def for_a_dj(track):
        """Whether it is something to dance to, as far as its card tells."""
        return 75 <= track.get('durationSec', 200) <= 540 and not NOT_A_SONG.search(track['title'])

    def named(self, name, songs, cover):
        return {'tracks': self.tracks(songs, cover), 'list': {'name': name}}

    def tracks(self, songs, cover=None):
        """Songs as the app wants them, each one once."""
        found = {}
        for song in songs:
            if song.get('videoId') and song.get('title') and song['videoId'] not in found:
                found[song['videoId']] = self.track(song, cover)
        return list(found.values())

    @staticmethod
    def track(song, cover):
        video, kind = song['videoId'], song.get('videoType') or ''
        artists = [a['name'] for a in song.get('artists') or [] if a.get('name')]
        title, artists = signature(song['title'], artists, upload=kind.endswith('UGC'))
        pictures = song.get('thumbnails') or song.get('thumbnail') or cover or []
        pictures = [p['url'] for p in pictures if p.get('url', '').startswith('https://lh3.googleusercontent.com/')]
        # The cover of the record, in a size of use; of a video, the frame without the black bars.
        picture = re.sub(r'=w\d+-h\d+', '=w300-h300', pictures[-1]) if pictures else f'https://i.ytimg.com/vi/{video}/mqdefault.jpg'
        known = {
            'id': video,
            'title': title,
            'artists': artists,
            'album': (song.get('album') or {}).get('name') if isinstance(song.get('album'), dict) else song.get('album'),
            'durationSec': song.get('duration_seconds') or seconds(song.get('length') or song.get('duration')),
            'artworkUrl': picture,
            'playable': song.get('isAvailable') is not False,
            'credit': {'text': ', '.join(artists) or title, 'url': f'https://music.youtube.com/watch?v={video}'},
        }
        return {k: v for k, v in known.items() if v is not None}


# ---- bringing it ------------------------------------------------------------------------------------------------------


class Song:
    """One that was asked for, on its way, here, or lost."""

    def __init__(self, file=None):
        self.title, self.got, self.total, self.file, self.trouble = None, 0, None, file, None
        self.over = threading.Event()
        if file:
            self.over.set()


class Downloads:
    """Brings songs to a folder, two at a time, and keeps the latest ones: the app has its own copies."""

    WATCH = 'https://www.youtube.com/watch?v={}'
    # Opus as it is, which is what sounds best and every browser opens; then AAC; then whatever has sound.
    # Seconds to leave YouTube alone when it asks for it, and twice as many every time in a row.
    BREAK = 60
    FORMAT = 'ba[acodec=opus][protocol^=http]/ba[ext=m4a][protocol^=http]/ba[protocol^=http]/ba/18/w'
    TYPES = {'.webm': 'audio/webm', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.opus': 'audio/ogg'}
    KEPT = 300 * MB

    def __init__(self, folder, lib, tell=lambda *_: None, on_broken=lambda: None):
        self.folder, self.lib, self.tell, self.on_broken = folder, lib, tell, on_broken
        folder.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.songs = {f.stem: Song(f) for f in folder.iterdir() if f.suffix in self.TYPES}
        self.hands = ThreadPoolExecutor(2)
        self.mine = threading.local()
        self.quiet_until, self.breaks, self.resting = 0, 0, None

    def song(self, video):
        """The song's state; asking for it is what sets it off. One that was lost is tried again."""
        with self.lock:
            song = self.songs.get(video)
            if song and not song.trouble and (not song.file or song.file.exists()):
                return song
            # Insisting is the way to be kept out for longer.
            if song and song.trouble and time.time() < self.quiet_until:
                return song
            song = self.songs[video] = Song()
        self.hands.submit(self.bring, video, song)
        return song

    def busy(self):
        return any(not s.over.is_set() for s in list(self.songs.values()))

    def bring(self, video, song):
        since = time.monotonic()
        try:
            if time.time() < self.quiet_until:
                raise Trouble('rate-limited', 'taking a break', self.resting)
            song.file = self.fetch(self.WATCH.format(video), song)
            self.breaks = 0
            self.tidy(song.file)
            size = f'{song.file.stat().st_size / MB:.1f}'.replace('.', ',')
            self.tell(f'trajo «{song.title or video}», {size} MB en {time.monotonic() - since:.0f} s')
        except Exception as e:
            song.trouble = explain(e)
            if song.trouble.code == 'rate-limited' and time.time() >= self.quiet_until:
                self.quiet_until = time.time() + self.BREAK * 2 ** min(self.breaks, 4)
                self.breaks += 1
                self.resting = song.trouble.words
            # What comes after is advice for whoever uses yt-dlp by hand.
            self.tell(f'no pudo con «{song.title or video}»: {song.trouble.detail.split(". Use ")[0]}')
        song.over.set()
        if song.trouble and song.trouble.code == 'broken':
            self.on_broken()

    def fetch(self, address, song):
        self.mine.song = song
        info = self.downloader().extract_info(address, download=True)
        song.title = info.get('title')
        files = info.get('requested_downloads') or []
        if not files or not os.path.exists(files[0].get('filepath', '')):
            raise Trouble('unavailable', 'it is a live show, or too long', 'es un vivo, o es larguísimo')
        return Path(files[0]['filepath'])

    def downloader(self):
        """One per thread: getting it ready takes longer than using it."""
        if not hasattr(self.mine, 'downloader'):
            from yt_dlp import YoutubeDL

            self.mine.downloader = YoutubeDL(
                {
                    'format': self.FORMAT,
                    'outtmpl': {'default': str(self.folder / '%(id)s.%(ext)s')},
                    'cachedir': str(self.lib.parent / 'cache'),
                    'js_runtimes': runtimes(self.lib) or {'deno': {}},
                    'progress_hooks': [self.hook],
                    'logger': Quiet(),
                    'noplaylist': True,
                    'noprogress': True,
                    # Browsers open the files as they come: no need of ffmpeg.
                    'fixup': 'never',
                    'updatetime': False,
                    'max_filesize': 150 * MB,
                    'match_filter': lambda info, *, incomplete=False: 'it is live' if info.get('is_live') else None,
                    'socket_timeout': 15,
                    'retries': 3,
                }
            )
        return self.mine.downloader

    def hook(self, d):
        song = self.mine.song
        song.got = d.get('downloaded_bytes') or song.got
        song.total = d.get('total_bytes') or d.get('total_bytes_estimate') or song.total

    def tidy(self, latest):
        """The ones asked for longest ago leave first."""
        files = sorted((f for f in self.folder.iterdir() if f.is_file() and f != latest), key=lambda f: f.stat().st_mtime, reverse=True)
        held = latest.stat().st_size
        for f in files:
            held += f.stat().st_size
            if held > self.KEPT and time.time() - f.stat().st_mtime > 300:
                f.unlink(missing_ok=True)


class Quiet:
    """What yt-dlp has to say, for whoever asks with BAGRACHO_CHARLA=1."""

    def debug(self, text):
        if os.environ.get('BAGRACHO_CHARLA'):
            print('   ', text, file=sys.stderr, flush=True)

    info = warning = error = debug


# ---- answering the app ------------------------------------------------------------------------------------------------


class Door(ThreadingHTTPServer):
    """Only this device can knock, and only who knows the key is let in: any other page open in the browser could try."""

    daemon_threads = True

    def __init__(self, port, key, music, downloads, tell=lambda *_: None, on_hello=lambda plugin: None):
        self.key, self.music, self.downloads, self.tell, self.on_hello = key, music, downloads, tell, on_hello
        super().__init__(('127.0.0.1', port), Answer)
        self.origin = f'http://127.0.0.1:{self.server_port}'

    @property
    def address(self):
        return f'{self.origin}/{self.key}'

    def handle_error(self, request, client_address):
        pass  # The browser hung up.


class Answer(BaseHTTPRequestHandler):
    server_version, sys_version = 'Pescador', ''
    protocol_version = 'HTTP/1.1'
    timeout = 75

    def do_OPTIONS(self):
        self.reply(204, b'')

    def do_GET(self):
        url = urlsplit(self.path)
        # A page elsewhere could have its own name point here: it would carry that name.
        if self.headers.get('Host') not in (f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}'):
            return self.reply(403, b'')
        if url.path == '/':
            return self.reply(200, 'El pescador está andando. Volvé a Bagracho.'.encode(), 'text/plain; charset=utf-8')
        _, key, *rest = [unquote(p) for p in url.path.split('/')]
        if not hmac.compare_digest(key.encode(), self.server.key.encode()):
            return self.reply(403, b'')
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        try:
            match rest:
                case ['plugin.json' | 'plugin.js' as name]:
                    return self.plugin(name)
                case ['hello']:
                    self.server.on_hello(query.get('plugin', ''))
                    return self.json({'version': VERSION})
                case ['search']:
                    found = self.server.music.search(query.get('q', ''))
                    self.server.tell(f'buscó «{query.get("q", "")[:80]}»: {len(found["tracks"])} temas')
                    return self.json(found)
                case ['similar']:
                    found = self.server.music.similar(query.get('id'), query.get('title', ''), query.get('artist', ''))
                    self.server.tell(f'parecidos a «{query.get("title", "")[:80]}»: {len(found["tracks"])} temas')
                    return self.json(found)
                case ['song', video] if re.fullmatch(r'[\w-]{5,20}', video):
                    return self.song(video)
                case ['audio', video] if re.fullmatch(r'[\w-]{5,20}', video):
                    return self.audio(video)
            self.reply(404, b'')
        except ConnectionError:
            raise
        except Exception as e:
            trouble = explain(e)
            # Of a song that did not come, the downloads have already told.
            if rest[0] != 'song':
                self.server.tell(f'{rest[0]}: {trouble.detail}')
                if trouble.code == 'broken':
                    self.server.downloads.on_broken()
            self.json({'code': trouble.code, 'detail': trouble.detail, 'words': trouble.words}, 502)

    def plugin(self, name):
        text = (HERE / name).read_text('utf-8')
        text = text.replace('http://127.0.0.1:8765/la-llave', self.server.address).replace('http://127.0.0.1:8765', self.server.origin)
        how = 'abrí Termux y escribí bagre' if ON_TERMUX else 'abrí la terminal y corré pescador.py'
        self.reply(200, text.replace('prendelo de nuevo', how).encode(), 'application/json' if name.endswith('.json') else 'text/javascript')

    def song(self, video):
        """Answers as soon as it is over, and if not, once a second: how far it is."""
        song = self.server.downloads.song(video)
        song.over.wait(1)
        if song.trouble:
            raise song.trouble
        self.json({'here': song.over.is_set(), 'got': song.got, 'total': song.total})

    def audio(self, video):
        song = self.server.downloads.songs.get(video)
        if not song or not song.file or not song.file.exists():
            return self.reply(404, b'')
        os.utime(song.file)
        self.reply(200, song.file.read_bytes(), Downloads.TYPES.get(song.file.suffix, 'application/octet-stream'))

    def json(self, value, status=200):
        self.reply(status, json.dumps(value).encode(), 'application/json')

    def reply(self, status, body, kind=None):
        self.send_response(status)
        # Any page may read the answer: what keeps them out is the key.
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Cross-Origin-Resource-Policy', 'cross-origin')
        self.send_header('Cache-Control', 'no-store')
        if kind:
            self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


# ---- the program ------------------------------------------------------------------------------------------------------


def say(text=''):
    print(text, flush=True)


def note(text):
    say(f'  {time.strftime("%H:%M")}  {text}')


def key_of(home):
    """Made once: the app remembers the address it is in."""
    file = home / 'llave'
    if not file.exists():
        file.touch(mode=0o600)
        file.write_text(secrets.token_urlsafe(12))
    return file.read_text().strip()


def run(program, *about):
    """Runs one of Termux's small programs, where there is one; tells whether it worked."""
    try:
        return subprocess.run([program, *about], stdin=subprocess.DEVNULL, capture_output=True, timeout=10, check=False).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def show(address):
    """Opens an address in the person's browser."""
    return run('termux-open-url', address) if ON_TERMUX else webbrowser.open(address)


class Keeper:
    """Keeps the libraries fresh while the music goes on."""

    def __init__(self, libraries):
        self.libraries, self.downloads = libraries, None
        self.working = threading.Lock()
        self.tried = 0

    def routine(self):
        """Every few days, and for the next time it starts."""
        if self.libraries.age() > 3 * DAY:
            threading.Thread(target=self.renew, daemon=True).start()

    def repair(self):
        """Something stopped working: most of the time, a newer yt-dlp already knows about it."""
        if time.time() - self.tried > DAY / 4 and self.libraries.age() > DAY / 4:
            threading.Thread(target=self.renew, args=(True,), daemon=True).start()

    def renew(self, at_once=False):
        if not self.working.acquire(blocking=False):
            return
        try:
            self.tried = time.time()
            note('buscando una versión más nueva de lo que uso')
            if not self.libraries.bring() or not at_once:
                return
            note(f'hay una más nueva ({self.libraries.version(self.libraries.next)}): arranco de nuevo con esa')
            while self.downloads and self.downloads.busy():
                time.sleep(0.5)
            os.execv(sys.executable, [sys.executable, *sys.argv])
        except Exception as e:
            note(f'no pude actualizarme: {explain(e).detail}')
        finally:
            self.working.release()


def start(home, port, app):
    libraries = Libraries(home)
    libraries.settle()
    if not libraries.there():
        say('Preparando el pescador. Es una vez sola y tarda un minuto.')
        libraries.bring()
        libraries.settle()
    keeper = Keeper(libraries)
    downloads = keeper.downloads = Downloads(home / 'temas', libraries.lib, note, keeper.repair)
    # The version of the plugin the app has: if it is not this one, it has to be added again.
    added = home / 'sumado'
    plugin_version = json.loads((HERE / 'plugin.json').read_text('utf-8'))['version']
    try:
        door = Door(port, key_of(home), None, downloads, note, added.write_text)
    except OSError:
        sys.exit(f'El puerto {port} está ocupado. Lo más probable es que el pescador ya esté andando en otra ventana.')
    door.music = Music()
    # So that the first song does not wait for it.
    downloads.hands.submit(downloads.downloader)
    plugin = f'{door.address}/plugin.json'
    run('termux-wake-lock')
    say()
    say('  El pescador está andando. Dejalo abierto y volvé a Bagracho.')
    say('  Para cortarlo, Ctrl y C.')
    say()
    if not added.exists() or added.read_text() != plugin_version:
        # That page brings the app up to date first: the copy the browser keeps may not know about these links.
        if app and show(f'{app.rstrip("/")}/sumar.html#sumar={quote(plugin, safe="")}'):
            say('  Te abrí Bagracho para que lo sumes. Si no se abrió, pegá esto en «Sumar una fuente tuya»:')
        else:
            say('  Falta que Bagracho lo conozca. Pegá esto en «Sumar una fuente tuya»:')
        say(f'  {plugin}')
        say()
    keeper.routine()
    try:
        door.serve_forever()
    except KeyboardInterrupt:
        say('\n  Hasta la próxima.')
    finally:
        run('termux-wake-unlock')
        # Without waiting for what was on its way.
        os._exit(0)


def update(home):
    libraries = Libraries(home)
    say('Buscando lo último…')
    changed = libraries.bring()
    # They are put in place by the next one that starts: there may be one running on the old ones.
    say(f'{"Hay versión nueva" if changed else "Ya estaba al día"}: yt-dlp {libraries.version(libraries.next)}.')
    if changed:
        say('Si el pescador está prendido, cortalo y prendelo de nuevo.')


def check(home):
    """Every step of bringing a song, one by one. What fails is the part worth telling."""
    libraries = Libraries(home)
    libraries.settle()

    def step(name, f):
        since = time.monotonic()
        try:
            result = f()
            say(f'  bien  {name}: {result} ({time.monotonic() - since:.1f} s)')
            return True
        except Exception as e:
            say(f'  MAL   {name}: {explain(e).detail}')
            return False

    found = []

    def search():
        found.extend(Music().search('los palmeras olvidala')['tracks'])
        if not found:
            raise Trouble('broken', 'no songs')
        return f'{len(found)} temas, el primero «{found[0]["title"]}»'

    def bring():
        downloads = Downloads(home / 'temas', libraries.lib)
        song = Song()
        file = downloads.fetch(downloads.WATCH.format(found[0]['id']), song)
        size = file.stat().st_size
        file.unlink()
        return f'{size / MB:.1f} MB en {file.suffix[1:]}'

    say(f'Pescador {VERSION}, Python {sys.version.split()[0]}, yt-dlp {libraries.version() or "sin instalar"}')
    say(f'JavaScript: {", ".join(runtimes(libraries.lib)) or "ninguno (anda igual, pero conviene instalar deno)"}')
    fine = step('buscar', search) and step('traer el primero', bring)
    say('Todo en orden.' if fine else 'Si arriba dice MAL, probá «actualizar» y de nuevo «prueba».')
    sys.exit(0 if fine else 1)


def main():
    if sys.version_info < (3, 10):
        sys.exit('Hace falta Python 3.10 o más nuevo.')
    options = argparse.ArgumentParser(prog='bagre', description='Trae temas de YouTube Music a Bagracho.')
    options.add_argument('orden', nargs='?', choices=['arrancar', 'prueba', 'actualizar'], default='arrancar')
    options.add_argument('--app', help='dirección de Bagracho, para abrirlo la primera vez')
    options.add_argument('--puerto', type=int, default=PORT, help=argparse.SUPPRESS)
    asked = options.parse_args()
    home = Path(os.environ.get('BAGRACHO_CASA') or Path.home() / '.bagracho')
    home.mkdir(parents=True, exist_ok=True)
    remembered = home / 'app'
    if asked.app:
        remembered.write_text(asked.app.split('#')[0])
    try:
        if asked.orden == 'actualizar':
            update(home)
        elif asked.orden == 'prueba':
            check(home)
        else:
            start(home, asked.puerto, remembered.read_text() if remembered.exists() else None)
    except Trouble as e:
        sys.exit(f'No pude: {e.detail}')
    except KeyboardInterrupt:
        sys.exit(1)


if __name__ == '__main__':
    main()
