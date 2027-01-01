"""Governance-only coordination around the frozen Scanner selection registry.

The Scanner implementation and production fingerprint are deliberately
unchanged. The lock coordinates explicit local governance API writers, not
backup/restore, old binaries or remote sync participants.
"""
from __future__ import annotations

from contextlib import contextmanager
from copy import copy
import os

from app.strategy.production_selection_policy import (
    ProductionStrategySelectionRegistry, SelectionPolicyError,
)


class ManagedSelectionRegistry(ProductionStrategySelectionRegistry):
    def read_policy_state(self):
        """Return one reference generation and the existing baseline-aware pin.

        The per-read copy holds the captured reference for all of the frozen
        resolver's internal reads. No shared registry mutation or file write.
        The immutable policy snapshots keep the referenced policy identities.
        """
        reference, reason = self._load_reference()
        view = copy(self)
        view._load_reference = lambda: (reference, reason)
        resolution = view.resolve_active_selection_policy()
        pin = view.pin_active_selection_policy()
        return pin, resolution, reference, reason

    @contextmanager
    def _writer_lock(self):
        """Nonblocking OS-owned local lock shared by activation and rollback."""
        try:
            self.runtime_dir.mkdir(parents=True, exist_ok=True)
            handle = (self.runtime_dir / ".selection-writer.lock").open("a+b")
        except OSError as exc:
            raise SelectionPolicyError("SELECTION_POLICY_LOCK_UNAVAILABLE",
                                       "운영 정책 변경 잠금을 열 수 없습니다.") from exc
        # Do not delete the lock file: replacing its inode can split writers.
        # Windows permits byte-range locks beyond EOF; POSIX uses flock.
        with handle:
            locked = False
            try:
                try:
                    handle.seek(0)
                    if os.name == "nt":
                        import msvcrt
                        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                    else:
                        import fcntl
                        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    locked = True
                except OSError as exc:
                    raise SelectionPolicyError("SELECTION_POLICY_WRITER_BUSY",
                                               "다른 운영 정책 변경 작업이 진행 중입니다.") from exc
                yield
            finally:
                if locked:
                    handle.seek(0)
                    if os.name == "nt":
                        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                    else:
                        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)

    def activate_approved_policy(self, *, approval_artifact_id: str,
                                 expected_active_policy_id: str | None):
        # Reject unapproved operations without creating a lock directory.
        # The frozen implementation validates the approval again under lock.
        self._validated_approval(approval_artifact_id)
        with self._writer_lock():
            return super().activate_approved_policy(
                approval_artifact_id=approval_artifact_id,
                expected_active_policy_id=expected_active_policy_id,
            )

    def rollback_selection_policy(self, *, expected_active_policy_id: str):
        if not self.active_path.exists():
            raise SelectionPolicyError("ACTIVE_REFERENCE_NOT_AVAILABLE",
                                       "Rollback할 active reference가 없습니다.")
        with self._writer_lock():
            return super().rollback_selection_policy(
                expected_active_policy_id=expected_active_policy_id,
            )
