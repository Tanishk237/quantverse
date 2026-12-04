"""Quantverse helpers and the per-run Python namespace."""

import ast
import base64
import builtins
import io
import json
import math
import sys
import traceback
import types

MAX_POINTS = 1_000
MAX_SERIES = 4
MAX_FIGURES = 2
MAX_IMAGE_BYTES = 320_000
STANDARD_MODULES = {
    "array", "bisect", "collections", "csv", "datetime", "decimal",
    "fractions", "functools", "heapq", "itertools", "json", "math", "operator",
    "random", "re", "statistics", "string", "typing",
}
modules = STANDARD_MODULES | set(filter(None, enabled_packages.split(",")))
series = []
figures = []


def plot(values, label="Series"):
    """Send up to 1,000 numeric or missing points to the workspace chart."""
    if len(series) >= MAX_SERIES:
        raise ValueError("Use no more than four series per run.")
    label = str(label).strip()[:64] or "Series"
    if any(item["label"] == label for item in series):
        raise ValueError("Give each plot series a distinct label.")
    points = []
    for index, value in enumerate(values):
        if index >= MAX_POINTS:
            raise ValueError("Plot at most 1,000 observations per series.")
        point = None if value is None else float(value)
        points.append(point if point is not None and math.isfinite(point) else None)
    if len(points) < 2 or not any(point is not None for point in points):
        raise ValueError("Plot at least two observations with one finite value.")
    series.append({"label": label, "values": points})


def show_plot(figure):
    """Preview a Matplotlib figure through a size-limited PNG."""
    if len(figures) >= MAX_FIGURES:
        raise ValueError("Show at most two figures per run.")
    width, height = figure.get_size_inches()
    if not (0 < width <= 12 and 0 < height <= 9):
        raise ValueError("Use a Matplotlib figure up to 12 by 9 inches.")
    image = io.BytesIO()
    figure.savefig(image, format="png", dpi=85)
    if image.getbuffer().nbytes > MAX_IMAGE_BYTES:
        raise ValueError("The figure exceeded the plot output limit. Try a simpler figure.")
    figures.append(base64.b64encode(image.getvalue()).decode("ascii"))


def module_allowed(name):
    return name.partition(".")[0] in modules


def safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level or not module_allowed(name):
        raise ImportError(f"Module {name!r} is outside this lab's import list.")
    return builtins.__import__(name, globals, locals, fromlist, level)


def validate(source):
    # The browser sandbox enforces isolation. These checks give learners an early,
    # actionable error for direct use of unavailable Python capabilities.
    tree = ast.parse(source, filename="workspace.py")
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if not module_allowed(alias.name):
                    raise ImportError(f"Module {alias.name!r} is outside this lab's import list.")
        elif isinstance(node, ast.ImportFrom):
            if node.level or node.module is None or not module_allowed(node.module):
                raise ImportError(f"Module {node.module!r} is outside this lab's import list.")
    return compile(tree, "workspace.py", "exec")


toolkit = types.ModuleType("quantverse")
toolkit.plot = plot
toolkit.show_plot = show_plot
toolkit.sample_csv = sample_csv
sys.modules["quantverse"] = toolkit
modules.add("quantverse")
# Exclude paths, dynamic code evaluation, debuggers and interactive exit helpers.
hidden = {"breakpoint", "compile", "eval", "exec", "exit", "input", "open", "quit", "help", "license", "credits", "copyright"}
limited = {name:value for name, value in vars(builtins).items() if name not in hidden}
limited["__import__"] = safe_import
learner = {"__builtins__":limited, "__name__":"__main__"}
status = None
error = ""
try:
    exec(validate(learner_code), learner)
    if grading_code:
        try:
            exec(compile(grading_code, "check.py", "exec"), learner.copy())
            status = "passed"
        except Exception:
            status = "review"
except BaseException as problem:
    error = "".join(traceback.format_exception(type(problem), problem, problem.__traceback__, limit=-4))[-3500:]
sys.stdout.flush()
sys.stderr.flush()
json.dumps({"check":status,"error":error,"series":series,"figures":figures}, allow_nan=False)
