---
title: "Test coverage"
description: "See in the editor which lines were run by the tests, in Go, Python and Perl."
---

# Test coverage

**Tests** view, "with coverage" button: for the whole project, a file or a single test. Nothing to install in the project.

- **In the editor**, the line number is green if the line was run, red if it never was, orange if it was partly run (Go). A modified line loses its mark.
- **Go**: `go test` profile. Each package is measured by its own tests, like `go test -cover`.
- **Python**: counts like coverage.py (lines, `# pragma: no cover`), but without reading `.coveragerc`. During a measurement, pytest-cov is paused.
- **Perl**: lines run in the tests and their `fork`s; measuring slows the tests down.
- Programs started by a test in another process are not measured. Test files are left out of the calculation.
