import { describe, expect, it } from 'vitest';
import {
  formatPartialDate,
  birthdayInput,
  partialDateInput,
  daysUntil,
  formatBirthday,
  nextBirthday,
  parseBirthday,
  parseDueInput,
  parsePartialDate,
  rhythmStatus,
} from './dates';

describe('dates', () => {
  it('parses birthdays as people type them', () => {
    expect(parseBirthday('24.10.')).toBe('--10-24');
    expect(parseBirthday('4.3.1985')).toBe('1985-03-04');
    expect(parseBirthday('1985-03-04')).toBe('1985-03-04');
    expect(parseBirthday('')).toBeNull();
    expect(parseBirthday('31.02.')).toBeUndefined();
    expect(parseBirthday('morgen')).toBeUndefined();
  });

  it('formats birthdays with and without year', () => {
    expect(formatBirthday('--10-24', 'de')).toBe('24. Oktober');
    expect(formatBirthday('1985-10-24', 'en')).toBe('October 24, 1985');
  });

  it('computes the next birthday', () => {
    const today = new Date(2026, 9, 11);
    expect(nextBirthday('1979-10-24', today)).toEqual({ days: 13, turns: 47 });
    expect(nextBirthday('--10-11', today)).toEqual({ days: 0, turns: null });
    expect(nextBirthday('--01-01', today).days).toBe(82);
  });

  it('shows a month in words, a year alone, a full date medium', () => {
    expect(formatPartialDate('2023-05', 'en')).toBe('May 2023');
    expect(formatPartialDate('2023-05', 'de')).toBe('Mai 2023');
    expect(formatPartialDate('2023-03', 'de')).toBe('März 2023');
    expect(formatPartialDate('2023', 'en')).toBe('2023');
    expect(formatPartialDate('2023-05-02', 'en')).toBe('May 2, 2023');
    expect(formatPartialDate('2023-05-02', 'de')).toBe('02.05.2023');
  });

  it('abbreviates the month in periods, where two dates share a line', () => {
    expect(formatPartialDate('2023-09', 'en', true)).toBe('Sep 2023');
    expect(formatPartialDate('2023-09', 'de', true)).toMatch(/^Sep/);
    expect(formatPartialDate('2023-05-02', 'en', true)).toBe('May 2, 2023');
    expect(formatPartialDate('2023', 'en', true)).toBe('2023');
  });

  it('parses partial dates', () => {
    expect(parsePartialDate('2017')).toBe('2017');
    expect(parsePartialDate('3/2026')).toBe('2026-03');
    expect(parsePartialDate('2.10.2026')).toBe('2026-10-02');
    expect(parsePartialDate('irgendwann')).toBeUndefined();
  });
});

describe('follow-up dates', () => {
  const today = new Date(2026, 9, 11);

  it('parses relative and absolute due dates', () => {
    expect(parseDueInput('2w', today)).toBe('2026-10-25');
    expect(parseDueInput('3d', today)).toBe('2026-10-14');
    expect(parseDueInput('1m', today)).toBe('2026-11-11');
    expect(parseDueInput('25.10.', today)).toBe('2026-10-25');
    expect(parseDueInput('1.2.', today)).toBe('2027-02-01');
    expect(parseDueInput('31.02.', today)).toBeNull();
    expect(parseDueInput('bald', today)).toBeNull();
  });

  it('computes the contact rhythm', () => {
    expect(rhythmStatus(null, null, today)).toBeNull();
    expect(rhythmStatus(21, null, today)).toMatchObject({ neverContacted: true, due: null });
    // Without a contact, counted from when the rhythm was set.
    const fresh = rhythmStatus(30, null, today, new Date(2026, 9, 1).toISOString())!;
    expect(fresh).toMatchObject({ neverContacted: true, overdueDays: 0 });
    expect(fresh.due!.getDate()).toBe(31);
    expect(rhythmStatus(30, null, today, new Date(2026, 7, 1).toISOString())!.overdueDays).toBe(41);
    const ok = rhythmStatus(21, new Date(2026, 9, 2, 14).toISOString(), today)!;
    expect(ok.overdueDays).toBe(0);
    expect(daysUntil(ok.due!, today)).toBe(12);
    expect(rhythmStatus(30, new Date(2026, 7, 1).toISOString(), today)!.overdueDays).toBe(41);
  });
});

describe('date inputs', () => {
  it('shows stored dates the way they are typed, and reads them back unchanged', () => {
    expect(birthdayInput('1985-10-24')).toBe('24.10.1985');
    expect(birthdayInput('--03-08')).toBe('8.3.');
    expect(birthdayInput(null)).toBeNull();
    for (const value of ['1985-10-24', '--03-08', '2000-02-29']) {
      expect(parseBirthday(birthdayInput(value)!)).toBe(value);
    }
    expect(partialDateInput('2017')).toBe('2017');
    expect(partialDateInput('2026-03')).toBe('3/2026');
    expect(partialDateInput('2026-10-02')).toBe('2.10.2026');
    for (const value of ['2017', '2026-03', '2026-10-02']) {
      expect(parsePartialDate(partialDateInput(value)!)).toBe(value);
    }
  });
});
