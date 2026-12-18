import os, sqlite3, time
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(os.environ.get('GTP_DATA', 'data')).resolve()
SCHEMA = '''
CREATE TABLE IF NOT EXISTS listings(id TEXT PRIMARY KEY, direction TEXT, region_code TEXT, currency TEXT, price INTEGER, canonical TEXT UNIQUE, source_url TEXT UNIQUE, checked TEXT, active INTEGER, payload TEXT);
CREATE INDEX IF NOT EXISTS pool ON listings(direction,region_code,currency,active);
CREATE TABLE IF NOT EXISTS twitch_accounts(id TEXT PRIMARY KEY, login TEXT, access TEXT, refresh TEXT, enabled INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS viewers(id TEXT PRIMARY KEY, nick TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS game_settings(owner TEXT, direction TEXT, config TEXT, PRIMARY KEY(owner,direction));
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, owner TEXT, direction TEXT, currency TEXT, mode TEXT, channel TEXT, pool TEXT, target INTEGER, duration INTEGER, command TEXT, layout TEXT, overlay TEXT UNIQUE, state TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS session_owner ON sessions(owner,mode,direction,created);
CREATE TABLE IF NOT EXISTS rounds(id TEXT PRIMARY KEY, session TEXT REFERENCES sessions(id), seq INTEGER, listing TEXT REFERENCES listings(id), snapshot TEXT, price INTEGER, started INTEGER, deadline INTEGER, status TEXT, UNIQUE(session,seq), UNIQUE(session,listing));
CREATE TABLE IF NOT EXISTS viewer_guesses(round TEXT REFERENCES rounds(id), actor TEXT, nick TEXT, amount INTEGER, accepted INTEGER, PRIMARY KEY(round,actor));
CREATE TABLE IF NOT EXISTS scores(round TEXT, actor TEXT, points INTEGER, error REAL, delta INTEGER, streak INTEGER, PRIMARY KEY(round,actor), FOREIGN KEY(round,actor) REFERENCES viewer_guesses(round,actor));
CREATE INDEX IF NOT EXISTS score_actor ON scores(actor);
CREATE VIEW IF NOT EXISTS leaderboards AS SELECT s.channel,sc.actor,SUM(sc.points) points,COUNT(*) answers,AVG(MAX(0,100-sc.error)) accuracy,MAX(sc.points) best,MAX(sc.streak) streak FROM scores sc JOIN rounds r ON r.id=sc.round JOIN sessions s ON s.id=r.session WHERE s.mode='twitch' AND sc.actor LIKE 'v:%' GROUP BY s.channel,sc.actor;
'''

def init():
    ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    with sqlite3.connect(ROOT/'game.db') as c:
        c.execute('PRAGMA journal_mode=WAL')
        c.executescript(SCHEMA)

def now():
    return time.time_ns()//1_000_000

@contextmanager
def db(write=False):
    c = sqlite3.connect(ROOT/'game.db',timeout=12,isolation_level=None)
    c.row_factory = sqlite3.Row
    c.execute('PRAGMA foreign_keys=ON')
    try:
        c.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        yield c
        c.commit()
    except BaseException:
        c.rollback()
        raise
    finally:
        c.close()
