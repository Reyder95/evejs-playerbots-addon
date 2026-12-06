"""Find-and-replace patches for EveJS source files.

Two add-ons can change the same EveJS file when each ships edits instead of a
whole copy. An edit is a piece of stock text (``find``) and what replaces it
(``replace``). Applying an edit needs ``find`` exactly once in the file; an
edit whose ``replace`` text is already there exactly once is already applied.
Removing an edit turns ``replace`` back into ``find``. So each add-on can be
installed, upgraded or removed on its own, in any order, as long as the edits
of different add-ons do not touch the same lines.

A patch file (JSON)::

    {"path": "server/src/x.js", "stockSha256": "...",
     "edits": [{"id": "short-name", "find": "...", "replace": "..."}]}

This module has no dependencies outside the standard library; it is copied
as is into every add-on that ships patches.
"""

from __future__ import annotations

import difflib
import hashlib
import json
from pathlib import Path

FORMAT = 1


class PatchError(RuntimeError):
    pass


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _to_lf(text: str) -> tuple[str, bool]:
    """Edits are written with LF line ends; a CRLF file (a Windows checkout)
    is matched as LF and written back as CRLF."""
    crlf = text.count("\r\n") > text.count("\n") // 2 and "\r\n" in text
    return (text.replace("\r\n", "\n") if crlf else text), crlf


def _from_lf(text: str, crlf: bool) -> str:
    return text.replace("\n", "\r\n") if crlf else text


def edit_state(text: str, edit: dict) -> str:
    """'applied', 'pending' or 'conflict' for one edit against a file's text."""
    find, replace = edit["find"], edit["replace"]
    if replace and text.count(replace) == 1 and (find not in replace or text.count(find) <= replace.count(find)):
        return "applied"
    if text.count(find) == 1:
        return "pending"
    return "conflict"


def apply_edits(text: str, edits: list[dict], *, path: str = "") -> tuple[str, list[str]]:
    """The text with every pending edit applied, and the ids applied now.

    Raises PatchError (and changes nothing) when an edit cannot be placed."""
    text, crlf = _to_lf(text)
    states = [(edit, edit_state(text, edit)) for edit in edits]
    bad = [edit.get("id", "?") for edit, state in states if state == "conflict"]
    if bad:
        raise PatchError(f"{path}: these edits do not fit this file (it was changed by hand or by another version): {', '.join(bad)}")
    applied = []
    for edit, state in states:
        if state != "pending":
            continue
        if text.count(edit["find"]) != 1:
            raise PatchError(f"{path}: edit {edit.get('id', '?')} no longer fits after the edits before it")
        text = text.replace(edit["find"], edit["replace"], 1)
        applied.append(edit.get("id", "?"))
    return _from_lf(text, crlf), applied


def remove_edits(text: str, edits: list[dict], *, path: str = "") -> tuple[str, list[str]]:
    """The text with every applied edit turned back into stock text."""
    text, crlf = _to_lf(text)
    removed = []
    for edit in reversed(edits):
        if edit_state(text, edit) != "applied":
            continue
        text = text.replace(edit["replace"], edit["find"], 1)
        removed.append(edit.get("id", "?"))
    return _from_lf(text, crlf), removed


def check(text: str, edits: list[dict]) -> dict:
    """Counts of applied, pending and conflicting edits."""
    text, _ = _to_lf(text)
    out = {"applied": [], "pending": [], "conflict": []}
    for edit in edits:
        out[edit_state(text, edit)].append(edit.get("id", "?"))
    return out


def read_patch(path: Path) -> dict:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if data.get("format", FORMAT) != FORMAT or not isinstance(data.get("edits"), list):
        raise PatchError(f"{path}: not a patch file this tool understands")
    return data


def read_text(path: Path) -> str:
    return Path(path).read_bytes().decode("utf-8")


def write_text(path: Path, text: str) -> None:
    Path(path).write_bytes(text.encode("utf-8"))


def make_edits(stock: str, changed: str, *, prefix: str = "edit", context: int = 2) -> list[dict]:
    """Edits that turn ``stock`` into ``changed``; each find and replace is
    unique in its file (context lines are added until it is)."""
    stock, _ = _to_lf(stock)
    changed, _ = _to_lf(changed)
    old = stock.splitlines(keepends=True)
    new = changed.splitlines(keepends=True)
    matcher = difflib.SequenceMatcher(a=old, b=new, autojunk=False)
    hunks = [[i1, i2, j1, j2] for tag, i1, i2, j1, j2 in matcher.get_opcodes() if tag != "equal"]
    if not hunks:
        return []

    def widen(hunk, by):
        i1, i2, j1, j2 = hunk
        before = min(by, i1, j1)
        after = min(by, len(old) - i2, len(new) - j2)
        return [i1 - before, i2 + after, j1 - before, j2 + after]

    def merge(items):
        out = []
        for hunk in sorted(items):
            if out and hunk[0] <= out[-1][1]:
                last = out[-1]
                out[-1] = [last[0], max(last[1], hunk[1]), last[2], max(last[3], hunk[3])]
            else:
                out.append(list(hunk))
        return out

    spans = merge([widen(hunk, context) for hunk in hunks])
    for _ in range(200):
        changed_any = False
        grown = []
        for hunk in spans:
            find = "".join(old[hunk[0]:hunk[1]])
            replace = "".join(new[hunk[2]:hunk[3]])
            if not find or stock.count(find) != 1 or changed.count(replace) != 1:
                grown.append(widen(hunk, 1))
                changed_any = True
            else:
                grown.append(hunk)
        spans = merge(grown)
        if not changed_any:
            break
    edits = []
    for index, (i1, i2, j1, j2) in enumerate(spans, start=1):
        edits.append({"id": f"{prefix}-{index}", "find": "".join(old[i1:i2]), "replace": "".join(new[j1:j2])})
    result, _ = apply_edits(stock, edits)
    if result != changed:
        raise PatchError("the edits do not reproduce the changed file")
    return edits
