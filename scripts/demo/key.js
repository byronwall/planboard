// The name a recorded answer is stored under. The recorder writes with it and the service worker reads with it, so the
// two cannot disagree. Cache busters and "since" are dropped: the recording holds one answer for any of them.
globalThis.demoKey = (url) => {
  const { pathname, searchParams } = new URL(url, "http://demo.invalid");
  for (const name of ["v", "refresh", "since"]) searchParams.delete(name);
  searchParams.sort();
  const query = searchParams.toString();
  return query ? `${pathname}?${query}` : pathname;
};
