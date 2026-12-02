/* Push handlers for the Wallet service worker. Plain JS, no imports.
 * Loaded through workbox `importScripts`. The push data is never trusted:
 * the visible text is fixed and only a same-origin URL is taken from it. */
var ALERT_TEXT = 'Your agent is waiting for your signature';
/** The message an open Wallet window receives for a new request. The page checks the URL itself. */
var REQUEST_MESSAGE = 'ttt:request';
/** The message a window sends back once it has registered the request. */
var ACK_MESSAGE = 'ttt:request-ack';
/** How long the worker waits for a visible window to confirm the request before it shows the notification. */
var ACK_TIMEOUT_MS = 2000;
/** Settle functions of the pushes that wait for an acknowledgement, keyed by request id. */
var pendingAcks = {};
var pushCount = 0;
function safeTarget(raw, origin) {
  var root = origin + '/';
  if (typeof raw !== 'string') return root;
  try {
    return new URL(raw).origin === origin ? raw : root;
  } catch (e) {
    return root;
  }
}
/** A request id that is unique for this worker run. */
function nextRequestId() {
  pushCount += 1;
  return String(pushCount) + '-' + String(Date.now());
}
/** Resolves true when the request is acknowledged, false after ACK_TIMEOUT_MS without an acknowledgement. */
function waitForAck(id) {
  return new Promise(function (resolve) {
    var timer = setTimeout(function () {
      delete pendingAcks[id];
      resolve(false);
    }, ACK_TIMEOUT_MS);
    pendingAcks[id] = function () {
      clearTimeout(timer);
      delete pendingAcks[id];
      resolve(true);
    };
  });
}
/**
 * Hands a new request to the open Wallet windows, and shows the system notification unless a visible window confirms
 * it has registered the request. Every open window gets the message, so the request shows on whatever screen is open.
 * With no visible window (no window at all, only hidden ones, or a visible one that refuses the message), the
 * notification is shown at once, as before. With a visible window, the notification waits up to ACK_TIMEOUT_MS for its
 * acknowledgement: an acknowledged request is announced by the Wallet itself, so the owner gets one alert, not two.
 */
function deliverRequest(sw, url, id) {
  function notify() {
    return sw.registration.showNotification(ALERT_TEXT, {
      body: '',
      tag: 'ttt-approval',
      data: { url: url },
    });
  }
  return sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    var visibleAsked = false;
    for (var i = 0; i < list.length; i++) {
      var client = list[i];
      var delivered = false;
      try {
        client.postMessage({ type: REQUEST_MESSAGE, url: url, id: id });
        delivered = true;
      } catch (e) {
        // The window closed after it was listed, or refuses messages. It does not show the request.
      }
      if (delivered && client.visibilityState === 'visible') visibleAsked = true;
    }
    if (!visibleAsked) return notify();
    // Registered before any acknowledgement can arrive: the window answers asynchronously.
    return waitForAck(id).then(function (acked) {
      return acked ? undefined : notify();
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
    event.waitUntil(deliverRequest(self, url, nextRequestId()));
  });
  self.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object' || data.type !== ACK_MESSAGE || typeof data.id !== 'string') return;
    if (Object.prototype.hasOwnProperty.call(pendingAcks, data.id)) pendingAcks[data.id]();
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
  module.exports = {
    safeTarget: safeTarget,
    deliverRequest: deliverRequest,
    REQUEST_MESSAGE: REQUEST_MESSAGE,
    ACK_MESSAGE: ACK_MESSAGE,
    ACK_TIMEOUT_MS: ACK_TIMEOUT_MS,
  };
}
