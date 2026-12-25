"""Couverture des lignes Python avec la seule bibliothèque standard, pour l'extension pytest de Triskell."""
import ast
import os
import re
import sys
import threading

_SKIPPED = {".git", "node_modules", "__pycache__", ".venv", "venv", "site-packages", "dist-packages"}
_PRAGMA = re.compile(r"#\s*pragma[:\s]?\s*no\s*cover", re.IGNORECASE)


class Cover:
    def __init__(self, root):
        self.root = os.path.realpath(root) + os.sep
        self.seen = {}
        self.wanted = {}
        # Python 3.12+ : chaque ligne n'est signalée qu'une fois, le code garde presque sa vitesse.
        monitoring = getattr(sys, "monitoring", None)
        if os.environ.get("TRISKELL_COVER_TRACE"):
            monitoring = None
        self.monitoring = monitoring
        if monitoring:
            self.tool = next(i for i in (4, 3, 5, 2) if monitoring.get_tool(i) is None)
            monitoring.use_tool_id(self.tool, "triskell")
            monitoring.register_callback(self.tool, monitoring.events.LINE, self._line)
            monitoring.set_events(self.tool, monitoring.events.LINE)
        else:
            self.tracer = self._call
            threading.settrace(self.tracer)
            sys.settrace(self.tracer)

    def _lines(self, name):
        """Lignes déjà vues de ce fichier, ou None s'il n'est pas à mesurer."""
        try:
            return self.wanted[name]
        except KeyError:
            path = os.path.realpath(name)
            inside = path.startswith(self.root) and not _SKIPPED.intersection(path[len(self.root):].split(os.sep))
            base = os.path.basename(path)
            test = base.startswith("test_") or base.endswith("_test.py") or base == "conftest.py"
            lines = self.seen.setdefault(path, set()) if inside and base.endswith(".py") and not test else None
            self.wanted[name] = lines
            return lines

    def _line(self, code, line):
        lines = self._lines(code.co_filename)
        if lines is not None:
            lines.add(line)
        return self.monitoring.DISABLE

    def _call(self, frame, event, arg):
        lines = self._lines(frame.f_code.co_filename)
        if lines is None:
            return None

        def local(frame, event, arg):
            if event == "line":
                lines.add(frame.f_lineno)
            return local

        return local

    def stop(self):
        """Lignes lancées et oubliées par fichier ; None si un autre outil a pris la place de la mesure."""
        if self.monitoring:
            self.monitoring.set_events(self.tool, 0)
            self.monitoring.free_tool_id(self.tool)
        else:
            lost = sys.gettrace() != self.tracer
            sys.settrace(None)
            threading.settrace(None)
            if lost:
                return None
        files = []
        for path, seen in self.seen.items():
            try:
                with open(path, "rb") as f:
                    lines, starts = executable(f.read(), path)
            except (OSError, SyntaxError, ValueError):
                continue
            hit = {starts.get(i, i) for i in lines & seen}
            miss = {starts.get(i, i) for i in lines} - hit
            files.append({"path": path, "hit": sorted(hit), "miss": sorted(miss)})
        return files


def executable(source, path):
    """Lignes qui portent du code (sans docstrings ni « pragma: no cover »), et début de leur instruction."""
    tree = ast.parse(source, path)
    lines = set()
    todo = [compile(source, path, "exec", dont_inherit=True)]
    while todo:
        code = todo.pop()
        if hasattr(code, "co_lines"):
            lines.update(line for _, _, line in code.co_lines() if line)
        else:
            import dis

            lines.update(line for _, line in dis.findlinestarts(code) if line)
        todo.extend(c for c in code.co_consts if hasattr(c, "co_code"))
    text = source.splitlines()
    excluded = {i for i, line in enumerate(text, 1) if _PRAGMA.search(line.decode("utf-8", "replace"))}
    # Comme coverage.py : une instruction sur plusieurs lignes compte une fois, à sa première ligne.
    starts = {}
    for node in ast.walk(tree):
        if not isinstance(node, ast.stmt):
            continue
        first = min([node.lineno] + [d.lineno for d in getattr(node, "decorator_list", [])])
        body = getattr(node, "body", None)
        cases = getattr(node, "cases", None)
        end = body[0].lineno - 1 if body else cases[0].pattern.lineno - 1 if cases else node.end_lineno
        starts.update((i, node.lineno) for i in range(node.lineno, end + 1))
        doc = isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str)
        if doc or node.lineno in excluded or first in excluded:
            lines.difference_update(range(first, node.end_lineno + 1))
        elif isinstance(node, ast.If) and getattr(node.test, "attr", getattr(node.test, "id", "")) == "TYPE_CHECKING":
            lines.difference_update(range(first, body[-1].end_lineno + 1))
    # Un module vide a tout de même une instruction, sur une ligne sans texte.
    return {i for i in lines if i <= len(text) and text[i - 1].strip() and not text[i - 1].lstrip().startswith(b"#")}, starts
