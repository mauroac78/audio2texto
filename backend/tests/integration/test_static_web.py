from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


def test_serves_spa_index_assets_and_strict_csp_without_breaking_api_404(tmp_path):
    dist = tmp_path / "dist"
    assets = dist / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text(
        "<!doctype html><html><body><div id='root'>Audio2text</div></body></html>",
        encoding="utf-8",
    )
    (assets / "app.js").write_text("console.log('ok');", encoding="utf-8")

    settings = Settings(
        data_dir=tmp_path / "data",
        web_dist_dir=dist,
        embedded_worker=False,
        bootstrap_api_key="a2t_static_web_key_1234567890123456789012",
    )
    app = create_app(settings)

    with TestClient(app) as client:
        # Root & SPA client-side route return index.html with strict CSP
        r_root = client.get("/")
        assert r_root.status_code == 200
        assert "Audio2text" in r_root.text
        csp = r_root.headers.get("content-security-policy", "")
        assert "default-src 'self'" in csp
        assert "script-src 'self'" in csp
        assert "worker-src 'self' blob:" in csp
        assert "script-src 'self' 'unsafe-inline'" not in csp
        assert r_root.headers.get("x-content-type-options") == "nosniff"
        assert r_root.headers.get("x-frame-options") == "DENY"

        r_spa = client.get("/jobs/some-id")
        assert r_spa.status_code == 200
        assert "Audio2text" in r_spa.text

        # Static asset served
        r_js = client.get("/assets/app.js")
        assert r_js.status_code == 200
        assert "console.log('ok');" in r_js.text

        # Missing API route MUST return JSON 404 error envelope, not index.html
        r_api_404 = client.get("/api/v1/does-not-exist")
        assert r_api_404.status_code == 404
        assert r_api_404.json()["error"]["code"] == "NOT_FOUND"


def test_docs_page_comes_from_the_web_build_and_asks_for_the_key(tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<div id='root'></div>", encoding="utf-8")
    (dist / "api-docs.html").write_text("<div id='api-docs'></div>", encoding="utf-8")
    app = create_app(Settings(data_dir=tmp_path / "data", web_dist_dir=dist, embedded_worker=False))

    with TestClient(app) as client:
        docs = client.get("/docs")
        assert docs.status_code == 200 and "api-docs" in docs.text
        # Its files are ours: the policy is the same strict one as for the app
        assert "script-src 'self';" in docs.headers["content-security-policy"]

        schema = client.get("/openapi.json").json()
        assert [(s["type"], s["in"], s["name"]) for s in schema["components"]["securitySchemes"].values()] == [
            ("apiKey", "header", "X-API-Key")
        ]
        without_key = {
            path for path, ops in schema["paths"].items() for op in ops.values() if not op.get("security")
        }
        assert without_key <= {"/api/v1/health", "/api/v1/system/status"}
        assert {tag["name"] for tag in schema["tags"]} == {
            tag for ops in schema["paths"].values() for op in ops.values() for tag in op["tags"]
        }


def test_index_html_is_never_cached_and_hashed_assets_are_immutable(tmp_path):
    dist = tmp_path / "dist"
    assets = dist / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text("<!doctype html><div id='root'></div>", encoding="utf-8")
    (assets / "index-AbC123.js").write_text("console.log('v2');", encoding="utf-8")

    settings = Settings(
        data_dir=tmp_path / "data",
        web_dist_dir=dist,
        embedded_worker=False,
        bootstrap_api_key="a2t_static_web_key_1234567890123456789012",
    )
    app = create_app(settings)

    with TestClient(app) as client:
        # A rebuilt UI must show up on the next page load: index.html is always revalidated
        for path in ("/", "/jobs/some-id"):
            cc = client.get(path).headers.get("cache-control", "")
            assert "no-cache" in cc, (path, cc)

        # Vite assets carry a content hash in their name, so they may be cached forever
        cc_js = client.get("/assets/index-AbC123.js").headers.get("cache-control", "")
        assert "immutable" in cc_js
        assert "max-age=31536000" in cc_js
