#!/usr/bin/env python3
"""
Simple local RackTrack demo server.

Starts the built app on http://localhost:3000 in local/demo mode (plain HTTP,
no nginx needed), seeds realistic demo data on first start, prints the demo
login and keeps running until Ctrl+C.

Requirements:
  - Node.js 24 (set NODE_EXE or have `node` in PATH)
  - `npm install` and `npm run build` have been run once in the project folder

Usage:
  python scripts/demo_server.py [--port 3000] [--no-open]
"""
import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def find_node() -> str | None:
    candidates = [os.environ.get("NODE_EXE"), os.environ.get("NODE"), shutil.which("node")]
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return str(candidate)
    return None


def port_is_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def wait_for_health(url: str, timeout: float = 40.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/api/health", timeout=2) as response:
                if response.status == 200:
                    return True
        except (urllib.error.URLError, OSError):
            pass
        time.sleep(0.25)
    return False


def terminate(process: subprocess.Popen | None) -> None:
    if process is None or process.poll() is not None:
        return
    try:
        process.terminate()
        process.wait(timeout=10)
    except Exception:
        try:
            process.kill()
        except Exception:
            pass


def main() -> int:
    parser = argparse.ArgumentParser(description="Run RackTrack locally with demo data.")
    parser.add_argument("--port", type=int, default=int(os.environ.get("DEMO_PORT", "3000")))
    parser.add_argument("--no-open", action="store_true", help="Do not open the browser automatically")
    args = parser.parse_args()

    node = find_node()
    if not node:
        print("Node.js was not found. Install Node 24 or set NODE_EXE to node.exe.")
        return 1
    if not (ROOT / "node_modules").exists():
        print("Dependencies are missing. Run: npm install")
        return 1
    if not (ROOT / "build" / "handler.js").exists():
        print("Production build is missing. Run: npm run build")
        return 1
    if not port_is_free(args.port):
        print(f"Port {args.port} is already in use. Stop the other server or pass --port <other>.")
        return 1

    data_dir = Path(os.environ.get("DEMO_DATA_DIR", ROOT / "demo-data")).resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    url = f"http://localhost:{args.port}"

    env = os.environ.copy()
    env.update(
        {
            "NODE_ENV": "development",
            "DATA_DIR": str(data_dir),
            "PUBLIC_ORIGIN": url,
            "TRUSTED_PROXIES": "",
            "PORT": str(args.port),
            "HOST": "127.0.0.1",
            "BODY_SIZE_LIMIT": "40M",
            "TZ": "Europe/Berlin",
        }
    )

    print(f"[demo] Starting RackTrack at {url} ...")
    log_path = data_dir / "server.log"
    log_file = open(log_path, "a", encoding="utf-8")
    server = subprocess.Popen(
        [node, "server.mjs"], cwd=str(ROOT), env=env, stdout=log_file, stderr=subprocess.STDOUT
    )

    try:
        if not wait_for_health(url):
            print("[demo] Server did not start. Last log lines:")
            try:
                print("\n".join(log_path.read_text(encoding="utf-8", errors="replace").splitlines()[-20:]))
            except OSError:
                pass
            terminate(server)
            return 1

        seed_env = env.copy()
        seed_env["DEMO_URL"] = url
        seed = subprocess.run(
            [node, "scripts/seed-demo.mjs"], cwd=str(ROOT), env=seed_env
        )
        if seed.returncode != 0:
            print("[demo] Seeding demo data failed.")
            terminate(server)
            return 1

        login_file = data_dir / "demo-login.json"
        login = json.loads(login_file.read_text(encoding="utf-8"))
        data_dir_display = data_dir

        print()
        print("=" * 64)
        print(" RackTrack local demo is running")
        print("=" * 64)
        print(f" URL:          {url}")
        print(f" Username:     {login['username']}")
        print(f" Password:     {login['password']}")
        print(f" TOTP secret:  {login['totpSecret']}")
        print(f" TOTP code:    python scripts/demo_totp.py")
        print(f" TOTP QR image: {data_dir_display / 'totp-qr.png'}")
        print(f" Login file:   {data_dir_display / 'demo-login.txt'}")
        print()
        print(" Local demo mode: plain HTTP, no nginx/Cloudflare, single admin.")
        print(" Demo data + login live in ./demo-data (not committed to git).")
        print(" Press Ctrl+C to stop the server.")
        print("=" * 64)
        print()

        if not args.no_open:
            try:
                webbrowser.open(url)
            except Exception:
                pass

        while server.poll() is None:
            time.sleep(0.5)
        return server.returncode or 0
    except KeyboardInterrupt:
        print("\n[demo] Stopping RackTrack ...")
        return 0
    finally:
        terminate(server)
        log_file.close()


if __name__ == "__main__":
    sys.exit(main())
