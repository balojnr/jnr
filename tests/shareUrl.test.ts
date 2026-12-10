import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PUBLIC_APP_URL,
  getCanonicalPublicOrigin,
  isPrivateOrLocalHostname,
  sanitizeShareUrl,
} from '../src/lib/shareUrl.js';

describe('shareUrl sanitization and canonical URL helpers', () => {
  it('flags localhost, loopback, and private preview hostnames', () => {
    assert.equal(isPrivateOrLocalHostname('localhost'), true);
    assert.equal(isPrivateOrLocalHostname('127.0.0.1'), true);
    assert.equal(isPrivateOrLocalHostname('ais-dev-abc123.us-west1.run.app'), true);
    assert.equal(isPrivateOrLocalHostname('ais-pre-xyz987-123.a.run.app'), true);
    assert.equal(isPrivateOrLocalHostname('klasvault.ai.studio'), true);
    assert.equal(isPrivateOrLocalHostname('klasvault.vercel.app'), false);
  });

  it('returns the canonical production origin outside a browser window', () => {
    assert.equal(getCanonicalPublicOrigin(), PUBLIC_APP_URL);
  });

  it('normalizes preview/localhost URLs and strips auth params and hashes', () => {
    const dirtyPreview =
      'https://ais-dev-12345.a.run.app/?courseShare=z_abc123&token=secret&idToken=jwt#private';
    assert.equal(
      sanitizeShareUrl(dirtyPreview),
      `${PUBLIC_APP_URL}/?courseShare=z_abc123`
    );

    const dirtyLocalhost = 'http://localhost:3000/?apiKey=xyz&oobCode=123';
    assert.equal(sanitizeShareUrl(dirtyLocalhost), `${PUBLIC_APP_URL}/`);

    const cleanProd = 'https://klasvault.vercel.app/?courseShare=z_ok';
    assert.equal(sanitizeShareUrl(cleanProd), 'https://klasvault.vercel.app/?courseShare=z_ok');
  });
});
