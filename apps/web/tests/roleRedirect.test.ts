import { describe, expect, it } from 'vitest';
import {
  adminRedirectTarget,
  safeNextPath,
} from '../src/components/roleRedirect';

describe('adminRedirectTarget', () => {
  it('bounces admins from the workbench to /admin/', () => {
    expect(adminRedirectTarget({ is_admin: true }, false)).toBe('/admin/');
  });
  it('leaves normal users and desktop local users alone', () => {
    expect(adminRedirectTarget({ is_admin: false }, false)).toBeNull();
    expect(adminRedirectTarget({ is_admin: true }, true)).toBeNull();
    expect(adminRedirectTarget(null, false)).toBeNull();
  });
});

describe('safeNextPath', () => {
  it('keeps own-domain paths', () => {
    expect(safeNextPath('/admin/users', true)).toBe('/admin/users');
    expect(safeNextPath('/app/charts', false)).toBe('/app/charts');
  });
  it('refuses cross-domain and external targets', () => {
    expect(safeNextPath('/app/', true)).toBe('/admin/');
    expect(safeNextPath('/admin/', false)).toBe('/app/');
    expect(safeNextPath('https://evil.example/', true)).toBe('/admin/');
    expect(safeNextPath('//evil.example', false)).toBe('/app/');
    expect(safeNextPath('/\\evil', false)).toBe('/app/');
    expect(safeNextPath(null, true)).toBe('/admin/');
  });
});
