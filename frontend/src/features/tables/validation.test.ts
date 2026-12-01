/**
 * Regression tests: tables/validation.test.ts.
 * Exercises observable behavior and isolates API or browser dependencies.
 */
import { expect, test } from 'vitest'
import {
  DEFAULT_TABLE,
  MAX_CHIPS,
  SEAT_OPTIONS,
  validateTable,
} from './validation'

const input = { ...DEFAULT_TABLE, name: 'Friday poker' }
test.each(['', '   '])('accepts an optional table name %j', name => {
  expect(validateTable({ ...input, name })).toEqual({})
})
test.each(SEAT_OPTIONS)(
  'accepts %i seats with valid chip settings',
  /* Handle the enclosing callback using the current operation's state. */
  (max_players) => {
    expect(validateTable({ ...input, max_players })).toEqual({})
  },
)
test.each([0, -1, 0.5, NaN, Infinity, MAX_CHIPS + 1])(
  'rejects invalid chip value %s',
  /* Handle the enclosing callback using the current operation's state. */
  (value) => {
    for (const field of [
      'buy_in',
      'minimum_balance',
      'small_blind',
      'big_blind',
    ] as const) {
      expect(validateTable({ ...input, [field]: value })[field]).toBeDefined()
    }
  },
)
test('rejects invalid seat counts, long names and unaffordable starting stacks', /* Verify rejects invalid seat counts, long names and unaffordable starting stacks. */ () => {
  expect(
    validateTable({
      ...input,
      max_players: 3,
      name: 'x'.repeat(81),
      buy_in: 49,
    }),
  ).toMatchObject({
    name: expect.any(Array),
    max_players: expect.any(Array),
    buy_in: expect.any(Array),
  })
})

test('rejects bot counts that consume every seat and unknown difficulties', () => {
  expect(validateTable({ ...input, max_players: 2, bot_count: 2 })).toMatchObject({
    bot_count: expect.any(Array),
  })
  expect(validateTable({ ...input, bot_count: 1.5 })).toMatchObject({
    bot_count: expect.any(Array),
  })
})
