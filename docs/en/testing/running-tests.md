---
title: "Run the tests"
description: "Run, debug and rerun Go, Python and Perl tests from the code or from the Tests view."
---

# Run the tests

Above each test open in the editor: **Run**, **Debug**, **Coverage**, then the last result (click it to see its output). A failure shows its output immediately.
Modified files are saved before each run.

**Rerun failed tests**: button of the Tests view, or Ctrl+Shift+F10. If you stop the rerun, the tests it did not reach stay failed.

Triskell uses `go test`, pytest (the project's own) and `prove`. **Ctrl+F10** runs the test under the cursor.

In Python, test files are the ones named by `python_files` in the pytest configuration (`pytest.toml`, `pytest.ini`, `pyproject.toml` with `[tool.pytest]` or `[tool.pytest.ini_options]`, `tox.ini`, `setup.cfg`); without it, `test_*.py` and `*_test.py`.

## The list of Python tests

pytest makes the list: it imports the tests, so the project's Python must have their dependencies. Triskell does not install them and does not read `requirements.txt`.
If pytest fails, the Tests view shows the cause and the Python used, then the tests read from the source.

With a [test command](custom-commands.md) for Python, pytest is not run for the list: it is always read from the source.

In a list read from the source:

- a parametrized test takes one line, which runs all its cases and combines their results;
- tests that are inherited, created at run time or have unusual names (`python_functions`, `python_classes`) do not appear.

## See also

- [Custom test commands](custom-commands.md): go through a container or a team script.
- [Test coverage](coverage.md).
- [Test database](../tools/database.md): follow PostgreSQL tables while a test runs.
