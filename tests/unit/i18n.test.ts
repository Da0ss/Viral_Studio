import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getPlan } from '@/lib/billing-plans';
import { dictionaries, isMessageKey, translateMessage } from '@/lib/i18n/messages';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('i18n dictionaries', () => {
  it('defines every message key returned by actions, routes and schemas', () => {
    const used = new Set(sourceFiles('src').flatMap((file) => [...readFileSync(file, 'utf8').matchAll(/'(msg\.[A-Za-z]+\.[A-Za-z]+)'/g)].map((match) => match[1])));
    expect(used.size).toBeGreaterThan(100);
    expect([...used].filter((key) => !isMessageKey(key))).toEqual([]);
  });

  it('has no Russian text left in the English dictionary', () => {
    expect(Object.entries(dictionaries.en).filter(([, value]) => /[А-Яа-яЁё]/.test(value))).toEqual([]);
  });

  it('has no empty translations', () => {
    for (const locale of ['ru', 'en', 'kk'] as const) expect(Object.entries(dictionaries[locale]).filter(([, value]) => !value.trim())).toEqual([]);
  });

  it('translates message keys per locale and passes unknown text through unchanged', () => {
    expect(translateMessage('en', 'msg.auth.invalidCredentials')).toBe('The email or password is incorrect.');
    expect(translateMessage('kk', 'msg.auth.invalidCredentials')).toBe('Email немесе құпиясөз қате.');
    expect(translateMessage('ru', 'msg.auth.invalidCredentials')).toBe('Email или пароль указаны неверно.');
    expect(translateMessage('en', 'plain text')).toBe('plain text');
  });
});

describe('free plan promise', () => {
  // Free gives a number of videos every month (private.billing_plans). No text may promise only one free video.
  const freeLimit = String(getPlan('free').generationLimit);
  const oneFree = /first video is free|перв\S* ролик\S* бесплатн|алғашқы ролик тегін/i;

  it('never says that only the first video is free', () => {
    for (const dictionary of Object.values(dictionaries)) {
      expect(Object.values(dictionary).filter((text) => oneFree.test(String(text)))).toEqual([]);
    }
  });

  it('states the Free monthly limit wherever the free videos are promised', () => {
    for (const dictionary of Object.values(dictionaries)) {
      for (const key of ['auth.register.subtitle', 'onboarding.questionSubtitle', 'generation.firstFree', 'generation.afterFirstPlans', 'pricing.subtitle'] as const) {
        expect(dictionary[key]).toContain(freeLimit);
      }
    }
  });
});
