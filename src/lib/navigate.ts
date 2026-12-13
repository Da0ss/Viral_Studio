/** Full page load to a same-site path, so the next page reads the new auth cookies. A module of its own so tests can replace it. */
export function navigateTo(path: string) {
  window.location.assign(path);
}
