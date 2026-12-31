---
title: "Run the tests"
description: "Run, debug and rerun Go, Python and Perl tests from the code or from the Tests view."
---

# Run the tests

Above each test open in the editor: **Run**, **Debug**, **Coverage**, then the last result (click it to see its output). A failure shows its output immediately.
Modified files are saved before each run.

**Rerun failed tests**: button of the Tests view, or Ctrl+Shift+F10. If you stop the rerun, the tests it did not reach stay failed.

Triskell uses `go test`, pytest (the project's own) and `prove`. **Ctrl+F10** runs the test under the cursor.

## See also

- [Custom test commands](custom-commands.md): go through a container or a team script.
- [Test coverage](coverage.md).
- [Test database](../tools/database.md): follow PostgreSQL tables while a test runs.
