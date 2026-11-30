/* Push handlers for the Wallet service worker. Plain JS, no imports.
 * Loaded through workbox `importScripts`. The push data is never trusted:
 * the visible text is fixed and only a same-origin URL is taken from it. */

var ALERT_TEXT = 'Your agent is waiting for your signature';

function safeTarget(raw, origin) {
  var root = origin + '/';
  if (typeof raw !== 'string') return root;
  try {
    return new URL(raw).origin === origin ? raw : root;
  } catch (e) {
    return root;
  }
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
    event.waitUntil(
      self.registration.showNotification(ALERT_TEXT, {
        body: '',
        tag: 'ttt-approval',
        data: { url: url },
      }),
    );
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
              return typeof target.navigate === 'function' ? target.navigate(url) : undefined;
            });
          }
        }
        return self.clients.openWindow(url);
      }),
    );
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { safeTarget: safeTarget };
}
