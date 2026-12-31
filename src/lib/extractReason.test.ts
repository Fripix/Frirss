// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { extractReason } from './extractReason';
import {
  UpstreamRefusedError, NotAPageError, PageTooComplexError, ExtractTimeoutError, ExtractorBusyError, RateLimitedError, NotExtractableError,
} from '../utils/extractContent';

describe('extractReason — pourquoi l’article complet manque', () => {
  it.each([
    [new UpstreamRefusedError(403), 'refused', 403],
    [new UpstreamRefusedError(401), 'refused', 401],
    [new UpstreamRefusedError(404), 'gone', 404],
    [new UpstreamRefusedError(410), 'gone', 410],
    [new UpstreamRefusedError(503), 'siteDown', 503],
    [new NotAPageError(), 'notAPage', undefined],
    [new PageTooComplexError(), 'tooBig', undefined],
    [new ExtractTimeoutError(), 'tooBig', undefined],
    [Object.assign(new Error('x'), { name: 'AbortError' }), 'slow', undefined],
    [new ExtractorBusyError(), 'busy', undefined],
    [new RateLimitedError(), 'busy', undefined],
    // Un échec déjà connu de la session garde sa raison.
    [new NotExtractableError(new UpstreamRefusedError(403)), 'refused', 403],
  ] as const)('%s', (err, reason, status) => {
    expect(extractReason(err)).toEqual({ reason, ...(status ? { status } : {}) });
  });

  it('sans réseau, ou raison inconnue', () => {
    expect(extractReason(new TypeError('Failed to fetch'), true)).toEqual({ reason: 'offline' });
    expect(extractReason(new Error('?'))).toBeNull();
    expect(extractReason(new NotExtractableError())).toBeNull();
    expect(extractReason(undefined)).toBeNull();
  });
});
