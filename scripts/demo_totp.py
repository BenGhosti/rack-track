#!/usr/bin/env python3
"""Print the current TOTP code for the local RackTrack demo login."""
import base64
import hashlib
import hmac
import json
import struct
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def current_code(secret: str) -> str:
    normalized = secret.strip().replace(" ", "").upper()
    normalized += "=" * ((8 - len(normalized) % 8) % 8)
    key = base64.b32decode(normalized, casefold=True)
    counter = int(time.time()) // 30
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{value:06d}"


def main() -> None:
    secret = sys.argv[1] if len(sys.argv) > 1 else None
    username = "admin"
    if not secret:
        login_file = ROOT / "demo-data" / "demo-login.json"
        if not login_file.exists():
            print("No demo-data/demo-login.json found. Start the demo server first.")
            sys.exit(1)
        data = json.loads(login_file.read_text(encoding="utf-8"))
        secret = data["totpSecret"]
        username = data.get("username", "admin")
    remaining = 30 - (int(time.time()) % 30)
    print(f"RackTrack demo TOTP for {username}: {current_code(secret)} (valid for {remaining}s)")


if __name__ == "__main__":
    main()
