"""
The fisherman inside the app for Android. `Fisherman.kt` calls what is here, and hears back through its `Ears`.

What changes without a terminal around: the libraries come with the app, and no pip to renew them; the program that runs
JavaScript comes with it too; and what he says goes to a notebook, for the screen and for finding out what went wrong.
"""

import hashlib
import importlib.metadata
import io
import json
import os
import re
import shutil
import sys
import threading
import time
import urllib.request
import zipfile
from pathlib import Path

import pescador
from pescador import MB, Fisherman, Libraries, Trouble


class Wheels(Libraries):
    """The ones that came with the app, until there are newer ones: those are taken from where pip takes them."""

    INDEX = 'https://pypi.org/pypi/{}/json'

    def __init__(self, home):
        super().__init__(home)
        self.looked = home / 'al-dia'
        self.came = {name: importlib.metadata.version(name) for name in self.PROJECTS}

    def settle(self):
        # With a new version of the app may come newer ones than those that were brought before.
        if self.there() and order(super().version()) <= order(self.came['yt-dlp']):
            shutil.rmtree(self.lib)
            self.forget()
        super().settle()

    def version(self, folder=None, project='yt-dlp'):
        return super().version(folder, project) or (None if folder else self.came[project])

    def age(self):
        return time.time() - self.looked.stat().st_mtime if self.looked.exists() else float('inf')

    def gather(self):
        latest = {project: self.about(project) for project in self.PROJECTS}
        self.looked.touch()
        if all(about['info']['version'] == self.version(project=project) for project, about in latest.items()):
            return
        solver = next((r for r in latest['yt-dlp']['info']['requires_dist'] or [] if r.startswith('yt-dlp-ejs==')), 'yt-dlp-ejs')
        for about in (*latest.values(), self.about(solver.split(';')[0].strip().replace('==', '/'))):
            self.unpack(about)

    def about(self, project):
        with urllib.request.urlopen(self.INDEX.format(project), timeout=20) as answer:
            return json.load(answer)

    def unpack(self, about):
        info = about['info']
        needs = re.search(r'>=\s*3\.(\d+)', info.get('requires_python') or '')
        if needs and int(needs[1]) > sys.version_info.minor:
            raise Trouble('broken', f'{info["name"]} {info["version"]} needs Python 3.{needs[1]}: it takes a new version of the app')
        wheel = next((f for f in about['urls'] if f['filename'].endswith('-none-any.whl')), None)
        if not wheel:
            raise Trouble('broken', f'{info["name"]} {info["version"]} has nothing for a phone')
        with urllib.request.urlopen(wheel['url'], timeout=60) as answer:
            data = answer.read()
        if hashlib.sha256(data).hexdigest() != wheel['digests']['sha256']:
            raise Trouble('broken', f'{wheel["filename"]} did not arrive whole')
        with zipfile.ZipFile(io.BytesIO(data)) as files:
            files.extractall(self.next)


def order(version):
    """So that 2026.9.1 goes before 2026.12.12."""
    return [int(part) for part in re.findall(r'\d+', version or '0')]


