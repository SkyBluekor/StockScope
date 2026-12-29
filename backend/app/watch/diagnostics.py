"""Bounded process-local timing telemetry. No identifiers, account data or prices."""
from collections import Counter, deque
from math import ceil
from statistics import fmean


class WatchDiagnostics:
    def __init__(self):
        self.counts = Counter()
        self.samples = {}
        self.acked = set()

    def count(self, name, n=1):
        self.counts[name] += n

    def measure(self, name, seconds):
        if 0 <= seconds <= 86400:
            self.samples.setdefault(name, deque(maxlen=2048)).append(seconds * 1000)

    def event(self, seconds, source):
        self.count("events_saved")
        self.measure("receipt_to_saved_" + source, seconds)

    def acknowledge(self, events, now):
        # Accept only known server events, first receipt per sequence. An ACK
        # proves a visible client's JS committed, not that a person read it.
        for seq, stamp in events:
            if seq in self.acked:
                continue
            self.acked.add(seq)
            self.measure("receipt_to_visible", (now-stamp).total_seconds())
            self.count("visible_acks")
        if len(self.acked) > 8192:
            self.acked = set(sorted(self.acked)[-4096:])

    def report(self, dropped, states):
        def stats(values):
            xs = sorted(values)
            return dict(n=len(xs), mean_ms=round(fmean(xs), 2), p95_ms=round(xs[ceil(.95*len(xs))-1], 2))
        offered = self.counts["offered"]
        return dict(counts=dict(self.counts), queue_dropped=dropped,
                    queue_drop_pct=100*dropped/offered if offered else None,
                    states=dict(Counter(states)),
                    latency={k:stats(v) for k,v in self.samples.items() if v},
                    scope="PROCESS_LIFETIME", upstream_missing=None)
