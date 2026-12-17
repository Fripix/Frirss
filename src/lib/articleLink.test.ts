// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import {
  parseArticleLink,
  formatArticleLink,
  stashArticleLink,
  takeStashedArticleLink,
} from './articleLink';

const LONG = 'tag:google.com,2005:reader/item/0006460d1d494240';

describe('parseArticleLink', () => {
  it('lit un lien en décimal', () => {
    expect(parseArticleLink('?article=1765872000123456')).toEqual({
      article: '1765872000123456',
      server: null,
    });
  });

  it('lit le serveur et la forme longue, encodée ou non', () => {
    expect(parseArticleLink('?server=2&article=' + encodeURIComponent(LONG))).toEqual({
      article: '1765872000123456',
      server: '2',
    });
    expect(parseArticleLink('?article=' + LONG)).toEqual({
      article: '1765872000123456',
      server: null,
    });
  });

  it('ne dit rien sans paramètre article', () => {
    expect(parseArticleLink('?foo=1')).toBeNull();
  });

  it('refuse l’hexadécimal nu, le vide et un serveur invalide', () => {
    expect(parseArticleLink('?article=0006460d1d494240')).toBe('invalid');
    expect(parseArticleLink('?article=')).toBe('invalid');
    expect(parseArticleLink('?server=abc&article=1')).toBe('invalid');
  });
});

describe('formatArticleLink', () => {
  it('écrit le serveur seulement quand il y en a plusieurs', () => {
    expect(formatArticleLink(LONG, 2, 2)).toBe('/?server=2&article=1765872000123456');
    expect(formatArticleLink(LONG, 2, 1)).toBe('/?article=1765872000123456');
    expect(formatArticleLink(null, 2, 2)).toBe('/');
    expect(formatArticleLink('weird', 2, 2)).toBe('/');
  });

  it('garde l’accès de secours ?local=1 de l’adresse actuelle, et lui seul', () => {
    expect(formatArticleLink(LONG, 2, 2, '?local=1')).toBe('/?server=2&article=1765872000123456&local=1');
    expect(formatArticleLink(null, 2, 2, '?local=1&article=5')).toBe('/?local=1');
    expect(formatArticleLink(LONG, 1, 1, '?local')).toBe('/?article=1765872000123456&local=');
    expect(formatArticleLink(LONG, 1, 1, '?utm_source=x&server=9')).toBe('/?article=1765872000123456');
    expect(formatArticleLink(null, 1, 1, '')).toBe('/');
  });
});

describe('lien mis de côté', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('ne se lit qu’une fois', () => {
    stashArticleLink('?article=5');
    expect(takeStashedArticleLink()).toBe('?article=5');
    expect(takeStashedArticleLink()).toBeNull();
  });

  it('ne met rien de côté sans paramètre article', () => {
    stashArticleLink('?x=1');
    expect(takeStashedArticleLink()).toBeNull();
  });
});