class Notebook:
    """What he has been saying, with the day and the time. The latest part, also across one start and the next."""

    MOST = 200_000

    def __init__(self, file, heard):
        self.file, self.heard, self.lock = file, heard, threading.Lock()

    def write(self, text):
        line = f'{time.strftime("%d/%m %H:%M:%S")}  {text}'
        with self.lock:
            if self.file.exists() and self.file.stat().st_size > self.MOST:
                lines = self.file.read_text('utf-8', 'replace').splitlines()
                self.file.write_text('\n'.join(lines[len(lines) // 2 :]) + '\n', 'utf-8')
            with self.file.open('a', encoding='utf-8') as pages:
                pages.write(line + '\n')
        self.heard(line)


class OtherNet:
    """A way of bringing songs that is not yt-dlp: who finds where the sound is lives in Kotlin (Nets.kt), and what it finds
    is brought from here."""

    # YouTube gives a file at once only if it is asked for in parts.
    PART = 5 * MB

    def __init__(self, net, folder):
        self.net, self.folder = net, folder

    def __call__(self, video, song):
        found = json.loads(self.net.find(video))
        song.title = found.get('title')
        file = self.folder / f'{video}.{found["ext"]}'
        part = file.with_suffix(f'{file.suffix}.otra')
        try:
            with part.open('wb') as out:
                while song.total is None or song.got < song.total:
                    self.scoop(found, song, out)
            part.rename(file)
        finally:
            part.unlink(missing_ok=True)
        return file

    def scoop(self, found, song, out):
        last = song.got + self.PART - 1
        wanted = urllib.request.Request(found['url'], headers={**found.get('headers', {}), 'Range': f'bytes={song.got}-{last}'})
        with urllib.request.urlopen(wanted, timeout=15) as answer:
            whole = re.search(r'/(\d+)$', answer.headers.get('Content-Range') or '')
            if not whole and song.got:
                raise Trouble('broken', 'it stopped giving the song in parts')
            song.total = int(whole[1] if whole else answer.headers['Content-Length'])
            before = song.got
            while data := answer.read(65536):
                out.write(data)
                song.got += len(data)
        if song.got == before:
            raise Trouble('broken', 'nothing came')


class Inside:
    """He, his house and his notebook, for as long as the app lives. He can be woken up and put to sleep many times."""

    def __init__(self, house, javascript, ears, nets):
        self.house, self.ears = Path(house), ears
        self.house.mkdir(parents=True, exist_ok=True)
        self.spare = [(net.getName(), OtherNet(net, self.house / 'temas')) for net in nets]
        self.notebook = Notebook(self.house / 'bitacora.txt', ears.line)
        self.fisherman = None
        self.checking = threading.Lock()
        # yt-dlp looks for it by its name. Where the app is changes with every version of it.
        tools = self.house / 'bin'
        tools.mkdir(exist_ok=True)
        (tools / 'qjs').unlink(missing_ok=True)
        (tools / 'qjs').symlink_to(javascript)
        os.environ['PATH'] = f'{tools}{os.pathsep}{os.environ.get("PATH", "")}'
        self.libraries = Wheels(self.house)
        try:
            self.libraries.settle()
        except Trouble as e:
            self.notebook.write(e.detail)

    def wake(self, port, again, link):
        """Opens the door and comes back. What takes time goes on by itself. [again] and [link] are how to wake him up, for
        when Bagracho finds nobody here."""
        self.fisherman = Fisherman(self.house, self.notebook.write, port, self.libraries, self.spare, again=again, wake=link)
        threading.Thread(target=self.work, args=(self.fisherman,), name='pescador', daemon=True).start()
        self.notebook.write(f'prendido, con yt-dlp {self.libraries.version()}')

    def work(self, fisherman):
        try:
            fisherman.work()
        except Exception as e:
            self.notebook.write(f'se cayó: {type(e).__name__}: {e}')
            self.ears.fell(f'{type(e).__name__}: {e}')
        finally:
            fisherman.door.server_close()

    def sleep(self):
        if self.fisherman:
            self.fisherman.door.shutdown()
            self.fisherman = None
            self.notebook.write('apagado')

    def news(self):
        """How things are, for the screen: JSON."""
        f = self.fisherman
        if not f:
            return 'null'
        coming = [{'title': s.title, 'percent': round(100 * s.got / s.total) if s.total else None} for s in f.downloads.coming()]
        return json.dumps(
            {
                'plugin': f.plugin,
                'toBeAdded': f.to_be_added(),
                'coming': coming,
                'quiet': round(time.monotonic() - f.door.heard),
                'resting': max(0, round(f.downloads.quiet_until - time.time())),
                'version': self.libraries.version(),
            }
        )

    def check(self):
        """Tries every step. True if a song can be brought."""
        with self.checking:
            self.notebook.write('prueba')
            fine = pescador.check(self.house, self.libraries, self.notebook.write, self.spare)
            self.notebook.write('anda' if fine else 'no anda')
            return fine

    def pages(self):
        """The notebook, as it is."""
        return self.notebook.file.read_text('utf-8', 'replace') if self.notebook.file.exists() else ''
