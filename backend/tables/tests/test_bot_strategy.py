"""Focused tests for bot decisions and their permitted information boundary."""

import random

import pytest

from tables.bot_strategy import choose_bot_action


def legal(**changes):
    return {
        "fold": True,
        "check": False,
        "call": True,
        "raise": True,
        "all_in": True,
        "amount_to_call": 10,
        "min_raise_to": 30,
        "max_raise_to": 100,
        **changes,
    }


def test_bot_folds_a_weak_hand_against_an_unreasonable_price():
    move = choose_bot_action(
        hole_cards=["2c", "7d"],
        board=["As", "Kh", "Qc"],
        street="flop",
        pot=20,
        amount_to_call=100,
        stack=200,
        legal_actions=legal(),
        rng=random.Random(3),
    )
    assert move == ("fold", None)


def test_bot_raises_strong_hands_only_to_a_legal_target():
    move = choose_bot_action(
        hole_cards=["As", "Ah"],
        board=[],
        street="preflop",
        pot=15,
        amount_to_call=0,
        stack=100,
        legal_actions=legal(check=True, call=False, min_raise_to=20),
        rng=random.Random(3),
    )
    assert move == ("raise", 20)


def test_bot_calls_good_pot_odds_checks_and_uses_short_stack_all_in():
    call = choose_bot_action(
        hole_cards=["As", "Kd"],
        board=[],
        street="preflop",
        pot=100,
        amount_to_call=10,
        stack=100,
        legal_actions=legal(**{"raise": False}),
        rng=random.Random(3),
    )
    check = choose_bot_action(
        hole_cards=["2c", "7d"],
        board=[],
        street="preflop",
        pot=10,
        amount_to_call=0,
        stack=100,
        legal_actions=legal(check=True, call=False, all_in=False, **{"raise": False}),
        rng=random.Random(3),
    )
    all_in = choose_bot_action(
        hole_cards=["As", "Ah"],
        board=[],
        street="preflop",
        pot=10,
        amount_to_call=10,
        stack=5,
        legal_actions=legal(amount_to_call=10, max_raise_to=15, min_raise_to=20),
        rng=random.Random(3),
    )
    assert call == ("call", None)
    assert check == ("check", None)
    assert all_in == ("all_in", None)


def test_bot_uses_only_passed_cards_and_available_actions():
    state = {
        "hole_cards": ["As", "Ah"],
        "board": [],
        "street": "preflop",
        "pot": 15,
        "amount_to_call": 0,
        "stack": 100,
        "legal_actions": legal(check=True, call=False),
        "difficulty": "medium",
        "rng": random.Random(3),
    }
    assert choose_bot_action(**state) == ("raise", 30)
    with pytest.raises(TypeError):
        choose_bot_action(**state, deck=["2c"])


@pytest.mark.parametrize(
    "legal_actions,expected",
    [
        (legal(fold=False, all_in=False, **{"raise": False}), ("call", None)),
        (legal(check=True, call=False, all_in=False, **{"raise": False}), ("check", None)),
    ],
)
def test_bot_falls_back_to_the_only_legal_passive_action(legal_actions, expected):
    move = choose_bot_action(
        hole_cards=["As", "Ah"],
        board=[],
        street="preflop",
        pot=15,
        amount_to_call=0 if legal_actions["check"] else 10,
        stack=100,
        legal_actions=legal_actions,
        rng=random.Random(3),
    )
    assert move == expected


def test_invalid_difficulty_is_rejected():
    with pytest.raises(ValueError, match="Unknown bot difficulty"):
        choose_bot_action(
            hole_cards=["As", "Ah"],
            board=[],
            street="preflop",
            pot=0,
            amount_to_call=0,
            stack=100,
            legal_actions=legal(check=True),
            difficulty="expert",
        )
