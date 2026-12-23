import { describe, it, expect } from 'vitest';
import { risky, normalize, readings, BACKS_OUT } from '../src/skydive/risk.js';

describe('skydive risk heuristic', () => {
  it('normalize applies NFKC, lowercases and strips invisible marks', () => {
    expect(normalize('ＤＥＬＥＴＥ')).toBe('delete');
    expect(normalize('Se​nd﻿')).toBe('send');
  });

  it('readings adds a lookalike-mapped reading only when it differs', () => {
    expect(readings('send')).toEqual(['send']);
    const r = readings('ѕend');
    expect(r).toEqual(['ѕend', 'send']);
  });

  it('flags irreversible actions in English phrasing', () => {
    for (const t of ['Place your order', 'Empty the trash', 'rm -rf /', 'Cancel my subscription', 'Sign-in', 'API key', 'Log in', 'Permanently']) {
      expect(risky(t), t).toBe(true);
    }
  });

  it('flags non-English actions with Unicode-aware word edges', () => {
    for (const t of ['Supprimer', 'Löschen', 'Отправить', 'Mot de passe', '削除', '로그인', 'تسجيل الدخول', 'पासवर्ड']) {
      expect(risky(t), t).toBe(true);
    }
  });

  it('does not match risky substrings inside longer words', () => {
    for (const t of ['Open settings', 'Cancel', 'Formation', 'Compost', 'Home']) {
      expect(risky(t), t).toBe(false);
    }
    expect(risky('kaufmann')).toBe(false);
  });

  it('BACKS_OUT matches dialog dismissals only', () => {
    for (const t of ['Cancel', 'No', 'Not now', "Don't save", 'Keep editing', 'Cerrar', 'Abbrechen', '取消', 'キャンセル', '취소', 'Close']) {
      expect(BACKS_OUT.test(t), t).toBe(true);
    }
    for (const t of ['Delete', 'Cancel subscription', 'Nothing', 'Yes']) {
      expect(BACKS_OUT.test(t), t).toBe(false);
    }
  });
});
