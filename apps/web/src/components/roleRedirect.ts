// Role-domain separation on the frontend (server enforces it too):
// admins belong to /admin/, normal users to the /app/ workbench.

export function adminRedirectTarget(
  user: { is_admin: boolean } | null,
  isDesktop: boolean
): string | null {
  if (isDesktop || !user || !user.is_admin) return null;
  return '/admin/';
}

/** Mirror of the backend safe_next: only own-domain local paths. */
export function safeNextPath(
  next: string | null | undefined,
  isAdmin: boolean
): string {
  const home = isAdmin ? '/admin/' : '/app/';
  if (!next) return home;
  const candidate = next.trim();
  if (
    !candidate.startsWith('/') ||
    candidate.startsWith('//') ||
    candidate.includes('\\') ||
    candidate.includes('://')
  ) {
    return home;
  }
  const path = candidate.split('?')[0].split('#')[0];
  if (isAdmin) {
    return path === '/admin' || path.startsWith('/admin/') ? candidate : home;
  }
  return path === '/app' || path.startsWith('/app/') ? candidate : home;
}
