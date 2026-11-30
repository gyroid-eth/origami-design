from __future__ import annotations

from itertools import cycle
from typing import Iterable, Sequence, TypeVar

T = TypeVar("T")


def _mask(pattern: Sequence[bool | int]) -> list[bool]:
    if not pattern:
        raise ValueError("pattern must not be empty")
    return [bool(item) for item in pattern]


def dispatch(items: Iterable[T], pattern: Sequence[bool | int]) -> tuple[list[T], list[T]]:
    """Split items by a cycling boolean pattern; 0/False goes to A and 1/True goes to B."""

    a: list[T] = []
    b: list[T] = []
    for item, bit in zip(items, cycle(_mask(pattern))):
        (b if bit else a).append(item)
    return a, b


def weave(pattern: Sequence[bool | int], a: Iterable[T], b: Iterable[T]) -> list[T]:
    """Merge two streams by a cycling pattern; 0/False consumes A and 1/True consumes B."""

    streams = {False: iter(a), True: iter(b)}
    out: list[T] = []
    for bit in cycle(_mask(pattern)):
        try:
            out.append(next(streams[bit]))
        except StopIteration:
            if all(next_item is None for next_item in (next(streams[False], None), next(streams[True], None))):
                return out
            raise ValueError("weave pattern requested an exhausted stream") from None


def cull(items: Iterable[T], pattern: Sequence[bool | int]) -> list[T]:
    """Keep items where the cycling boolean pattern is true."""

    return [item for item, keep in zip(items, cycle(_mask(pattern))) if keep]


def shift(items: Sequence[T], n: int) -> list[T]:
    """Wrap-shift a sequence by n slots; positive n moves the tail to the front."""

    values = list(items)
    if not values:
        return []
    offset = int(n) % len(values)
    return values[-offset:] + values[:-offset] if offset else values
