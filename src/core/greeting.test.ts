import { describe, expect, it } from 'vitest';
import { legendGreeting } from './greeting';

const at = (hour: number): Date => new Date(2026, 11, 25, hour, 30, 0);

describe('legendGreeting', () => {
  it('uses morning, day, evening and night ranges', () => {
    expect(legendGreeting(at(5))).toBe('Доброе утро!');
    expect(legendGreeting(at(11))).toBe('Доброе утро!');
    expect(legendGreeting(at(12))).toBe('Добрый день!');
    expect(legendGreeting(at(17))).toBe('Добрый день!');
    expect(legendGreeting(at(18))).toBe('Добрый вечер!');
    expect(legendGreeting(at(22))).toBe('Добрый вечер!');
    expect(legendGreeting(at(23))).toBe('Доброй ночи!');
    expect(legendGreeting(at(0))).toBe('Доброй ночи!');
    expect(legendGreeting(at(4))).toBe('Доброй ночи!');
  });
});
