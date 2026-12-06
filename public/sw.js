// This service worker removes itself.
//
// The worker used to show an instant loading screen on navigation and to cache
// attachment files. Attachments that would not open from the meeting View page
// (seen in November 2026 on several computers at one district) led to taking it
// out of every browser: nothing in the app registers it any more, and this
// version, which browsers fetch when they re-check /sw.js on their next visit,
// deletes every cache it made and unregisters itself.
//
// It has no fetch handler, so from the moment it installs it intercepts
// nothing: every request goes straight to the network. Open tabs are left
// alone; they stop being controlled on their next navigation.
//
// The previous worker (loading screen + attachment cache) is in git history if
// the loading screen is ever wanted back.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      } catch {
        // Cache Storage unavailable: nothing to clean up.
      }
      await self.registration.unregister();
    })()
  );
});
