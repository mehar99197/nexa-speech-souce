import React, { useEffect, useState } from 'react';

/** Global offline banner: shows whenever the browser reports offline. */
export function OfflineBanner() {
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);

  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  if (!offline) return null;
  return (
    <div role="alert" className="nx-alert nx-alert-error" style={{ margin: '0.75rem 1.5rem 0' }}>
      You are offline — sign-in, onboarding and the playground need a connection. Anything you typed stays in this
      browser.
    </div>
  );
}
