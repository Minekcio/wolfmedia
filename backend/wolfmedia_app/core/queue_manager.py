"""Thread-safe background job queue with progress, pause/resume, subprocess cancellation, and history."""

from __future__ import annotations

import subprocess
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass
class QueueJob:
    id: str
    kind: str  # "grab" | "forge_image" | "forge_video" | "forge_audio" | "enhance"
    title: str
    status: str = "queued"  # queued | running | completed | failed | cancelled
    progress: float = 0.0
    stage: str = "Queued"
    speed: str = ""
    eta: str = ""
    input_paths: list[str] = field(default_factory=list)
    output_paths: list[str] = field(default_factory=list)
    error: str = ""
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    meta: dict[str, Any] = field(default_factory=dict)


class JobContext:
    """Handle passed to worker callables for progress reporting and cooperative cancellation."""

    def __init__(self, manager: QueueManager, job_id: str) -> None:
        self._manager = manager
        self.job_id = job_id
        self._cancel_event = threading.Event()
        self._proc_lock = threading.Lock()
        self._active_proc: subprocess.Popen[Any] | None = None

    @property
    def is_cancelled(self) -> bool:
        return self._cancel_event.is_set()

    def register_process(self, proc: subprocess.Popen[Any] | None) -> None:
        with self._proc_lock:
            self._active_proc = proc
        if proc is not None and self._cancel_event.is_set():
            self._terminate_proc(proc)

    def _terminate_proc(self, proc: subprocess.Popen[Any]) -> None:
        try:
            proc.terminate()
            proc.wait(timeout=2)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass

    def cancel(self) -> None:
        self._cancel_event.set()
        with self._proc_lock:
            proc = self._active_proc
        if proc is not None:
            self._terminate_proc(proc)

    def update(
        self,
        *,
        title: str | None = None,
        progress: float | None = None,
        stage: str | None = None,
        speed: str | None = None,
        eta: str | None = None,
        output_paths: list[str] | None = None,
        meta_patch: dict[str, Any] | None = None,
    ) -> None:
        self._manager._update_job(
            self.job_id,
            title=title,
            progress=progress,
            stage=stage,
            speed=speed,
            eta=eta,
            output_paths=output_paths,
            meta_patch=meta_patch,
        )


JobRunner = Callable[[JobContext], list[str]]


