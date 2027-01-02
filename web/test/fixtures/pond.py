"""
The fisherman with a pond instead of the sea: the real server (plugins/youtube/pescador.py) and the real reading of what
YouTube Music answers, over songs that are files in a folder. Used by the tests of the app.

    python3 test/fixtures/pond.py <folder with songs.json and the files>

It says the plugin's address and goes on until it is killed.
"""

import json
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'plugins/youtube'))
import pescador  # noqa: E402


class Pond:
    """Answers with the shapes of ytmusicapi 1.12, copied from real answers."""

    def __init__(self, songs):
        self.songs = songs

    def card(self, song):
        return {
            'videoId': song['id'],
            'title': song['title'],
            'artists': [{'name': song['artist'], 'id': None}],
            'duration': None,
            'duration_seconds': song['seconds'],
            'videoType': song.get('kind', 'MUSIC_VIDEO_TYPE_ATV'),
            'isAvailable': True,
            'thumbnails': [],
        }

    def search(self, text, filter=None, limit=20):
        records = filter == 'songs'
        words = text.lower().split()
        found = [s for s in self.songs if all(w in f'{s["title"]} {s["artist"]}'.lower() for w in words)]
        return [self.card(s) for s in found if s.get('kind', '').endswith('UGC') != records]

    def get_watch_playlist(self, videoId=None, playlistId=None, limit=25, radio=False):
        rest = [s for s in self.songs if s['id'] != videoId]
        first = [s for s in self.songs if s['id'] == videoId]
        # In a radio the length is written out, and the picture goes by another name.
        cards = [{**self.card(s), 'length': f'{s["seconds"] // 60}:{s["seconds"] % 60:02}', 'duration_seconds': None} for s in first + rest]
        return {'tracks': cards, 'playlistId': playlistId or f'RDAMVM{videoId}'}

    def get_playlist(self, name, limit=100):
        if name != 'PLbailanta':
            raise KeyError("Unable to find 'contents'")
        # Lists have holes: videos that somebody deleted.
        gone = {'videoId': None, 'title': 'Song deleted', 'artists': [], 'isAvailable': False}
        return {'title': 'Bailanta del sábado', 'trackCount': len(self.songs) + 1, 'tracks': [gone, *map(self.card, self.songs)]}


class Bucket(pescador.Downloads):
    """Takes about a second to bring a song, and tells how far it is."""

    pond = None

    def __init__(self, *about):
        super().__init__(*about)
        self.ways = [('del estanque', self.scoop)]

    def scoop(self, video, song):
        source = next(self.pond.glob(f'{video}.*'), None)
        if not source:
            raise RuntimeError('ERROR: [youtube] Video unavailable')
        whole = source.read_bytes()
        song.total = len(whole)
        for part in range(1, 5):
            time.sleep(0.25)
            song.got = len(whole) * part // 4
        file = self.folder / source.name
        file.write_bytes(whole)
        return file


if __name__ == '__main__':
    Bucket.pond = Path(sys.argv[1])
    music = pescador.Music(Pond(json.loads((Bucket.pond / 'songs.json').read_text('utf-8'))))
    with tempfile.TemporaryDirectory() as folder:
        downloads = Bucket(Path(folder), Path(folder), lambda text: print(text, file=sys.stderr, flush=True))
        port = int(sys.argv[2]) if len(sys.argv) > 2 else 0
        door = pescador.Door(port, 'la-clave-de-prueba', music, downloads, downloads.tell, again='soplá tres veces', wake='un-bagre://arriba')
        print(f'{door.address}/plugin.json', flush=True)
        door.serve_forever()
