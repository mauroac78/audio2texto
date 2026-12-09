from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


def test_rate_limit_disabled_by_default_allows_bursts(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "rl_off",
        bootstrap_api_key="a2t_rl_off_key_1234567890123456789012345",
        embedded_worker=False,
        asr_backend="fake",
        rate_limit_enabled=False,
        rate_limit_auth_per_minute=2,
    )
    app = create_app(settings)
    headers = {"X-API-Key": settings.bootstrap_api_key}
    with TestClient(app) as client:
        for _ in range(5):
            r = client.post("/api/v1/auth/verify", headers=headers)
            assert r.status_code == 200


def test_rate_limit_auth_write_and_proxy_header_trust(tmp_path):
    # 1. Auth bucket & health exemption & anti-spoofing when trust_proxy_headers=False
    s1 = Settings(
        data_dir=tmp_path / "rl_on",
        bootstrap_api_key="a2t_rl_on_key_12345678901234567890123456",
        embedded_worker=False,
        asr_backend="fake",
        rate_limit_enabled=True,
        rate_limit_auth_per_minute=3,
        rate_limit_write_per_minute=2,
        rate_limit_chunk_per_minute=5,
        trust_proxy_headers=False,
    )
    app1 = create_app(s1)
    headers = {"X-API-Key": s1.bootstrap_api_key}

    with TestClient(app1) as client:
        for i in range(3):
            r = client.post(
                "/api/v1/auth/verify",
                headers={**headers, "X-Forwarded-For": f"10.0.0.{i + 1}"},
            )
            assert r.status_code == 200

        # Spoofed X-Forwarded-For must be ignored when trust_proxy_headers=False
        blocked = client.post(
            "/api/v1/auth/verify",
            headers={"X-API-Key": "invalid", "X-Forwarded-For": "10.0.0.99"},
        )
        assert blocked.status_code == 429
        assert blocked.json()["error"]["code"] == "RATE_LIMITED"
        assert int(blocked.headers["Retry-After"]) >= 1

        # Health endpoint is never throttled
        assert client.get("/api/v1/health").status_code == 200

        # Write bucket (2/min) blocks on 3rd POST while reads stay unaffected
        payload = {"size": 100, "quick_hash": "v1:" + "0" * 64, "options": {}}
        assert client.post("/api/v1/dedup/lookup", headers=headers, json=payload).status_code == 200
        assert client.post("/api/v1/dedup/lookup", headers=headers, json=payload).status_code == 200
        w_blocked = client.post("/api/v1/dedup/lookup", headers=headers, json=payload)
        assert w_blocked.status_code == 429
        assert w_blocked.json()["error"]["code"] == "RATE_LIMITED"
        assert client.get("/api/v1/jobs", headers=headers).status_code == 200

    # 2. trust_proxy_headers=True isolates separate client IPs
    s2 = Settings(
        data_dir=tmp_path / "rl_proxy",
        bootstrap_api_key="a2t_rl_prx_key_1234567890123456789012345",
        embedded_worker=False,
        asr_backend="fake",
        rate_limit_enabled=True,
        rate_limit_auth_per_minute=2,
        trust_proxy_headers=True,
    )
    app2 = create_app(s2)
    h2 = {"X-API-Key": s2.bootstrap_api_key}
    with TestClient(app2) as client:
        for _ in range(2):
            assert (
                client.post(
                    "/api/v1/auth/verify", headers={**h2, "X-Forwarded-For": "198.51.100.1"}
                ).status_code
                == 200
            )
        assert (
            client.post(
                "/api/v1/auth/verify", headers={**h2, "X-Forwarded-For": "198.51.100.1"}
            ).status_code
            == 429
        )
        # Different client IP has its own fresh bucket
        assert (
            client.post(
                "/api/v1/auth/verify", headers={**h2, "X-Forwarded-For": "198.51.100.2"}
            ).status_code
            == 200
        )
