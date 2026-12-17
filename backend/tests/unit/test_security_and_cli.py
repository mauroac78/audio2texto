from datetime import datetime, timedelta, timezone

from app.cli import main as cli_main
from app.core.config import Settings
from app.core.security import (
    bootstrap_api_key_if_empty,
    create_api_key,
    hash_api_key,
    revoke_api_key,
    verify_api_key,
)
from app.db.models import ApiKey
from app.db.session import create_db_engine, create_session_factory, init_db


def test_api_key_lifecycle_and_throttled_last_used(tmp_path):
    engine = create_db_engine(f"sqlite:///{(tmp_path / 'sec.db').as_posix()}")
    init_db(engine)
    Session = create_session_factory(engine)

    with Session() as session:
        record, raw = create_api_key(session, label="web-local")
        assert raw.startswith("a2t_")
        assert len(raw) >= 40
        assert record.key_hash == hash_api_key(raw)
        assert record.key_hash != raw
        assert record.key_prefix == raw[:8]

        t0 = datetime(2026, 12, 3, 12, 0, 0, tzinfo=timezone.utc)
        found = verify_api_key(session, raw, now=t0)
        assert found is not None
        assert found.id == record.id
        first_seen = found.last_used_at
        assert first_seen is not None

        # Within 5 minutes, last_used_at is not updated
        t1 = t0 + timedelta(minutes=2)
        verify_api_key(session, raw, now=t1)
        session.refresh(found)
        assert found.last_used_at.replace(tzinfo=timezone.utc) == first_seen.replace(tzinfo=timezone.utc)

        # After 5 minutes, last_used_at updates
        t2 = t0 + timedelta(minutes=6)
        verify_api_key(session, raw, now=t2)
        session.refresh(found)
        assert found.last_used_at.replace(tzinfo=timezone.utc) == t2

        # Revoke invalidates verification
        assert revoke_api_key(session, record.id) is True
        assert verify_api_key(session, raw, now=t2) is None
    engine.dispose()


def test_bootstrap_creates_key_only_when_empty(tmp_path):
    settings = Settings(data_dir=tmp_path, bootstrap_api_key="a2t_fixed_bootstrap_secret_1234567890")
    engine = create_db_engine(settings.resolved_database_url)
    init_db(engine)
    Session = create_session_factory(engine)

    with Session() as session:
        created = bootstrap_api_key_if_empty(session, settings)
        assert created == "a2t_fixed_bootstrap_secret_1234567890"
        second = bootstrap_api_key_if_empty(session, settings)
        assert second is None
        assert session.query(ApiKey).count() == 1
    engine.dispose()


def test_cli_keys_create_list_revoke(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DATABASE_URL", "")
    from app.core.config import get_settings

    get_settings.cache_clear()

    rc = cli_main(["keys", "create", "--label", "phone-android"])
    assert rc == 0
    out = capsys.readouterr().out
    assert "a2t_" in out
    assert "phone-android" in out

    rc = cli_main(["keys", "list"])
    assert rc == 0
    list_out = capsys.readouterr().out
    assert "phone-android" in list_out
    assert "active" in list_out

    # Extract UUID from list output (first token on data row)
    key_id = [line.split()[0] for line in list_out.splitlines() if "phone-android" in line][0]
    rc = cli_main(["keys", "revoke", key_id])
    assert rc == 0
    assert "revoked" in capsys.readouterr().out.lower()
    get_settings.cache_clear()


def test_first_key_is_admin_and_later_ones_are_users(tmp_path):
    engine = create_db_engine(f"sqlite:///{(tmp_path / 'roles.db').as_posix()}")
    init_db(engine)
    with create_session_factory(engine)() as session:
        first, _ = create_api_key(session, label="primera")
        second, _ = create_api_key(session, label="segunda")
        assert (first.role, second.role) == ("admin", "user")
        assert create_api_key(session, label="tercera", role="admin")[0].is_admin
    engine.dispose()


def test_cli_creates_admins_and_changes_roles(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DATABASE_URL", "")
    from app.core.config import get_settings

    get_settings.cache_clear()

    def role_of(label: str) -> str:
        capsys.readouterr()
        assert cli_main(["keys", "list"]) == 0
        return next(line.split()[3] for line in capsys.readouterr().out.splitlines() if line.endswith(label))

    def id_of(label: str) -> str:
        capsys.readouterr()
        cli_main(["keys", "list"])
        return next(line.split()[0] for line in capsys.readouterr().out.splitlines() if line.endswith(label))

    assert cli_main(["keys", "create", "--label", "primera"]) == 0
    assert cli_main(["keys", "create", "--label", "comun"]) == 0
    assert cli_main(["keys", "create", "--label", "jefa", "--admin"]) == 0
    assert (role_of("primera"), role_of("comun"), role_of("jefa")) == ("admin", "user", "admin")

    assert cli_main(["keys", "set-role", id_of("comun"), "admin"]) == 0
    assert role_of("comun") == "admin"
    assert cli_main(["keys", "set-role", id_of("comun"), "user"]) == 0
    assert role_of("comun") == "user"
    assert cli_main(["keys", "set-role", "no-existe", "admin"]) == 1

    # The console is the way out of a lost or leaked key: it may revoke the last administrator, and says so
    assert cli_main(["keys", "revoke", id_of("jefa")]) == 0
    assert "administrator" not in capsys.readouterr().err
    assert cli_main(["keys", "revoke", id_of("primera")]) == 0
    assert "administrator" in capsys.readouterr().err
    get_settings.cache_clear()
