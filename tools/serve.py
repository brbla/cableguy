#!/usr/bin/env python3
"""Lokální HTTPS server pro focení učících fotek.

Servíruje statické soubory projektu a přijímá POST /upload.php?name=<soubor.jpg> (a GET /upload.php?list=1)
s JPEGem v těle; ukládá do test-photos/, originály z galerie (raw_*.jpg) do docs/raw/.

Použití: python3 tools/serve.py [--port 8443] [--host 0.0.0.0]
Certifikát se při prvním spuštění vygeneruje do tools/cert/ (self-signed, SAN na IP adresy).
"""
import argparse
import http.server
import json
import os
import re
import socket
import ssl
import subprocess
from pathlib import Path
from urllib.parse import urlparse, parse_qs

ROOT = Path(__file__).resolve().parent.parent
PHOTOS = ROOT / 'test-photos'
RAW = ROOT / 'docs' / 'raw'          # originály z galerie (raw_*.jpg) – článek, titulka; mimo testy
CERT_DIR = Path(__file__).resolve().parent / 'cert'
MAX_UPLOAD = 40 * 1024 * 1024
NAME_RE = re.compile(r'^[A-Za-z0-9_.-]{1,160}\.jpg$')


def local_ips():
    ips = {'127.0.0.1'}
    out = subprocess.run(['ip', '-4', '-o', 'addr', 'show', 'scope', 'global'],
                         capture_output=True, text=True).stdout
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 4 and not parts[1].startswith(('docker', 'br-', 'veth')):
            ips.add(parts[3].split('/')[0])
    return sorted(ips)


def ensure_cert(ips):
    CERT_DIR.mkdir(exist_ok=True)
    cert, key = CERT_DIR / 'cert.pem', CERT_DIR / 'key.pem'
    if not cert.exists():
        san = ','.join([f'IP:{ip}' for ip in ips] + ['DNS:localhost'])
        subprocess.run([
            'openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '825',
            '-keyout', str(key), '-out', str(cert), '-subj', '/CN=CableChecker local',
            '-addext', f'subjectAltName={san}',
        ], check=True, capture_output=True)
        os.chmod(key, 0o600)
    return cert, key


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_GET(self):
        # nepouštět ven tools/ (klíč certifikátu) ani skryté soubory (.deploy.env)
        url = urlparse(self.path)
        path = url.path
        if path == '/upload.php' and 'list' in parse_qs(url.query):
            names = sorted(p.name for p in PHOTOS.glob('*.jpg')) if PHOTOS.exists() else []
            body = json.dumps({'names': names}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path.startswith('/tools') or '/.' in path or path.endswith('.php'):
            self.send_error(404)
            return
        super().do_GET()

    def do_POST(self):
        url = urlparse(self.path)
        if url.path not in ('/upload', '/upload.php'):
            self.send_error(404)
            return
        name = (parse_qs(url.query).get('name') or [''])[0]
        length = int(self.headers.get('Content-Length') or 0)
        if not NAME_RE.match(name) or not (0 < length <= MAX_UPLOAD):
            self.send_error(400, 'bad name or size')
            return
        data = self.rfile.read(length)
        if not data.startswith(b'\xff\xd8'):
            self.send_error(400, 'not a jpeg')
            return
        dest = RAW if name.startswith('raw_') else PHOTOS
        dest.mkdir(parents=True, exist_ok=True)
        target = dest / name
        i = 1
        while target.exists():
            target = dest / f'{name[:-4]}_{i}.jpg'
            i += 1
        target.write_bytes(data)
        body = json.dumps({'saved': target.name, 'bytes': len(data)}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        print(f'  uloženo {target.name} ({len(data) // 1024} kB)', flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--host', default='0.0.0.0')
    ap.add_argument('--port', type=int, default=8443)
    args = ap.parse_args()

    ips = local_ips()
    cert, key = ensure_cert(ips)
    httpd = http.server.ThreadingHTTPServer((args.host, args.port), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    for ip in ips:
        print(f'https://{ip}:{args.port}/', flush=True)
    print(f'fotky -> {PHOTOS}', flush=True)
    httpd.serve_forever()


if __name__ == '__main__':
    main()
