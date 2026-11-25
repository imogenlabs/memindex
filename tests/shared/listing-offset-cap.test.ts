import { describe, expect, it } from 'bun:test';
import {
  LISTING_OFFSET_CAP_MESSAGE,
  MAX_LISTING_OFFSET,
  listingOffsetCapMessage,
} from '../../src/shared/listing-offset-cap.js';

describe('shared listing offset cap decision', () => {
  it('allows absent offsets and values through the inclusive cap', () => {
    expect(listingOffsetCapMessage(undefined)).toBeNull();
    expect(listingOffsetCapMessage(0)).toBeNull();
    expect(listingOffsetCapMessage(MAX_LISTING_OFFSET)).toBeNull();
  });

  it('returns the shared error above the cap', () => {
    expect(listingOffsetCapMessage(MAX_LISTING_OFFSET + 1)).toBe(LISTING_OFFSET_CAP_MESSAGE);
    expect(listingOffsetCapMessage(Number.MAX_SAFE_INTEGER)).toBe(LISTING_OFFSET_CAP_MESSAGE);
  });

  it('uses an explicit listing-plane maximum when supplied', () => {
    expect(listingOffsetCapMessage(10, 10)).toBeNull();
    expect(listingOffsetCapMessage(11, 10)).toBe(LISTING_OFFSET_CAP_MESSAGE);
  });

  it('leaves unnormalized non-finite offsets to the caller', () => {
    expect(listingOffsetCapMessage(Number.NaN)).toBeNull();
  });
});
