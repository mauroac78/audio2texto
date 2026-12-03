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
