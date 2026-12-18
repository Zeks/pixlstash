"""Backend tests for the hidden-sets display preference.

The owner can mark a set hidden from the sidebar's set menu; the ids persist in
a per-library config file beside the vault (``.pixlstash-hidden-sets.json``),
never in the database - no schema, no version bump. These tests assert the
round-trip, the file's shape and location, the pruning of deleted sets, the
route ordering against ``/picture_sets/{id}``, and the scope narrowing a
resource token gets on the read.
"""

import gc
import json
import os
import tempfile

from fastapi.testclient import TestClient

from pixlstash.routes.picture_sets import HIDDEN_SETS_FILENAME
from pixlstash.server import Server


def _setup():
    temp_dir = tempfile.TemporaryDirectory()
    image_root = os.path.join(temp_dir.name, "images")
    os.makedirs(image_root, exist_ok=True)
    server_config_path = os.path.join(temp_dir.name, "server-config.json")
    # Background workers off: these tests touch no pipeline, and a scan racing
    # the slate would only add noise.
    with open(server_config_path, "w") as f:
        f.write(json.dumps({"port": 8000, "disable_background_workers": True}))
    server = Server(server_config_path)
    client = TestClient(server.api)
    resp = client.post(
        "/login", json={"username": "testuser", "password": "testpassword"}
    )
    assert resp.status_code == 200
    return temp_dir, client, server


def _create_set(client, name):
    resp = client.post("/picture_sets", json={"name": name})
    assert resp.status_code == 200, resp.text
    return resp.json()["picture_set"]["id"]


def test_hidden_sets_roundtrip_and_file():
    temp_dir, client, server = _setup()
    try:
        hidden_file = os.path.join(server.vault.image_root, HIDDEN_SETS_FILENAME)
        assert client.get("/picture_sets/hidden").json() == {"hidden_set_ids": []}
        assert not os.path.exists(hidden_file)

        hidden = _create_set(client, "HiddenA")
        open_set = _create_set(client, "OpenB")
        resp = client.put(
            "/picture_sets/hidden", json={"ids": [hidden], "hidden": True}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"hidden_set_ids": [hidden]}
        # The state is the local file beside the vault, in the promised shape.
        with open(hidden_file, encoding="utf-8") as f:
            assert json.load(f) == {"hidden_set_ids": [hidden]}
        assert client.get("/picture_sets/hidden").json() == {"hidden_set_ids": [hidden]}

        resp = client.put(
            "/picture_sets/hidden", json={"ids": [hidden, open_set], "hidden": True}
        )
        assert resp.json() == {"hidden_set_ids": sorted([hidden, open_set])}
        resp = client.put(
            "/picture_sets/hidden", json={"ids": [hidden], "hidden": False}
        )
        assert resp.json() == {"hidden_set_ids": [open_set]}
        resp = client.put(
            "/picture_sets/hidden", json={"ids": [open_set], "hidden": False}
        )
        assert resp.json() == {"hidden_set_ids": []}
    finally:
        server.close()
        temp_dir.cleanup()
        gc.collect()


def test_hidden_sets_ignores_deleted_ids_and_prunes_the_file():
    temp_dir, client, server = _setup()
    try:
        hidden_file = os.path.join(server.vault.image_root, HIDDEN_SETS_FILENAME)
        gone = _create_set(client, "Gone")
        kept = _create_set(client, "Kept")
        resp = client.put(
            "/picture_sets/hidden", json={"ids": [gone, kept], "hidden": True}
        )
        assert resp.json() == {"hidden_set_ids": sorted([gone, kept])}

        assert client.delete(f"/picture_sets/{gone}").status_code == 200

        # A later write keeps only the ids the library still holds: the deleted
        # id is neither added back nor kept in the file.
        resp = client.put(
            "/picture_sets/hidden", json={"ids": [gone], "hidden": True}
        )
        assert resp.json() == {"hidden_set_ids": [kept]}
        with open(hidden_file, encoding="utf-8") as f:
            assert json.load(f)["hidden_set_ids"] == [kept]

        # The literal segment did not swallow the numeric one: both shapes
        # still resolve to their own route.
        assert client.get(f"/picture_sets/{kept}").status_code == 200
        assert client.get("/picture_sets/hidden").status_code == 200
    finally:
        server.close()
        temp_dir.cleanup()
        gc.collect()


def test_hidden_sets_read_is_scope_narrowed_and_write_owner_only():
    temp_dir, client, server = _setup()
    try:
        share = _create_set(client, "Shared")
        secret = _create_set(client, "Secret")
        resp = client.put(
            "/picture_sets/hidden", json={"ids": [share, secret], "hidden": True}
        )
        assert resp.json() == {"hidden_set_ids": sorted([share, secret])}

        token = client.post(
            "/users/me/token",
            json={
                "description": "set read",
                "scope": "READ",
                "resource_type": "picture_set",
                "resource_id": share,
            },
        ).json()["token"]
        bearer = TestClient(server.api)
        headers = {"Authorization": f"Bearer {token}"}

        # A set-scoped token learns whether ITS set is hidden, nothing about
        # the sets it cannot even list.
        assert bearer.get("/picture_sets/hidden", headers=headers).json() == {
            "hidden_set_ids": [share]
        }
        # And it cannot mark anything: the write is the owner's.
        assert bearer.put(
            "/picture_sets/hidden",
            headers=headers,
            json={"ids": [share], "hidden": False},
        ).status_code == 403
    finally:
        server.close()
        temp_dir.cleanup()
        gc.collect()
