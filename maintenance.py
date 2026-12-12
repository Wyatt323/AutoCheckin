"""Local-only storage operations. No Telegram clients are created here."""
import contextlib
import datetime as dt
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import zipfile

ROOT = Path(os.environ.get('AUTOCHECKIN_DATA_DIR') or Path(__file__).parent).resolve()
POSTGRES = bool(os.environ.get('DATABASE_URL') or os.environ.get('PGHOST'))
UID = r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}'
FILES = {'.login-history.json', 'config.json', '.automation-state.json', '.red-packet-state.json', '.checkin-schedule-state.json',
         '.web-users.json', '.admin-profile.json', '.system-settings.json', '.personal-settings.json',
         '.notifications.json', '.health-state.json', '.ui-order.json', '.maintenance.json'}


def connect():
    if not POSTGRES:
        return contextlib.nullcontext()
    import psycopg
    return psycopg.connect(os.environ.get('DATABASE_URL', ''), connect_timeout=10)


def workspaces():
    yield '', ROOT
    users = ROOT / '.user-workspaces'
    if users.is_dir() and not users.is_symlink():
        for directory in users.iterdir():
            if re.fullmatch(UID, directory.name) and not directory.is_symlink() and directory.is_dir():
                yield f'tenant:{directory.name}:', directory


def allowed(name):
    relative = re.sub(rf'^\.user-workspaces/{UID}/', '', name)
    return (relative in FILES or relative == 'logs/run-history.json' or
            re.fullmatch(r'[\w.-]+\.session(?:-pending)?', relative) or
            re.fullmatch(r'\.(?:account-profiles|bot-discovery)/[a-f0-9]{64}\.json', relative) or
            re.fullmatch(rf'\.cleanup-jobs/{UID}\.(?:json|xlsx)', relative))


def files():
    for _, directory in workspaces():
        for folder in ('', 'logs', '.account-profiles', '.bot-discovery', '.cleanup-jobs'):
            base = directory / folder
            if base.is_symlink() or not base.is_dir():
                continue
            for file in base.iterdir():
                if not file.is_symlink() and file.is_file() and allowed(file.relative_to(ROOT).as_posix()):
                    yield file


def snapshot(file):
    # SQLite's backup API includes committed WAL data, without reading auth keys.
    with contextlib.closing(sqlite3.connect(file.as_uri() + '?mode=ro', uri=True, timeout=2)) as source, \
            contextlib.closing(sqlite3.connect(':memory:')) as dest:
        source.backup(dest, pages=128)
        if dest.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('invalid session')
        return dest.serialize()


class PipeWriter:
    # Windows anonymous pipes can report a non-advancing tell(). Let zipfile
    # count bytes itself rather than putting incorrect offsets in the index.
    def write(self, data):
        return sys.stdout.buffer.write(data)

    def flush(self):
        sys.stdout.buffer.flush()


def pack():
    with zipfile.ZipFile(PipeWriter(), 'w', compression=zipfile.ZIP_DEFLATED, strict_timestamps=False) as archive:
        with connect() as db:
            if db:
                db.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
                with db.cursor(name='backup') as cur, archive.open('documents.jsonl', 'w', force_zip64=True) as out:
                    cur.execute('SELECT json_build_array(key,value,updated_at)::text FROM autocheckin_documents')
                    for row, in cur:
                        out.write(row.encode() + b'\n')
        for file in files():
            name = file.relative_to(ROOT).as_posix()
            if file.suffix == '.session' and file.stat().st_size:
                archive.writestr(name, snapshot(file))
            else:
                archive.write(file, name)
        archive.writestr('manifest.json', json.dumps({'version': 1, 'postgres': POSTGRES}))


