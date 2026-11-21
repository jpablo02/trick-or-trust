import { useEffect, useRef, useState, type JSX } from 'react';
import { text } from './messages.js';

export interface OfflineBannerProps {
  online: boolean;
  /** How long the "back online" message stays, in milliseconds. */
  backVisibleMs?: number;
}

/** Tells the Owner when the device is offline, and briefly when it is back online. */
export function OfflineBanner({ online, backVisibleMs = 4000 }: OfflineBannerProps): JSX.Element | null {
  const wasOffline = useRef(!online);
  const [showBack, setShowBack] = useState(false);

  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      setShowBack(false);
      return undefined;
    }
    if (!wasOffline.current) return undefined;
    wasOffline.current = false;
    setShowBack(true);
    const timer = setTimeout(() => setShowBack(false), backVisibleMs);
    return () => clearTimeout(timer);
  }, [online, backVisibleMs]);

  if (!online) {
    return (
      <div className="banner" role="status" data-testid="offline-banner">
        {text.offline.banner}
      </div>
    );
  }
  if (showBack) {
    return (
      <div className="banner banner-online" role="status" data-testid="online-banner">
        {text.offline.back}
      </div>
    );
  }
  return null;
}
