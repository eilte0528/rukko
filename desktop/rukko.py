#!/usr/bin/env python3
"""Rukko desktop: runs the local server and shows it in a GTK 4 / WebKitGTK 6 window."""
import os
import secrets
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import gi
gi.require_version('Gtk', '4.0')
gi.require_version('WebKit', '6.0')
gi.require_version('GLibUnix', '2.0')
from gi.repository import Gio, GLib, GLibUnix, Gtk, WebKit

here = Path(__file__).resolve().parent
ROOT = here if (here / 'server').is_dir() else here.parent
DATA = Path(os.environ.get('RUKKO_DATA') or Path(GLib.get_user_data_dir()) / 'rukko-data')
PORT = int(os.environ.get('RUKKO_PORT', '47615'))
URL = f'http://127.0.0.1:{PORT}'
server = None


def listening():
    with socket.socket() as s:
        return s.connect_ex(('127.0.0.1', PORT)) == 0


def app_secret():
    """Kept next to the data so saved gateway keys survive restarts."""
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = DATA / 'secret'
    if not path.exists():
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT, 0o600), 'w') as f:
            f.write(secrets.token_hex(32))
    return path.read_text().strip()


def start_server():
    global server
    if listening():
        raise RuntimeError(f'Port {PORT} is already in use. Close the other program and try again.')
    node = os.environ.get('RUKKO_NODE') or shutil.which('node')
    if not node:
        raise RuntimeError('Node.js 24 or newer is needed.')
    env = {**os.environ, 'PORT': str(PORT), 'HOST': '127.0.0.1', 'APP_URL': URL,
           'DATA_DIR': str(DATA), 'APP_SECRET': app_secret(), 'NODE_ENV': 'desktop'}
    server = subprocess.Popen([node, str(ROOT / 'server' / 'index.js')], env=env, cwd=ROOT)
    for _ in range(100):
        if listening():
            return
        if server.poll() is not None:
            break
        time.sleep(0.1)
    raise RuntimeError('Rukko could not start its local server.')


def stop_server(*_):
    if server and server.poll() is None:
        server.terminate()


def open_outside(uri):
    if uri.startswith(('https://', 'mailto:')):
        Gio.AppInfo.launch_default_for_uri(uri, None)


def make_view():
    view = WebKit.WebView()

    # "Send on WhatsApp" and other new-window links go to the system browser.
    def new_window(_view, action):
        open_outside(action.get_request().get_uri())

    def policy(_view, decision, kind):
        if kind == WebKit.PolicyDecisionType.RESPONSE and decision.get_response().get_uri() in (f'{URL}/export.csv', f'{URL}/payments.csv', f'{URL}/members.csv'):
            decision.download()
            return True
        return False

    def download(_session, item):
        def destination(d, name):
            folder = Path(GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) or Path.home())
            stem = next((s for s in ('payments', 'members') if s in name), 'pauses')
            target, n = folder / f'{stem}.csv', 1
            while target.exists():
                target, n = folder / f'{stem}-{n}.csv', n + 1
            d.set_destination(str(target))
            return True
        item.connect('decide-destination', destination)

    view.connect('create', new_window)
    view.connect('decide-policy', policy)
    view.get_network_session().connect('download-started', download)
    view.load_uri(URL + '/')
    return view


def activate(app):
    window = app.get_active_window()
    if not window:
        window = Gtk.ApplicationWindow(application=app, title='Rukko')
        window.set_default_size(1200, 820)
        try:
            start_server()
            window.set_child(make_view())
        except RuntimeError as error:
            window.set_child(Gtk.Label(label=str(error), wrap=True))
    window.present()


if __name__ == '__main__':
    GLib.set_prgname('io.github.rukko')
    application = Gtk.Application(application_id='io.github.rukko')
    application.connect('activate', activate)
    application.connect('shutdown', stop_server)
    GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, 15, lambda: application.quit())
    sys.exit(application.run(sys.argv))