def restore(archive_path, destination):
    # Never overwrite a running installation or extract untrusted archive paths.
    target = Path(destination).resolve()
    if target.exists() or not target.parent.is_dir():
        raise ValueError('new directory required')
    with zipfile.ZipFile(archive_path) as archive, connect() as db:
        manifest = json.loads(archive.read('manifest.json'))
        if manifest != {'version': 1, 'postgres': POSTGRES} or archive.testzip() is not None:
            raise ValueError('archive format or storage mode mismatch')
        if db:
            db.execute('CREATE TABLE IF NOT EXISTS autocheckin_documents (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())')
            db.execute('LOCK TABLE autocheckin_documents IN ACCESS EXCLUSIVE MODE NOWAIT')
            if db.execute('SELECT 1 FROM autocheckin_documents LIMIT 1').fetchone():
                raise ValueError('database not empty')
            with archive.open('documents.jsonl') as stream:
                for line in stream:
                    db.execute('INSERT INTO autocheckin_documents SELECT doc->>0,doc->1,(doc->>2)::timestamptz FROM (SELECT %s::jsonb AS doc) t', (line.decode(),))
            if not db.execute("SELECT 1 FROM autocheckin_documents WHERE key='config'").fetchone():
                raise ValueError('missing configuration')
        elif 'config.json' not in archive.namelist():
            raise ValueError('missing configuration')
        target.mkdir(mode=0o700)
        for name in archive.namelist():
            if name in ('manifest.json', 'documents.jsonl'):
                continue
            if not allowed(name) or not (target / name).resolve().is_relative_to(target):
                raise ValueError('invalid entry')
            path = target / name
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with path.open('xb') as out, archive.open(name) as source:
                while block := source.read(1024 * 1024):
                    out.write(block)


def disposable(job):
    return (job.get('phase') in ('completed', 'failed', 'partial', 'cancelled', 'interrupted') and
            not any(job.get(k) for k in ('restorePending', 'pendingRestoreId', 'pendingRestoreMembers')))


def inspect(days, remove):
    cutoff = dt.datetime.now(dt.timezone.utc).timestamp() - days * 86400
    items = []
    with connect() as db:
        if db:
            db.execute("SET LOCAL statement_timeout = '30s'")
            rows = db.execute("SELECT key, value - 'candidates' FROM autocheckin_documents WHERE key LIKE %s AND updated_at < to_timestamp(%s)", ('%cleanup-job:%', cutoff))
            for key, job in rows:
                match = re.fullmatch(rf'(?:tenant:({UID}):)?cleanup-job:({UID})', key)
                if not match or not disposable(job):
                    continue
                user, job_id = match.groups()
                directory = ROOT / '.user-workspaces' / user if user else ROOT
                items.append((key, directory / '.cleanup-jobs' / job_id))
        else:
            for file in files():
                if file.parent.name == '.cleanup-jobs' and file.suffix == '.json' and file.stat().st_mtime < cutoff:
                    try:
                        if disposable(json.loads(file.read_bytes())):
                            items.append((None, file.with_suffix('')))
                    except (ValueError, AttributeError):
                        pass
        if remove:
            for key, stem in items:
                if stem.parent.resolve() != stem.parent:
                    continue
                if db and not db.execute('DELETE FROM autocheckin_documents WHERE key=%s AND updated_at < to_timestamp(%s)', (key, cutoff)).rowcount:
                    continue
                for suffix in ('.xlsx', '.json'):
                    stem.with_suffix(suffix).unlink(missing_ok=True)
        db_size = db.execute("SELECT pg_total_relation_size('autocheckin_documents')").fetchone()[0] if db else 0
    sizes = {'sessions': 0, 'reports': 0, 'other': 0}
    for file in files():
        key = 'sessions' if file.suffix == '.session' else 'reports' if file.parent.name == '.cleanup-jobs' else 'other'
        sizes[key] += file.stat().st_size
    print(json.dumps(dict(sizes, postgres=db_size, eligible=len(items), removed=remove)))


if __name__ == '__main__':
    os.umask(0o077)
    if sys.argv[1] == 'pack':
        pack()
    elif sys.argv[1] == 'restore':
        restore(*sys.argv[2:])
    elif sys.argv[1] in ('inspect', 'clean'):
        inspect(int(sys.argv[2]), sys.argv[1] == 'clean')
