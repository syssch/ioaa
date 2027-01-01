#!/usr/bin/env python3
"""One-time Google OAuth sign-in for uploading IOAA videos to YouTube.

Usage:
    python3 scripts/youtube_oauth.py --client-secrets /path/to/client_secret.json

The client secret JSON comes from Google Cloud Console:
  APIs & Services -> Enabled APIs and services -> YouTube Data API v3 (Enable)
  APIs & Services -> OAuth consent screen -> External -> add your Google account as a Test user
  APIs & Services -> Credentials -> Create credentials -> OAuth client ID -> Desktop app
  Download JSON and pass its path here.

This opens a browser for your Google sign-in, captures the callback on localhost,
and saves a refresh token to ~/.config/ioaa-youtube/token.json (chmod 600).
The token stays on this computer only; it is never printed or committed.
"""
import argparse
import json
import os
import secrets
import sys
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

SCOPES = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.force-ssl",
]
TOKEN_URL = "https://oauth2.googleapis.com/token"
# python.org macOS builds can lack a CA bundle; use the system roots.
if sys.platform == "darwin" and not os.environ.get("SSL_CERT_FILE"):
    os.environ["SSL_CERT_FILE"] = "/private/etc/ssl/cert.pem"


def load_client(secrets_path):
    data = json.loads(Path(secrets_path).read_text(encoding="utf-8"))
    entry = data.get("installed") or data.get("web")
    if not entry or "client_id" not in entry or "client_secret" not in entry:
        raise SystemExit("client_secret.json must contain an 'installed' or 'web' OAuth client")
    return entry


class CallbackHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        if params.get("state") != [self.server.oauth_state]:
            self.send_response(400)
            self.end_headers()
            self.wfile.write(b"State mismatch. Please try again.")
            return
        code = params.get("code", [None])[0]
        if not code:
            self.send_response(400)
            self.end_headers()
            self.wfile.write(b"Missing authorization code.")
            return
        self.server.auth_code = code
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(
            b"<html><body style='font-family:system-ui;padding:40px'>"
            b"<h2>Authorized</h2><p>You can close this tab and return to Orca.</p>"
            b"</body></html>"
        )

    def log_message(self, *args):
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--client-secrets", required=True, help="Path to Google OAuth client_secret.json")
    ap.add_argument("--token", default=str(Path.home() / ".config/ioaa-youtube/token.json"))
    args = ap.parse_args()

    client = load_client(args.client_secrets)
    server = HTTPServer(("127.0.0.1", 0), CallbackHandler)
    server.oauth_state = secrets.token_urlsafe(24)
    server.auth_code = None
    redirect_uri = f"http://127.0.0.1:{server.server_port}/"

    auth_url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode({
        "client_id": client["client_id"],
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(SCOPES),
        "access_type": "offline",
        "prompt": "consent",
        "state": server.oauth_state,
    })

    print("Open this link in a browser signed in as the YouTube channel owner:")
    print(auth_url)
    print("Waiting for authorization on", redirect_uri, flush=True)
    webbrowser.open(auth_url)
    try:
        while server.auth_code is None:
            server.handle_request()
    except KeyboardInterrupt:
        raise SystemExit("Cancelled")
    finally:
        server.server_close()

    payload = urllib.parse.urlencode({
        "code": server.auth_code,
        "client_id": client["client_id"],
        "client_secret": client["client_secret"],
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }).encode()
    req = urllib.request.Request(TOKEN_URL, data=payload)
    with urllib.request.urlopen(req) as resp:
        token = json.loads(resp.read().decode())

    if not token.get("refresh_token"):
        raise SystemExit("Google did not return a refresh_token; revoke access and try again with prompt=consent")

    out = Path(args.token)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        "client_id": client["client_id"],
        "client_secret": client["client_secret"],
        "access_token": token["access_token"],
        "refresh_token": token["refresh_token"],
        "token_type": token.get("token_type", "Bearer"),
        "expires_in": token.get("expires_in", 3600),
    }, indent=2), encoding="utf-8")
    os.chmod(out, 0o600)
    print(f"Saved authorization to {out}")


if __name__ == "__main__":
    main()
