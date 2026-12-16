"""Mission design physics on pykep.

pykep and pygmo take about 6 s to import (heyoka, sympy, matplotlib, scipy come with them), which is
long enough to fail an MCP client's connection timeout when a machine is busy. They are registered
here as lazy modules: `import pykep as pk` costs nothing, and the real import happens on first use.
Constants needed at import time live in physics.bodies as literals, checked against pykep in the tests.
"""

import importlib.util
import sys
import threading
import types

_LOCK = threading.RLock()


class _Lazy(types.ModuleType):
    """A module that runs its real import on first use.

    importlib's LazyLoader does not work here: it loads on any attribute, and the import statement
    itself reads __spec__, so `import pykep as pk` would load pykep at once.
    """

    def __getattribute__(self, attr):
        plain = types.ModuleType.__getattribute__
        if attr == "__spec__":
            return plain(self, attr)
        with _LOCK:  # other threads wait for a load in progress; the loading thread passes through
            state = plain(self, "__dict__")
            if type(self) is _Lazy and not state.get("_loading"):
                state["_loading"] = True
                try:
                    plain(self, "__spec__").loader.exec_module(self)
                except BaseException:
                    state["_loading"] = False
                    raise
                del state["_loading"]
                object.__setattr__(self, "__class__", types.ModuleType)
        return types.ModuleType.__getattribute__(self, attr)


def _lazy(name: str) -> None:
    if name in sys.modules:
        return
    spec = importlib.util.find_spec(name)
    if spec is None or spec.loader is None:
        return  # not installed: let the ordinary import raise its own error
    module = importlib.util.module_from_spec(spec)
    object.__setattr__(module, "__class__", _Lazy)
    sys.modules[name] = module


for _name in ("pykep", "pygmo"):
    _lazy(_name)
