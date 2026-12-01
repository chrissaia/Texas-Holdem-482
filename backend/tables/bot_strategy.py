"""Rule-based poker decisions that consume only a bot's private and public state."""

import random

from .poker import RANK_VALUES, best_hand

HAND_STRENGTH = {
    0: 0.18,
    1: 0.38,
    2: 0.58,
    3: 0.72,
    4: 0.80,
    5: 0.84,
    6: 0.91,
    7: 0.97,
    8: 0.99,
    9: 1.0,
}


def _starting_strength(hole_cards):
    values = sorted((RANK_VALUES[card[0]] for card in hole_cards), reverse=True)
    high, low = values
    pair_bonus = 0.30 if high == low else 0
    suited_bonus = 0.06 if hole_cards[0][1] == hole_cards[1][1] else 0
    gap = high - low - 1
    connected_bonus = 0.08 if gap == 0 else 0.04 if gap == 1 else 0
    high_card_bonus = max(0, high - 10) * 0.035
    return min(0.95, 0.12 + (high + low - 4) * 0.022 + pair_bonus + suited_bonus + connected_bonus + high_card_bonus)


def _has_draw(hole_cards, board):
    cards = [*hole_cards, *board]
    suits = [card[1] for card in cards]
    if max(suits.count(suit) for suit in set(suits)) >= 4:
        return True

    values = {RANK_VALUES[card[0]] for card in cards}
    if 14 in values:
        values.add(1)
    return any(
        sum(value in values for value in range(start, start + 5)) == 4
        for start in range(1, 11)
    )


def _hand_strength(hole_cards, board, street):
    if street == "preflop" or len(board) < 3:
        return _starting_strength(hole_cards)
    rank, _ = best_hand([*hole_cards, *board])
    strength = HAND_STRENGTH[rank[0]]
    if len(board) < 5 and _has_draw(hole_cards, board):
        strength = min(0.95, strength + 0.12)
    return strength


def choose_bot_action(
    *,
    hole_cards,
    board,
    street,
    pot,
    amount_to_call,
    stack,
    legal_actions,
    difficulty="medium",
    rng=None,
):
    """Choose one legal move from a deliberately restricted information snapshot."""
    if difficulty not in {"easy", "medium", "hard"}:
        raise ValueError("Unknown bot difficulty.")
    if rng is None:
        rng = random.Random()

    strength = _hand_strength(hole_cards, board, street)
    thresholds = {"easy": 0.12, "medium": 0.10, "hard": 0.06}
    raise_thresholds = {"easy": 0.84, "medium": 0.73, "hard": 0.68}
    call_price = amount_to_call / max(1, pot + amount_to_call)
    can_raise = legal_actions["raise"]
    can_call = legal_actions["call"]
    can_check = legal_actions["check"]
    can_fold = legal_actions["fold"]
    can_all_in = legal_actions["all_in"]

    if amount_to_call and can_call:
        if stack <= amount_to_call and can_all_in and strength >= call_price:
            return "all_in", None
        if (
            can_raise
            and strength >= raise_thresholds[difficulty]
            and rng.random() < {"easy": 0.08, "medium": 0.48, "hard": 0.62}[difficulty]
        ):
            target = legal_actions["min_raise_to"]
            if difficulty == "hard":
                target = min(
                    legal_actions["max_raise_to"],
                    max(target, legal_actions["min_raise_to"] + pot // 2),
                )
            return "raise", target
        if strength >= call_price + thresholds[difficulty]:
            return "call", None
        if difficulty == "easy" and strength >= 0.25 and rng.random() < 0.65:
            return "call", None
        if can_fold:
            return "fold", None
        return "call", None

    if can_raise and (
        strength >= raise_thresholds[difficulty]
        or (difficulty != "easy" and strength >= 0.52 and rng.random() < 0.08)
        or (difficulty == "easy" and rng.random() < 0.02)
    ):
        return "raise", legal_actions["min_raise_to"]
    if can_check:
        return "check", None
    if can_all_in and strength >= raise_thresholds[difficulty]:
        return "all_in", None
    if can_fold:
        return "fold", None
    if can_call:
        return "call", None
    raise ValueError("The bot has no available legal action.")
