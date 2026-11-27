from app.auth.rate_limit import LoginRateLimiter


class FakeClock:
    def __init__(self) -> None:
        self.t = 0.0

    def __call__(self) -> float:
        return self.t


def test_blocks_after_max_attempts_within_the_window():
    clock = FakeClock()
    limiter = LoginRateLimiter(max_attempts=3, window_seconds=60.0, clock=clock)
    for _ in range(3):
        assert not limiter.is_blocked("a@b.com")
        limiter.record_failure("a@b.com")
    assert limiter.is_blocked("a@b.com")


def test_different_keys_are_independent():
    clock = FakeClock()
    limiter = LoginRateLimiter(max_attempts=1, window_seconds=60.0, clock=clock)
    limiter.record_failure("a@b.com")
    assert limiter.is_blocked("a@b.com")
    assert not limiter.is_blocked("someone-else@b.com")


def test_old_attempts_fall_outside_the_window():
    clock = FakeClock()
    limiter = LoginRateLimiter(max_attempts=2, window_seconds=60.0, clock=clock)
    limiter.record_failure("a@b.com")
    clock.t += 61.0  # past the window
    limiter.record_failure("a@b.com")
    assert not limiter.is_blocked("a@b.com")  # only 1 attempt still counts


def test_reset_clears_the_block():
    clock = FakeClock()
    limiter = LoginRateLimiter(max_attempts=1, window_seconds=60.0, clock=clock)
    limiter.record_failure("a@b.com")
    assert limiter.is_blocked("a@b.com")
    limiter.reset("a@b.com")
    assert not limiter.is_blocked("a@b.com")


def test_a_key_is_forgotten_once_its_attempts_leave_the_window():
    clock = FakeClock()
    limiter = LoginRateLimiter(max_attempts=2, window_seconds=60.0, clock=clock)
    limiter.record_failure("a@b.com")
    limiter.record_failure("c@d.com")
    assert limiter.tracked_keys() == 2

    clock.t += 61.0
    assert not limiter.is_blocked("a@b.com")
    assert not limiter.is_blocked("c@d.com")

    assert limiter.tracked_keys() == 0


def test_asking_about_an_unknown_key_stores_nothing():
    limiter = LoginRateLimiter(max_attempts=2, window_seconds=60.0, clock=FakeClock())

    for n in range(100):
        assert not limiter.is_blocked(f"never-failed-{n}@b.com")

    assert limiter.tracked_keys() == 0


def test_the_number_of_remembered_keys_is_capped():
    clock = FakeClock()
    limiter = LoginRateLimiter(max_attempts=1, window_seconds=60.0, clock=clock, max_keys=3)
    for n in range(10):
        clock.t += 1.0
        limiter.record_failure(f"key-{n}")

    assert limiter.tracked_keys() == 3
    # The most recent keys are the ones kept, and still blocked.
    assert limiter.is_blocked("key-9")
    assert limiter.is_blocked("key-7")
    assert not limiter.is_blocked("key-0")


def test_at_the_cap_expired_keys_go_before_live_ones():
    clock = FakeClock()
    limiter = LoginRateLimiter(max_attempts=1, window_seconds=60.0, clock=clock, max_keys=2)
    limiter.record_failure("old")
    clock.t += 61.0
    limiter.record_failure("live")

    limiter.record_failure("new")

    assert limiter.is_blocked("live")
    assert limiter.is_blocked("new")
    assert limiter.tracked_keys() == 2