class QueueManager:
    """Manages queued media tasks with pause/resume and safe cancellation."""

    def __init__(self, max_workers: int = 2) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, QueueJob] = {}
        self._order: list[str] = []
        self._runners: dict[str, JobRunner] = {}
        self._contexts: dict[str, JobContext] = {}
        self._paused = False
        self._max_workers = max(1, max_workers)
        self._active_count = 0

    def enqueue(
        self,
        *,
        kind: str,
        title: str,
        runner: JobRunner,
        input_paths: list[str] | None = None,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        job_id = uuid.uuid4().hex[:12]
        job = QueueJob(
            id=job_id,
            kind=kind,
            title=title,
            input_paths=list(input_paths or []),
            meta=dict(meta or {}),
        )
        ctx = JobContext(self, job_id)
        with self._lock:
            self._jobs[job_id] = job
            self._order.insert(0, job_id)
            self._runners[job_id] = runner
            self._contexts[job_id] = ctx
        self._dispatch()
        return asdict(job)

    def _dispatch(self) -> None:
        to_start: list[tuple[str, JobRunner, JobContext]] = []
        with self._lock:
            if self._paused:
                return
            # Start oldest queued jobs first (order has newest at index 0)
            for job_id in reversed(self._order):
                if self._active_count >= self._max_workers:
                    break
                job = self._jobs[job_id]
                if job.status == "queued" and job_id in self._runners:
                    job.status = "running"
                    job.stage = "Starting..."
                    self._active_count += 1
                    to_start.append((job_id, self._runners[job_id], self._contexts[job_id]))

        for job_id, runner, ctx in to_start:
            thread = threading.Thread(
                target=self._run_job, args=(job_id, runner, ctx), daemon=True
            )
            thread.start()

    def _run_job(self, job_id: str, runner: JobRunner, ctx: JobContext) -> None:
        try:
            outputs = runner(ctx)
            with self._lock:
                job = self._jobs.get(job_id)
                if job is not None:
                    if ctx.is_cancelled:
                        job.status = "cancelled"
                        job.stage = "Cancelled"
                    else:
                        job.status = "completed"
                        job.progress = 100.0
                        job.stage = "Completed"
                        job.speed = ""
                        job.eta = ""
                        job.output_paths = outputs
                    job.finished_at = time.time()
        except Exception as exc:
            with self._lock:
                job = self._jobs.get(job_id)
                if job is not None:
                    if ctx.is_cancelled:
                        job.status = "cancelled"
                        job.stage = "Cancelled"
                    else:
                        job.status = "failed"
                        job.stage = "Failed"
                        job.error = str(exc)
                    job.finished_at = time.time()
        finally:
            ctx.register_process(None)
            with self._lock:
                self._active_count = max(0, self._active_count - 1)
            self._dispatch()

    def _update_job(
        self,
        job_id: str,
        *,
        title: str | None = None,
        progress: float | None = None,
        stage: str | None = None,
        speed: str | None = None,
        eta: str | None = None,
        output_paths: list[str] | None = None,
        meta_patch: dict[str, Any] | None = None,
    ) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            if title is not None and title.strip():
                job.title = title.strip()[:160]
            if progress is not None:
                job.progress = max(0.0, min(100.0, round(float(progress), 1)))
            if stage is not None:
                job.stage = stage
            if speed is not None:
                job.speed = speed
            if eta is not None:
                job.eta = eta
            if output_paths is not None:
                job.output_paths = list(output_paths)
            if meta_patch:
                job.meta.update(meta_patch)

    def set_max_workers(self, max_workers: int) -> None:
        """Update concurrency limit at runtime and immediately dispatch queued jobs if raised."""
        clamped = max(1, min(6, int(max_workers)))
        with self._lock:
            self._max_workers = clamped
        self._dispatch()

    def pause_queue(self) -> bool:
        with self._lock:
            self._paused = True
        return True

    def resume_queue(self) -> bool:
        with self._lock:
            self._paused = False
        self._dispatch()
        return True

    def cancel_job(self, job_id: str) -> bool:
        ctx: JobContext | None = None
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return False
            if job.status == "queued":
                job.status = "cancelled"
                job.stage = "Cancelled"
                job.finished_at = time.time()
                return True
            if job.status == "running":
                ctx = self._contexts.get(job_id)
                job.stage = "Cancelling..."
        if ctx is not None:
            ctx.cancel()
            return True
        return False

    def cancel_all(self) -> int:
        """Cancel every queued and running job and terminate active subprocesses on shutdown."""
        ctxs: list[JobContext] = []
        cancelled = 0
        with self._lock:
            self._paused = True
            for job in self._jobs.values():
                if job.status == "queued":
                    job.status = "cancelled"
                    job.stage = "Cancelled"
                    job.finished_at = time.time()
                    cancelled += 1
                elif job.status == "running":
                    ctx = self._contexts.get(job.id)
                    if ctx is not None:
                        ctxs.append(ctx)
                    job.stage = "Cancelling..."
                    cancelled += 1
        for ctx in ctxs:
            try:
                ctx.cancel()
            except Exception:
                pass
        return cancelled

    def remove_job(self, job_id: str) -> bool:
        """Remove a single finished/queued job (cancelling it first if running)."""
        ctx: JobContext | None = None
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return False
            if job.status == "running":
                ctx = self._contexts.get(job_id)
            del self._jobs[job_id]
            self._order = [jid for jid in self._order if jid != job_id]
            self._runners.pop(job_id, None)
            self._contexts.pop(job_id, None)
        if ctx is not None:
            ctx.cancel()
        return True

    def clear_finished(self) -> int:
        removed = 0
        with self._lock:
            keep: list[str] = []
            for jid in self._order:
                status = self._jobs[jid].status
                if status in ("completed", "failed", "cancelled"):
                    del self._jobs[jid]
                    self._runners.pop(jid, None)
                    self._contexts.pop(jid, None)
                    removed += 1
                else:
                    keep.append(jid)
            self._order = keep
        return removed

    def list_jobs(self) -> dict[str, Any]:
        with self._lock:
            return {
                "paused": self._paused,
                "activeCount": self._active_count,
                "jobs": [asdict(self._jobs[jid]) for jid in self._order if jid in self._jobs],
            }
