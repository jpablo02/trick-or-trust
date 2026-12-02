/* Push handlers for the Wallet service worker. Plain JS, no imports.
 * Loaded through workbox `importScripts`. The push data is never trusted:
 * the visible text is fixed and only a same-origin URL is taken from it. */
var ALERT_TEXT = 'Your agent is waiting for your signature';
/** The message an open Wallet window receives for a new request. The page checks the URL itself. */
var REQUEST_MESSAGE = 'ttt:request';
function safeTarget(raw, origin) {
  var root = origin + '/';
  if (typeof raw !== 'string') return root;
  try {
    return new URL(raw).origin === origin ? raw : root;
  } catch (e) {
    return root;
  }
}
/**
 * Hands a new request to the Wallet. Every open Wallet window gets a message, so the request shows on whatever screen
 * is open. The system notification is shown only when no window is visible: a visible Wallet shows the request
 * itself, so the same request is never announced twice. With no window open, the notification is shown as before.
 */
function deliverRequest(sw, url) {
  return sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    var someoneVisible = false;
    for (var i = 0; i < list.length; i++) {
      var client = list[i];
      var delivered = false;
      try {
        client.postMessage({ type: REQUEST_MESSAGE, url: url });
        delivered = true;
      } catch (e) {
        // The window closed after it was listed. A window that did not get the message does not show the request.
      }
      if (delivered && client.visibilityState === 'visible') someoneVisible = true;
    }
    if (someoneVisible) return undefined;
    return sw.registration.showNotification(ALERT_TEXT, {
      body: '',
      tag: 'ttt-approval',
      data: { url: url },
    });
  });
}
if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('push', function (event) {
    var raw;
    try {
      var text = event.data ? event.data.text() : '';
      var parsed = JSON.parse(text);
      raw = parsed && typeof parsed === 'object' ? parsed.url : undefined;
    } catch (e) {
      raw = undefined;
    }
    var url = safeTarget(raw, self.location.origin);
    event.waitUntil(deliverRequest(self, url));
  });
  self.addEventListener('notificationclick', function (event) {
    event.notification.close();
    var data = event.notification.data;
    var url = safeTarget(data && data.url, self.location.origin);
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
        for (var i = 0; i < list.length; i++) {
          var client = list[i];
          if (client.url.indexOf(self.location.origin) === 0 && typeof client.focus === 'function') {
            return client.focus().then(function (focused) {
              var target = focused || client;
              // navigate is missing, rejects, or returns null when the page is not controlled by this worker.
              if (typeof target.navigate !== 'function') return self.clients.openWindow(url);
              return Promise.resolve()
                .then(function () {
                  return target.navigate(url);
                })
                .then(
                  function (result) {
                    return result ? result : self.clients.openWindow(url);
                  },
                  function () {
                    return self.clients.openWindow(url);
                  },
                );
            });
          }
        }
        return self.clients.openWindow(url);
      }),
    );
  });
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { safeTarget: safeTarget, deliverRequest: deliverRequest, REQUEST_MESSAGE: REQUEST_MESSAGE };
}
