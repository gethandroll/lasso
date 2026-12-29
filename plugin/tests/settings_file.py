"""The owner's settings for a test: in a home folder of their own, never the one of whoever runs the
tests. No variable but HOME says where the settings are."""
import atexit
import json
import os
import shutil
import tempfile

_folder = tempfile.mkdtemp()
atexit.register(shutil.rmtree, _folder, ignore_errors=True)


def settings_env(settings, **tokens):
    """The environment that makes `settings` the owner's: a home folder that has them, and the variables its tokens are in."""
    home = tempfile.mkdtemp(dir=_folder)
    os.makedirs(os.path.join(home, ".config", "lasso"))
    with open(os.path.join(home, ".config", "lasso", "settings.json"), "w", encoding="utf-8") as fh:
        json.dump(settings, fh)
    return {"HOME": home, **tokens}


def lasso_env(url, client_id="id", secret="secret"):
    """The environment of an owner whose Lasso is at `url`."""
    return settings_env({"lasso": {"url": url, "token": {"env": "LASSO_TOKEN"}}}, LASSO_TOKEN=f"{client_id}:{secret}")


NO_SETTINGS = {"HOME": tempfile.mkdtemp(dir=_folder)}


def labs_env(cloudflare="https://lab.example", local=None, **more):
    """The environment of an owner with a lab on Cloudflare at `cloudflare`, and one on this computer at `local`, if given.
    Their tokens are `t` and `local`."""
    settings = {"runs_in": "local", **more}
    if cloudflare:
        settings["lab"] = {"url": cloudflare, "token": {"env": "TEST_LAB_TOKEN"}}
    if local:
        settings["local_lab"] = {"url": local, "token": {"env": "TEST_LOCAL_TOKEN"}}
    return settings_env(settings, TEST_LAB_TOKEN="t", TEST_LOCAL_TOKEN="local")
