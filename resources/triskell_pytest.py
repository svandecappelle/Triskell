"""Extension pytest : émet la collecte et les résultats en JSON, une ligne par événement."""
import json
import os

import pytest

# Sous Windows, le lanceur de Python peut ne pas transmettre un descripteur : un tube nommé le remplace.
_pipe = os.environ.get("TRISKELL_PIPE")
_fd = os.open(_pipe, os.O_WRONLY | os.O_BINARY) if _pipe else int(os.environ["TRISKELL_FD"])
_cover = None
if os.environ.get("TRISKELL_COVER"):
    # Dès maintenant : les modules du projet s'exécutent en partie à leur import.
    from triskell_cover import Cover

    _cover = Cover(os.environ["TRISKELL_COVER"])


def _emit(**event):
    os.write(_fd, (json.dumps(event) + "\n").encode())


def pytest_collection_modifyitems(session, config, items):
    if config.option.collectonly:
        for item in items:
            _emit(node=item.nodeid, path=str(item.path))


def pytest_runtest_logstart(nodeid, location):
    _emit(node=nodeid, state="running")


def pytest_runtest_logreport(report):
    failed = report.outcome == "failed"
    if report.when != "call" and report.outcome == "passed":
        return
    _emit(
        node=report.nodeid,
        state=report.outcome,
        ms=round(report.duration * 1000),
        output=(report.longreprtext if failed else "") + "".join(f"\n--- {n} ---\n{t}" for n, t in report.sections),
    )


def pytest_collectreport(report):
    if report.outcome == "failed":
        _emit(node=report.nodeid, state="failed", output=report.longreprtext)


@pytest.hookimpl(hookwrapper=True)
def pytest_load_initial_conftests(early_config):
    # Deux mesures à la fois se gêneraient : celle de pytest-cov attend le prochain lancement ordinaire.
    if _cover and hasattr(early_config.known_args_namespace, "no_cov"):
        early_config.known_args_namespace.no_cov = True
    yield


def pytest_unconfigure():
    if _cover:
        _emit(coverage=_cover.stop())
