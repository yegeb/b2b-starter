"""The scenario catalogue of the final measurement session.

Each scenario is one runnable definition: the API scaling mode, the load
profile, the journey mix, the think time, the state of the function
triggers, the fixture needs and the pass criteria that it adds. ``run_load.py
--scenario <name>`` runs it, and loadtest/SCENARIOS.md documents it.

Most profiles are relative to the capacity: the highest user count at
realistic pace (10-30 s think time) whose step passed the pass criteria in
the ``capacity`` scenario. Give it with ``--capacity``. Before the capacity
run, the catalogue uses an estimate (``CAPACITY_ESTIMATE``).

The module uses only the standard library, so the unit tests run without
Locust.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass, field

from .plan import DEFAULT_MIX, PlanError, Segment, SegmentProfile, StagedProfile, parse_mix
from .slo import STEP_LIMITS

# The cost of the trial-maximum stack per hour of a session at its peak:
# six t2d-standard-4 nodes, the c2d-standard-4 PostgreSQL VM, the
# e2-standard-2 Redis and generator VMs, the GKE cluster fee and the network
# (infra/README.md, "Cost per hour").
USD_PER_HOUR = 1.50

# Seeding a fresh fixture batch, copying it to the generator, the outcome
# check and the copy of the run directory, per run.
RUN_OVERHEAD_S = 300

# The capacity estimate before the capacity run measures it. On 5 December
# 2026, two e2-standard-2 nodes served about 10-12 requests per second at
# 25 fast-pace users. Trial-maximum sizing has about six times the API CPU,
# so about 60 requests per second. A realistic user sends about 0.25
# requests per second (about 7 requests per journey, 20 s think time and
# about 8 s per journey), so the estimate is about 240 users.
CAPACITY_ESTIMATE = 240

REALISTIC_WAIT = (10.0, 30.0)

# The scenario criteria of b2b_load/slo.py that a scenario can require.
CHECKS = ("stock", "async", "recovery", "scale_down", "autoscaler", "drift")
# The checks that read the samples of sample_cluster.py.
CLUSTER_CHECKS = frozenset({"scale_down", "autoscaler", "drift"})


@dataclass(frozen=True)
class Scenario:
    name: str
    title: str
    issue: str
    purpose: str
    # The load profile for a capacity in realistic users.
    profile: Callable[[int], StagedProfile | SegmentProfile]
    mix: str = DEFAULT_MIX
    wait: tuple[float, float] = REALISTIC_WAIT
    # The scaling modes that the scenario can run in.
    modes: tuple[str, ...] = ("hpa", "fixed")
    async_triggers: str = "paused"
    checks: tuple[str, ...] = ()
    # The limits that end the step sequence: a key of b2b_load.slo.STEP_LIMITS.
    step_limits: str = "slo"
    # Units of the stock product for the fixture batch.
    stock_units: int | None = None
    # The Sunday priority: scenarios with a higher number are dropped first.
    drop_order: int = 1
    # The run starts from the HPA baseline (b2b_load.preflight). The
    # others start warm, at any replica count after a complete rollout.
    cold_start: bool = False
    # False for a contention scenario: its requests wait for one lock on
    # purpose, so its latency is reported, not judged.
    judge_latency: bool = True

    @property
    def needs_cluster_samples(self) -> bool:
        """The autoscaler, drift and scale-down checks read the cluster samples."""
        return bool(CLUSTER_CHECKS.intersection(self.checks))

    notes: tuple[str, ...] = field(default_factory=tuple)

    def __post_init__(self):
        parse_mix(self.mix)
        unknown = set(self.checks) - set(CHECKS)
        if unknown:
            raise PlanError(f"{self.name}: unknown checks {sorted(unknown)}.")
        if not self.modes or set(self.modes) - {"hpa", "fixed"}:
            raise PlanError(f"{self.name}: the modes must be hpa or fixed.")
        if "scale_down" in self.checks and "fixed" in self.modes:
            # The scale-down criterion measures the return to the HPA minimum.
            raise PlanError(f"{self.name}: the scale_down check needs the HPA mode.")
        if self.async_triggers not in ("paused", "active"):
            raise PlanError(f"{self.name}: the triggers must be paused or active.")
        if self.step_limits not in STEP_LIMITS:
            raise PlanError(f"{self.name}: unknown step limits {self.step_limits}.")
        if "stock" in self.checks and not self.stock_units:
            raise PlanError(f"{self.name}: the stock check needs stock units.")

    def build(self, capacity: int) -> StagedProfile | SegmentProfile:
        if capacity < 4:
            raise PlanError("The capacity must be at least 4 users.")
        return self.profile(capacity)

    def load_s(self, capacity: int) -> float:
        """The seconds that Locust runs. A stepped run that stops early is shorter."""
        profile = self.build(capacity)
        if isinstance(profile, StagedProfile):
            return profile.phases()[-1][2]
        return profile.duration_s()

    def session_s(self, capacity: int) -> float:
        """The session time of the scenario: the load and the run overhead."""
        return self.load_s(capacity) + RUN_OVERHEAD_S

    def cost_usd(self, capacity: int) -> float:
        return round(self.session_s(capacity) / 3600 * USD_PER_HOUR, 2)

    def peak_users(self, capacity: int) -> int:
        return self.build(capacity).users


def share(capacity: int, factor: float) -> int:
    """A user count as a share of the capacity, at least one user."""
    return max(1, math.ceil(capacity * factor))


def steps(
    counts: list[int], hold_s: int, settle_s: int, spawn_rate: float, after: list[Segment]
) -> SegmentProfile:
    unique = sorted(set(counts))
    parts = [
        Segment(f"step-{users}", users, hold_s, spawn_rate, settle_s=settle_s, step=True)
        for users in unique
    ]
    return SegmentProfile(tuple(parts + after))


def recovery(users: int, spawn_rate: float = 5.0) -> list[Segment]:
    """A normal load after an overload, then a cooldown without users."""
    return [
        Segment("recovery", users, 360, spawn_rate),
        Segment("cooldown", 0, 120, spawn_rate, measured=False),
    ]


CAPACITY_STEPS = (50, 100, 150, 200, 250, 300, 400, 500)


def _capacity(_capacity: int) -> SegmentProfile:
    # Absolute steps: this run measures the capacity that the others use.
    return steps(list(CAPACITY_STEPS), 300, 60, 5.0, recovery(50))


# The ceiling steps past the largest capacity step (#316). The capacity run
# of 6 December passed all its steps up to 500 users, so its capacity is a
# lower bound. The ceiling run of 8 December passed every step up to 1200
# users, so the steps go on to 1600 (#335): the first failing step ends the
# steps, so a run that fails earlier is unchanged.
CEILING_STEPS = (500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600)
CEILING_WARM_UP_USERS = 300


def _ceiling(_capacity: int) -> SegmentProfile:
    # A warm-up at one new user a second lets the HPA scale out before the
    # first judged step, as the low capacity steps do, in 7 instead of 25
    # minutes. It is not measured, and the steps judge only their windows.
    warm_up = Segment("warm-up", CEILING_WARM_UP_USERS, 420, 1.0, measured=False)
    stepped = steps(list(CEILING_STEPS), 300, 60, 5.0, recovery(250))
    return SegmentProfile((warm_up, *stepped.segments))


# The split check steps as shares of the capacity (#335): one step below it,
# the capacity, and three steps past it.
SPLIT_CHECK_SHARES = (0.8, 1.0, 1.1, 1.2, 1.3)
SPLIT_CHECK_SPAWN_RATE = 5.0


def _split_check(capacity: int) -> SegmentProfile:
    # A short stepped run around a known capacity, one for each change of
    # the deployment. The warm-up to half the capacity at two new users a
    # second lets the HPA and the cluster autoscaler reach the maximum
    # before the first judged step. No recovery: the next arm starts warm.
    warm_up = Segment("warm-up", share(capacity, 0.5), 420, 2.0, measured=False)
    counts = sorted({share(capacity, factor) for factor in SPLIT_CHECK_SHARES})
    stepped = []
    previous = warm_up.users
    for users in counts:
        # The measurement starts 30 seconds after the ramp to the step ends,
        # and at least 60 seconds into the step. Above a capacity of 500
        # users the ramp from half the capacity to 0.8 of it takes longer
        # than 30 seconds: 78 seconds from 650 to 1,040 users at five a second.
        ramp_s = math.ceil(abs(users - previous) / SPLIT_CHECK_SPAWN_RATE)
        settle_s = max(60, ramp_s + 30)
        stepped.append(
            Segment(
                f"step-{users}", users, 300, SPLIT_CHECK_SPAWN_RATE, settle_s=settle_s, step=True
            )
        )
        previous = users
    cooldown = Segment("cooldown", 0, 120, SPLIT_CHECK_SPAWN_RATE, measured=False)
    return SegmentProfile((warm_up, *stepped, cooldown))


# The HPA target steps (#346): absolute user counts from the HPA baseline of
# three API pods to past the load at which every candidate target asks for
# the HPA maximum (about 225 users at 26 %, 435 at 40 % and 740 at 60 % on
# backend 409d27c).
TARGET_STEPS = (150, 300, 450, 600, 900)
TARGET_STEPS_SPAWN_RATE = 5.0


def _target_steps(_capacity: int) -> SegmentProfile:
    # From the HPA baseline with no warm-up, so the steps measure how each
    # target follows a rising load: the pods that it runs, the time to them
    # and the latency while they start. Each step is measured from 30 seconds
    # after its ramp ends, as in the split check.
    stepped = []
    previous = 0
    for users in TARGET_STEPS:
        ramp_s = math.ceil(abs(users - previous) / TARGET_STEPS_SPAWN_RATE)
        settle_s = max(60, ramp_s + 30)
        stepped.append(
            Segment(
                f"step-{users}", users, 300, TARGET_STEPS_SPAWN_RATE, settle_s=settle_s, step=True
            )
        )
        previous = users
    cooldown = Segment("cooldown", 0, 120, TARGET_STEPS_SPAWN_RATE, measured=False)
    return SegmentProfile((*stepped, cooldown))


def _overload(capacity: int) -> SegmentProfile:
    # Two steps: half the capacity, then 1.5 times it within about a minute.
    # The overload step fails on purpose, and the recovery at half the
    # capacity shows how fast the latency returns within the limits (#299).
    half = share(capacity, 0.5)
    peak = share(capacity, 1.5)
    return SegmentProfile(
        (
            # 10 users a second: 600 users at 2 a second took the whole step.
            Segment(f"step-{half}", half, 360, 10.0, settle_s=120, step=True),
            Segment(f"step-{peak}", peak, 300, 20.0, settle_s=60, step=True),
            *recovery(half),
        )
    )


def _spike(capacity: int) -> SegmentProfile:
    base = share(capacity, 0.25)
    return SegmentProfile(
        (
            Segment("baseline", base, 240, 5.0, settle_s=60),
            # 50 users a second: the full spike starts within seconds.
            Segment("spike", capacity, 480, 50.0, settle_s=120),
            Segment("recovery", base, 360, 50.0),
            Segment("cooldown", 0, 120, 5.0, measured=False),
        )
    )


def _staged(
    factor: float,
    measure_s: int,
    warmup_s: int = 120,
    cooldown_s: int = 120,
    spawn_rate: float = 5.0,
):
    def build(capacity: int) -> StagedProfile:
        return StagedProfile(share(capacity, factor), spawn_rate, warmup_s, measure_s, cooldown_s)

    return build


def _scale_down(capacity: int) -> SegmentProfile:
    return SegmentProfile(
        (
            # A quarter of the capacity first, as in spike: the HPA scales out
            # before the full load arrives. A jump from the baseline to the
            # full capacity in 40 s failed 143 of 5475 journeys with 504
            # answers in the 3.5 minutes that 17 new API pods took to start
            # (trial-max rehearsal of 6 December, #69). That cold jump is a
            # known limit, not what this scenario measures.
            Segment("warm-up", share(capacity, 0.25), 240, 5.0, settle_s=60),
            Segment("load", capacity, 420, 5.0, settle_s=120),
            Segment("taper-75", share(capacity, 0.75), 180, 5.0, settle_s=30),
            Segment("taper-50", share(capacity, 0.5), 180, 5.0, settle_s=30),
            Segment("taper-25", share(capacity, 0.25), 180, 5.0, settle_s=30),
            Segment("taper-10", share(capacity, 0.1), 180, 5.0, settle_s=30),
            # The HPA waits 5 minutes and then removes API_SCALE_DOWN_PODS
            # pods a minute: 7 minutes from 8 pods to 1 in the default profile, and
            # 3 minutes from 20 pods to 3 in trial-max. The cluster
            # autoscaler then removes the empty nodes.
            Segment("idle", 0, 1800, 5.0, measured=False),
        )
    )


# The breakpoint steps as shares of the capacity: from half of it to 2.5 times.
BREAKPOINT_SHARES = (0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5)

# The component stress runs step from half the capacity to 2.5 times.
COMPONENT_SHARES = (0.5, 1.0, 1.5, 2.0, 2.5)

# A traffic mix of writes only, and one of server-rendered pages only.
DATABASE_WRITE_MIX = "browse=0,cart=60,approval=25,quote=15"
STOREFRONT_PAGE_MIX = "browse=100,cart=0,approval=0,quote=0"

# The schedule of disrupt.py in the failures-under-load scenario, in seconds
# from the start of the run: after the ramp and the warm-up, 6 to 7 minutes
# apart, so that each action has time to end and the errors to stop.
DISRUPTION_SCHEDULE = "delete-pod@420,drain-node@840,rollout@1260"


def _stepped(shares: tuple[float, ...]):
    """Steps of 4 minutes, judged on their last 3, then a recovery at half the capacity."""

    def build(capacity: int) -> SegmentProfile:
        counts = [share(capacity, factor) for factor in shares]
        return steps(counts, 240, 60, 5.0, recovery(share(capacity, 0.5)))

    return build


def _stock(_capacity: int) -> StagedProfile:
    # 100 buyers start within 2 s and order at once.
    return StagedProfile(100, 50.0, 0, 180, 60)


CATALOGUE: dict[str, Scenario] = {
    s.name: s
    for s in (
        Scenario(
            "capacity",
            "Capacity steps at realistic pace",
            "#239",
            "Find the highest user count that meets the pass criteria at a realistic pace. "
            "Each step holds 5 minutes and is judged on its last 4. The first failing step "
            "ends the steps; a recovery phase at 50 users follows.",
            _capacity,
            checks=("recovery",),
            cold_start=True,
            notes=("The capacity of this run is the --capacity of the other scenarios.",),
        ),
        Scenario(
            "ceiling",
            "Ceiling steps past 500 users",
            "#316",
            "Find the request ceiling past the 500-user capacity step at a realistic pace: "
            "after a 7-minute warm-up to 300 users, steps of 500 to 1600 users hold 5 "
            "minutes each and are judged on their last 4. The first failing step ends the "
            "steps; a recovery phase at 250 users follows.",
            _ceiling,
            checks=("recovery",),
            modes=("hpa",),
            drop_order=1,
            notes=(
                "Run it with --processes 2: one Locust process uses one core and reaches "
                "about 70 % of it at 600 to 700 users.",
                "Seed 1605 slots. The capacity is the user count of the last passed step.",
            ),
        ),
        Scenario(
            "split-check",
            "Short steps around the capacity",
            "#335",
            "Compare two deployments at the same load past the capacity: after a 7-minute "
            "warm-up to half the capacity, steps of 80, 100, 110, 120 and 130 % of it hold 5 "
            "minutes each and are judged on their last 4. The first failing step ends the "
            "steps.",
            _split_check,
            modes=("hpa",),
            drop_order=2,
            notes=(
                "Run it with --processes 2 and the capacity of the last ceiling run.",
                "Seed 1.3 times the capacity plus 5 slots.",
            ),
        ),
        Scenario(
            "target-steps",
            "HPA target steps from rest",
            "#346",
            "Compare HPA targets where they differ: from the HPA baseline, steps of 150, 300, "
            "450, 600 and 900 users hold 5 minutes each and are judged from 30 seconds after "
            "their ramp. The first failing step ends the steps.",
            _target_steps,
            cold_start=True,
            drop_order=3,
            notes=(
                "Run it with --processes 2 and --sample-cluster, once for each target. The "
                "fixed mode, or an HPA with its minimum at its maximum, gives the reference.",
                "Seed 905 slots.",
            ),
        ),
        Scenario(
            "overload",
            "Overload and recovery",
            "#299",
            "Half the capacity for 5 minutes, then 1.5 times the capacity within about a "
            "minute for 5 minutes, then 6 minutes back at half the capacity. The overload "
            "step fails on purpose; the recovery criteria judge the return to the limits.",
            _overload,
            checks=("recovery",),
            modes=("hpa",),
            drop_order=2,
            notes=("Seed 1.5 times the capacity plus 5 slots.",),
        ),
        Scenario(
            "plateau",
            "Plateau for the HPA target sweep",
            "#314",
            "The default mix at 80 % of the capacity, reached at 2 new users a second, then "
            "3 minutes of warm-up and 7 measured minutes. Run it once for each HPA CPU target "
            "from the same rest state: the target that meets the limits with the fewest API "
            "pods wins.",
            _staged(0.8, 420, warmup_s=180, cooldown_s=60, spawn_rate=2.0),
            modes=("hpa",),
            drop_order=4,
            notes=(
                "Wait for the HPA minimum of API pods before each arm, so each target scales "
                "out from the same state.",
            ),
        ),
        Scenario(
            "spike",
            "Spike from baseline",
            "#239",
            "From a quarter of the capacity, jump to the capacity at 50 users a second and "
            "hold it for 8 minutes. Measure how fast the HPA and the cluster autoscaler react "
            "and whether requests fail while new pods and nodes start.",
            _spike,
            checks=("autoscaler", "recovery"),
            drop_order=2,
            cold_start=True,
        ),
        Scenario(
            "soak",
            "Soak at 70 % of capacity",
            "#239",
            "Hold 70 % of the capacity for 30 minutes. Compare the p95 of the first and the "
            "last 10 minutes and the memory of each API pod. Read the PostgreSQL "
            "connections from the component telemetry of the run.",
            _staged(0.7, 1800, warmup_s=180),
            checks=("drift",),
            drop_order=3,
        ),
        Scenario(
            "mix-read-heavy",
            "Read-heavy mix",
            "#239",
            "Mostly anonymous browsing and search at 70 % of the capacity.",
            _staged(0.7, 420),
            mix="browse=90,cart=5,approval=3,quote=2",
            drop_order=4,
        ),
        Scenario(
            "mix-write-heavy",
            "Write-heavy mix",
            "#239",
            "Mostly cart and checkout at 70 % of the capacity.",
            _staged(0.7, 420),
            mix="browse=10,cart=60,approval=20,quote=10",
            drop_order=3,
        ),
        Scenario(
            "mix-approval-heavy",
            "Approval-heavy mix",
            "#239",
            "Mostly approval requests, approver decisions and approved checkouts at 70 % of "
            "the capacity. The approver's pending list grows with the company's carts.",
            _staged(0.7, 420),
            mix="browse=20,cart=10,approval=60,quote=10",
            drop_order=4,
        ),
        Scenario(
            "mix-quote-heavy",
            "Quote-heavy mix",
            "#239",
            "Mostly quote requests, merchant edits, sends and acceptances at 70 % of the "
            "capacity. Run it with the triggers paused: each send stages a quote PDF.",
            _staged(0.7, 420),
            mix="browse=20,cart=10,approval=10,quote=60",
            drop_order=4,
        ),
        Scenario(
            "async-active",
            "Functions active under load",
            "#239",
            "The default mix at 20 % of the capacity with the notification and quote document "
            "triggers active. async_check.py reconcile-load then confirms one notification "
            "for each order and approval request and one PDF for each quote send.",
            _staged(0.2, 300),
            async_triggers="active",
            checks=("async",),
            notes=(
                "Check the project caps first: async_check.py plan. At a capacity of 240 "
                "users this run has about 700 journeys: about 280 orders from carts, 105 "
                "approval requests and 70 quote sends, so about 385 notifications and 70 PDFs.",
            ),
        ),
        Scenario(
            "stock",
            "Stock contention",
            "#239",
            "100 buyers order one unit of a product with 50 units at once, again and again "
            "for 3 minutes. The shop must sell exactly 50 units and refuse the rest.",
            _stock,
            mix="browse=0,cart=0,approval=0,quote=0,stock=100",
            wait=(0.0, 1.0),
            checks=("stock",),
            stock_units=50,
            judge_latency=False,
        ),
        Scenario(
            "breakpoint",
            "Breakpoint past the capacity",
            "#240",
            "Step from half the capacity to 2.5 times it, 4 minutes a step, until a step "
            "breaks: more than 1 % failed requests or a p95 above 5 s (read) or 10 s (write). "
            "A recovery phase at half the capacity follows. analyze_stress.py names the first "
            "component that saturated or failed and checks the recovery.",
            _stepped(BREAKPOINT_SHARES),
            checks=("recovery",),
            step_limits="breaking",
            drop_order=1,
            notes=(
                "Run it with --sample-cluster and --sample-data, so the analysis has every "
                "component.",
            ),
        ),
        Scenario(
            "stress-database",
            "Database-heavy write stress",
            "#240",
            "Only cart, approval and quote journeys, which write carts, orders, approvals and "
            "quotes, from half the capacity to 2.5 times it until a step breaks. It loads "
            "PostgreSQL and Redis more than the default mix.",
            _stepped(COMPONENT_SHARES),
            mix=DATABASE_WRITE_MIX,
            checks=("recovery",),
            step_limits="breaking",
            drop_order=2,
            notes=("Run it with --sample-cluster and --sample-data.",),
        ),
        Scenario(
            "stress-storefront",
            "Storefront-heavy page stress",
            "#240",
            "Only the browse journey: server-rendered pages, the listing search and product "
            "pages, from half the capacity to 2.5 times it until a step breaks. It loads the "
            "storefront more than the default mix.",
            _stepped(COMPONENT_SHARES),
            mix=STOREFRONT_PAGE_MIX,
            checks=("recovery",),
            step_limits="breaking",
            drop_order=2,
            notes=("Run it with --sample-cluster.",),
        ),
        Scenario(
            "failures-under-load",
            "Failures under load",
            "#240",
            "Hold 60 % of the capacity for 25 minutes while disrupt.py deletes an API pod, "
            "drains a node and rolls out the API. analyze_stress.py counts the errors in each "
            "disruption window and checks that they end within 2 minutes of each action.",
            _staged(0.6, 1500, warmup_s=180),
            drop_order=2,
            notes=(
                "Start disrupt.py with the same start as run_load.py and the schedule "
                f"{DISRUPTION_SCHEDULE}. The error and latency criteria of the run fail by "
                "design during the disruptions; the analysis judges the recovery.",
            ),
        ),
        Scenario(
            "scale-down",
            "Scale-down after load",
            "#239",
            "Hold the capacity, taper to 75, 50, 25 and 10 % in 3-minute steps, then stop "
            "the load and keep sampling for 30 minutes. The HPA and the cluster autoscaler "
            "must return to the baseline without failed requests.",
            _scale_down,
            modes=("hpa",),
            checks=("scale_down",),
            drop_order=3,
            cold_start=True,
        ),
    )
}


def get(name: str) -> Scenario:
    try:
        return CATALOGUE[name]
    except KeyError:
        raise PlanError(f"Unknown scenario {name!r}. Use one of {', '.join(CATALOGUE)}.") from None


def catalogue_rows(capacity: int) -> list[dict]:
    """One row for each scenario, for the documentation and the run order."""
    rows = []
    for scenario in CATALOGUE.values():
        rows.append(
            {
                "name": scenario.name,
                "title": scenario.title,
                "issue": scenario.issue,
                "peak_users": scenario.peak_users(capacity),
                "think_s": f"{scenario.wait[0]:g}-{scenario.wait[1]:g}",
                "triggers": scenario.async_triggers,
                "load_min": round(scenario.load_s(capacity) / 60, 1),
                "session_min": round(scenario.session_s(capacity) / 60, 1),
                "cost_usd": scenario.cost_usd(capacity),
                "drop_order": scenario.drop_order,
                "start": "baseline" if scenario.cold_start else "warm",
            }
        )
    return rows
