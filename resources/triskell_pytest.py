"""Extension pytest : émet la collecte et les résultats en JSON, une ligne par événement."""
import json
import os

_fd = int(os.environ["TRISKELL_FD"])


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
