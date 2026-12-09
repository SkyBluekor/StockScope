"""Read-only filesystem separation check; not an OS sandbox."""
from __future__ import annotations

import argparse
import stat
from pathlib import Path


class IsolationError(ValueError):
    pass


def _check_tree(root: Path, target: Path) -> None:
    pending = [target]
    while pending:
        path = pending.pop()
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        # Detect Windows junctions/reparse points even on Python 3.11.
        if (stat.S_ISLNK(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
                or path.resolve(strict=True) != path
                or not path.resolve(strict=True).is_relative_to(root)):
            raise IsolationError("Development runtime/config contains a redirected path")
        if stat.S_ISDIR(info.st_mode):
            pending.extend(path.iterdir())
        elif stat.S_ISREG(info.st_mode):
            if info.st_nlink > 1:
                raise IsolationError("Development runtime/config contains a hard-linked file")
        else:
            raise IsolationError("Development runtime/config contains an unsupported file")


def check_isolated_checkout(development: Path, personal: Path) -> None:
    root, personal = development.resolve(strict=True), personal.resolve(strict=True)
    if not (root / "backend").is_dir() or not (personal / "backend").is_dir():
        raise IsolationError("Both checkouts must contain a backend directory")
    if root == personal or root.is_relative_to(personal) or personal.is_relative_to(root):
        raise IsolationError("Development and personal checkouts must be separate directories")
    # Check the ancestor itself, not just runtime, including empty junctions.
    backend = root / "backend"
    info = backend.lstat()
    if (stat.S_ISLNK(info.st_mode)
            or getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
            or backend.resolve(strict=True) != backend):
        raise IsolationError("Development backend contains a redirected path")
    for target in (backend / "runtime", root / ".env"):
        _check_tree(root, target)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("development", type=Path)
    parser.add_argument("personal", type=Path)
    args = parser.parse_args()
    try:
        check_isolated_checkout(args.development, args.personal)
    except (OSError, ValueError, RuntimeError) as exc:
        print("ISOLATION_HOLD:", exc)
        return 1
    print("ISOLATED_CHECKOUT_PATHS_VERIFIED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
