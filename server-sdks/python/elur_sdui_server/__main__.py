"""CLI entrypoint: `python3 -m elur_sdui_server`."""

from __future__ import annotations

import argparse
from pathlib import Path

from .crypto import Ed25519Signer
from .gateway import Gateway, GatewayConfig


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Elur SDUI/A2UI Python Gateway")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8471)
    parser.add_argument("--aud", default="")
    parser.add_argument("--key", default="", help="Path to Ed25519 PKCS#8 private key PEM")
    parser.add_argument("--pubkey", default="", help="Path to Ed25519 SPKI public key PEM or raw base64url")
    parser.add_argument("--kid", default="app")
    parser.add_argument("--auth-token", default="")
    parser.add_argument("--require-sig", action="store_true")
    args = parser.parse_args(argv)

    signer = None
    if args.key:
        signer = Ed25519Signer.from_pem(Path(args.key).read_text("utf-8"), kid=args.kid)
    pubkey = ""
    if args.pubkey:
        p = Path(args.pubkey)
        pubkey = p.read_text("utf-8") if p.exists() else args.pubkey

    gw = Gateway(
        GatewayConfig(
            app_id=args.aud,
            public_key=pubkey,
            signer=signer,
            auth_token=args.auth_token,
            require_sig=args.require_sig,
        )
    )
    server = gw.create_http_server(args.host, args.port)
    print(f"[elur-sdui-py] listening on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
