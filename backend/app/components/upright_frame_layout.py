"""Discrete hole-based layout, independent of CAD and persistence."""
from math import ceil, floor


def regular_layout(start, end, span, direction, horizontal_every, first_side='left'):
    if span < 1 or end <= start or (end - start) % span:
        raise ValueError('常规段必须由至少一个完整分格构成。')
    count = (end - start) // span
    rows = []
    for i in range(count):
        low, high = start + i * span, start + (i + 1) * span
        reverse = (first_side == 'right') != (direction == 'alternate' and bool(i % 2))
        left, right = (high, low) if reverse else (low, high)
        rows.append({'kind': 'diagonal', 'left': left, 'right': right})
    levels = [start, end] if horizontal_every == 0 else sorted({*range(start, end + 1, horizontal_every * span), end})
    return [{'kind': 'horizontal', 'left': i, 'right': i} for i in levels] + rows


def available_heights(low, high, end_margins, pitch, bottom, top, span):
    if pitch <= 0 or span < 1 or high < low:
        return []
    fixed = end_margins + (bottom + top) * pitch
    first = max(1, ceil((low - fixed - 1e-7) / (span * pitch)))
    last = floor((high - fixed + 1e-7) / (span * pitch))
    return [round(fixed + n * span * pitch, 6) for n in range(first, last + 1)]
