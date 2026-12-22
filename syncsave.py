"""SyncSave's laptop service. Python 3.9+, standard library only."""
import argparse
import base64
import contextlib
import hashlib
import json
import mimetypes
import os
from pathlib import Path, PurePosixPath
import secrets
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
import urllib.parse
import webbrowser
import zipfile
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WEB = Path(__file__).resolve().parent / "web"
LOCK = threading.Lock()
invite = {}
seen = {}


class Problem(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


@contextlib.contextmanager
def database():
    with contextlib.closing(sqlite3.connect(DATA / "catalog.db", timeout=30)) as db:
        db.row_factory = sqlite3.Row
        with db:
            yield db


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def safe_name(name):
    if not isinstance(name, str) or len(name.encode()) > 1800:
        raise Problem(400, "Invalid file name.")
    if any(x in ("", ".", "..") for x in name.split("/")) or "\\" in name or ":" in name or any(ord(c) < 32 for c in name):
        raise Problem(400, "Unsupported file path.")
    return name


def initialize():
    DATA.mkdir(parents=True, exist_ok=True)
    global data_lock
    data_lock = (DATA / ".lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            data_lock.seek(0)
            msvcrt.locking(data_lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(data_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        raise SystemExit("Another SyncSave instance is using this library.") from exc
    (DATA / "objects").mkdir(exist_ok=True)
    with database() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS devices(token TEXT PRIMARY KEY, role TEXT UNIQUE);
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS batches(id TEXT PRIMARY KEY, owner TEXT, kind TEXT, title TEXT, stamp INTEGER, done INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, batch TEXT, path TEXT, size INTEGER, hash TEXT, UNIQUE(batch,path));
        CREATE INDEX IF NOT EXISTS file_batch ON files(batch);
        CREATE TABLE IF NOT EXISTS previous_keys(value TEXT PRIMARY KEY);
        """)
        db.execute("DELETE FROM files WHERE batch IN (SELECT id FROM batches WHERE done=0)")
        db.execute("DELETE FROM batches WHERE done=0")
        referenced = {r[0] for r in db.execute("SELECT DISTINCT hash FROM files")}
        for obj in (DATA / "objects").iterdir():
            if len(obj.name) == 64 and all(c in "0123456789abcdef" for c in obj.name) and obj.name not in referenced and obj.is_file():
                obj.unlink()
        for partial in DATA.glob("upload-*.partial"):
            partial.unlink()
        db.execute("INSERT OR IGNORE INTO settings VALUES ('parcel',?)", (base64.b64encode(secrets.token_bytes(32)).decode(),))
        db.execute("INSERT OR REPLACE INTO devices VALUES (?, 'Laptop')", (digest(ADMIN),))


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(120)

    def log_message(self, *args):
        pass

    def reply(self, status, data, mime="application/json", extra=()):
        if mime == "application/json":
            data = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.headers_common()
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def headers_common(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")

    def payload(self, limit=8192):
        n = self.length(limit)
        return json.loads(self.rfile.read(n) or b"{}")

    def length(self, limit):
        n = int(self.headers.get("Content-Length", "-1"))
        if not 0 <= n <= limit:
            raise Problem(413, "File exceeds the supported size.")
        return n

    def auth(self):
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        token = cookie.get("syncsave")
        key = digest(token.value) if token else ""
        with database() as db:
            row = db.execute("SELECT role FROM devices WHERE token=?", (key,)).fetchone()
        if not row:
            raise Problem(401, "Pair this device to continue.")
        with LOCK:
            seen[row[0]] = time.monotonic()
        return row[0]

    def signin(self, token, role):
        secure = "; Secure" if role == "Phone" or self.headers.get("Host") != LOCAL else ""
        self.reply(200, {"role": role}, extra=[("Set-Cookie", f"syncsave={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000{secure}")])

    def route(self):
        host = self.headers.get("Host", "")
        # Serve can preserve or rewrite Host. Browser origins must still be exact.
        if host not in {LOCAL, REMOTE, f"localhost:{args.port}"}:
            raise Problem(403, "Unknown host.")
        write = self.command == "POST"
        if write and (self.headers.get("X-SyncSave") != "1" or self.headers.get("Origin") not in {None, "http://"+LOCAL, PUBLIC}):
            raise Problem(403, "Invalid request origin.")
        url = urllib.parse.urlsplit(self.path)
        path = url.path
        if not path.startswith("/api/") and not write:
            file = WEB / (path.lstrip("/") or "index.html")
            if WEB not in file.resolve().parents or not file.is_file():
                raise Problem(404, "Missing asset.")
            return self.reply(200, file.read_bytes(), mimetypes.guess_type(file)[0] or "application/octet-stream")

        if write and path == "/api/login":
            code = self.payload().get("code", "")
            if not isinstance(code, str):
                raise Problem(400, "Invalid code.")
            if secrets.compare_digest(code.encode(), ADMIN.encode()):
                return self.signin(ADMIN, "Laptop")
            with LOCK:
                if invite.get("until", 0) <= time.monotonic() or invite["tries"] <= 0:
                    raise Problem(403, "Create a new pairing code on the laptop.")
                invite["tries"] -= 1
                if not any(secrets.compare_digest(code.encode(), invite[k].encode()) for k in ("code", "link")):
                    raise Problem(403, "Incorrect pairing code.")
                token = secrets.token_urlsafe(32)
                with database() as db:
                    if db.execute("SELECT 1 FROM devices WHERE role='Phone'").fetchone():
                        db.execute("INSERT OR IGNORE INTO previous_keys SELECT value FROM settings WHERE key='parcel'")
                        db.execute("UPDATE settings SET value=? WHERE key='parcel'", (base64.b64encode(secrets.token_bytes(32)).decode(),))
                    db.execute("INSERT OR REPLACE INTO devices VALUES (?, 'Phone')", (digest(token),))
                invite.clear()
            return self.signin(token, "Phone")

        role = self.auth()
        if path == "/api/invite" and write and role == "Laptop":
            if not PUBLIC:
                raise Problem(409, "Start the laptop service with --connect to enable phone pairing.")
            with LOCK:
                invite.update(code=f"{secrets.randbelow(100000000):08}", link=secrets.token_urlsafe(32), until=time.monotonic()+300, tries=5)
                return self.reply(200, {"code":invite["code"], "url":PUBLIC, "link":PUBLIC+"/#pair="+invite["link"]})
        with database() as db:
            if path == "/api/state" and not write:
                other = "Phone" if role == "Laptop" else "Laptop"
                with LOCK:
                    active = time.monotonic()-seen.get(other, -1000) < 20
                old_keys = [row[0] for row in db.execute("SELECT value FROM previous_keys")] if role == "Laptop" else []
                return self.reply(200, {"role":role, "active":active, "paired":bool(db.execute("SELECT 1 FROM devices WHERE role='Phone'").fetchone()), "key":db.execute("SELECT value FROM settings WHERE key='parcel'").fetchone()[0], "oldKeys":old_keys, "host":socket.gethostname()})
            if path == "/api/library" and not write:
                rows = db.execute("SELECT b.*, count(f.id) count, sum(f.size) size FROM batches b JOIN files f ON f.batch=b.id WHERE done=1 GROUP BY b.id ORDER BY stamp DESC, b.rowid DESC")
                return self.reply(200, [dict(r) for r in rows])
            if path == "/api/batch" and write:
                data = self.payload()
                kind, title = data["kind"], str(data["title"])[:240].strip()
                if kind not in ("Transfer","Folder","WhatsApp") or not title:
                    raise Problem(400, "Unsupported collection.")
                batch = secrets.token_hex(16)
                db.execute("INSERT INTO batches VALUES (?,?,?,?,?,0)", (batch,role,kind,title,int(time.time())))
                db.commit()
                return self.reply(201, {"id":batch})
            key = path.split("/")[-1]
            if path == "/api/upload/"+key and write:
                row = db.execute("SELECT * FROM batches WHERE id=? AND owner=? AND done=0",(key,role)).fetchone()
                if not row:
                    raise Problem(404,"Collection is closed.")
                name = safe_name(urllib.parse.unquote(self.headers.get("X-File-Path","")))
                size = self.length(64*1024**3)
                sha = hashlib.sha256()
                with tempfile.NamedTemporaryFile(dir=DATA, prefix="upload-", suffix=".partial", delete=False) as tmp:
                    temp = Path(tmp.name)
                try:
                    with temp.open("wb") as out:
                        remaining = size
                        while remaining:
                            block = self.rfile.read(min(1024*1024, remaining))
                            if not block:
                                raise Problem(400,"Transfer interrupted.")
                            out.write(block)
                            sha.update(block)
                            remaining -= len(block)
                    db.execute("BEGIN IMMEDIATE")
                    if not db.execute("SELECT 1 FROM batches WHERE id=? AND done=0",(key,)).fetchone():
                        raise Problem(409,"Collection already closed.")
                    obj = DATA / "objects" / sha.hexdigest()
                    if not obj.exists():
                        os.replace(temp,obj)
                    db.execute("INSERT OR REPLACE INTO files VALUES (?,?,?,?,?)",(secrets.token_hex(16),key,name,size,sha.hexdigest()))
                finally:
                    temp.unlink(missing_ok=True)
                db.commit()
                return self.reply(201, {"ok":True})
            if path == "/api/finish/"+key and write:
                count = self.payload()["count"]
                changed = db.execute("UPDATE batches SET done=1 WHERE id=? AND owner=? AND ? > 0 AND (SELECT count(*) FROM files WHERE batch=?)=?", (key,role,count,key,count))
                if not changed.rowcount:
                    raise Problem(409,"Collection is incomplete. Retry the selection.")
                db.commit()
                return self.reply(200, {"ok":True})
            if path == "/api/items/"+key and not write:
                rows = db.execute("SELECT f.id,path,size FROM files f JOIN batches b ON b.id=f.batch WHERE b.done=1 AND b.id=? ORDER BY path",(key,))
                return self.reply(200, [dict(r) for r in rows])
            if path == "/api/file/"+key and not write:
                row = db.execute("SELECT f.* FROM files f JOIN batches b ON b.id=f.batch WHERE b.done=1 AND f.id=?",(key,)).fetchone()
                if row:
                    with (DATA/"objects"/row["hash"]).open("rb") as src:
                        return self.download(src,row["size"],PurePosixPath(row["path"]).name)
            if path == "/api/archive/"+key and not write:
                rows = db.execute("SELECT f.*, title FROM files f JOIN batches b ON b.id=f.batch WHERE b.done=1 AND b.id=?",(key,)).fetchall()
                if rows:
                    with tempfile.TemporaryFile(dir=DATA) as src:
                        with zipfile.ZipFile(src,"w") as archive:
                            for r in rows:
                                archive.write(DATA/"objects"/r["hash"],r["path"])
                        size=src.tell()
                        src.seek(0)
                        return self.download(src,size,"SyncSave-"+key[:8]+".zip")
        raise Problem(404,"Unknown action.")

    def download(self, src, size, name):
        self.send_response(200)
        self.headers_common()
        self.send_header("Content-Type","application/octet-stream")
        self.send_header("Content-Length",str(size))
        self.send_header("Content-Disposition","attachment; filename*=UTF-8''"+urllib.parse.quote(name,safe=""))
        self.end_headers()
        shutil.copyfileobj(src,self.wfile,1024*1024)

    def do_GET(self):
        try:
            self.route()
        except Problem as err:
            self.reply(err.status, {"error":err.message})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        except (ValueError, TypeError, KeyError):
            self.reply(400, {"error":"Invalid request."})
        except (OSError, sqlite3.Error):
            self.reply(503, {"error":"Laptop storage is unavailable. Check free disk space and retry."})

    do_POST = do_GET


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path.home()/".local/share/syncsave")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--connect", action="store_true", help="Set up private HTTPS on tailnet port 9443")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    DATA = args.data.resolve()
    LOCAL = f"127.0.0.1:{args.port}"
    PUBLIC = REMOTE = ""
    server = ThreadingHTTPServer(("127.0.0.1",args.port),Handler)
    if args.connect:
        try:
            status = json.loads(subprocess.check_output(["tailscale","status","--json"]))
            dns = status["Self"]["DNSName"].rstrip(".")
            if not dns or status.get("BackendState") != "Running":
                raise ValueError("Sign in to Tailscale first.")
            subprocess.run(["tailscale","serve","--bg","--https=9443","http://"+LOCAL], check=True)
            REMOTE = dns+":9443"
            PUBLIC = "https://"+REMOTE
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as err:
            parser.exit(1,f"Could not enable private access: {err}\nSee README.md for setup.\n")
    ADMIN = secrets.token_urlsafe(32)
    initialize()
    launch = "http://"+LOCAL+"/#pair="+ADMIN
    print("Open your private laptop dashboard:\n"+launch,flush=True)
    if not args.no_browser:
        webbrowser.open(launch)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
