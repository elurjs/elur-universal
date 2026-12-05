# `elur-sdui-server` (Python SDK)

Python 3.10+ server SDK implementing **`SDUI_GATEWAY_VERSION 1`** and **Crypto v2** (RFC 8785 JCS, Ed25519 domain separation, anti-rollback `seqFloor`, A2UI `prevHash` chain, PoP/WYSIWYS action isolation, RFC 9421 HTTP Signatures, SSE `/stream`, and MCP Streamable HTTP `/mcp`) for [Elur Universal](https://github.com/elurjs/elur-universal).

Certified against `elur sdui tck-server --tier GW-T3`.

## Quickstart (standalone)

```bash
pip install -e server-sdks/python
python3 -m elur_sdui_server --port 8471 --aud com.example.app --key ./app.key --require-sig --auth-token dev-secret
```

## Embedding in Python (LangGraph / FastAPI / Uvicorn)

```python
from elur_sdui_server import Ed25519Signer, Gateway, GatewayConfig

signer = Ed25519Signer.generate(kid="agent-1")
gw = Gateway(GatewayConfig(app_id="com.example.app", signer=signer, require_sig=True))

# Publish an A2UI v1.0 surface signed with Ed25519 Crypto v2
gw.publish_a2ui("home", [{
    "version": "1.0",
    "createSurface": {
        "surfaceId": "home",
        "catalogId": "https://a2ui.org/specification/v1_0/basic_catalog.json",
        "dataModel": {"status": "ready"},
        "components": [
            {"id": "root", "component": "Column", "children": ["msg"]},
            {"id": "msg", "component": "Text", "text": {"@path": "/status"}},
        ],
    },
}])

# Mount on FastAPI / Starlette / Uvicorn:
asgi_app = gw.create_asgi_app()
```

## Certifying with the Elur Server TCK

```bash
elur sdui tck-server --url http://127.0.0.1:8471 --tier GW-T3 --key ./app.key --auth-token dev-secret --aud com.example.app
```
