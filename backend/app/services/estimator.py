"""Deterministic waiting-time estimation (no ML).

Model: list scheduling across k open counters.
  * Each open counter becomes free after `remaining` minutes:
      - busy counter: max(avg - elapsed, 1)   (long-running services never report 0)
      - idle counter: 0
  * Customers ahead are assigned in order to the earliest-free counter, each
    occupying it for `avg` minutes.
  * The customer's estimated wait = the earliest free time after all customers
    ahead have been assigned.

`avg` = mean duration of the most recent completed services (min 5 samples,
last 14 days), otherwise the queue's configured default duration.

If the queue cannot serve anyone (paused/closed or no open counters) the
estimate is `None` with a reason — never a misleading 0.
"""

import heapq
from dataclasses import dataclass


@dataclass(frozen=True)
class WaitEstimate:
    minutes: int | None
    reason: str | None  # None when estimate available
    avg_service_minutes: float
    active_counters: int
    basis: str  # "historical" | "default"


def estimate_wait_minutes(
    people_ahead: int,
    open_counters: int,
    avg_service_minutes: float,
    in_progress_elapsed: list[float] | None = None,
) -> float | None:
    if open_counters <= 0:
        return None
    avg = max(avg_service_minutes, 0.5)
    elapsed = sorted(in_progress_elapsed or [], reverse=True)[:open_counters]
    free_at = [max(avg - e, 1.0) for e in elapsed]
    free_at += [0.0] * (open_counters - len(free_at))
    heapq.heapify(free_at)
    for _ in range(max(people_ahead, 0)):
        t = heapq.heappop(free_at)
        heapq.heappush(free_at, t + avg)
    return free_at[0]


def build_estimate(
    *,
    queue_status: str,
    people_ahead: int,
    open_counters: int,
    avg_service_minutes: float,
    basis: str,
    in_progress_elapsed: list[float] | None = None,
) -> WaitEstimate:
    if queue_status == "CLOSED":
        return WaitEstimate(None, "queue_closed", avg_service_minutes, open_counters, basis)
    if queue_status == "PAUSED":
        return WaitEstimate(None, "queue_paused", avg_service_minutes, open_counters, basis)
    raw = estimate_wait_minutes(people_ahead, open_counters, avg_service_minutes, in_progress_elapsed)
    if raw is None:
        return WaitEstimate(None, "no_open_counters", avg_service_minutes, 0, basis)
    return WaitEstimate(int(round(raw)), None, avg_service_minutes, open_counters, basis)
