import { useEffect, useEffectEvent, useState } from 'react';
import { Avatar } from './Avatar';
import { nameOf } from './model';
import type { Chat } from './useChat';

const key = (viewer: string) => `connecture.messages.desktop.${viewer}`;

function enabled(viewer: string): boolean {
  try {
    return window.Notification?.permission === 'granted' && localStorage.getItem(key(viewer)) === 'on';
  } catch {
    return false;
  }
}

/** Ask for permission only in response to an explicit click. */
export function DesktopAlerts({ viewer }: { viewer: string }) {
  const [on, setOn] = useState(() => enabled(viewer));
  const [error, setError] = useState('');
  if (!window.Notification) return null;
  const toggle = async () => {
    try {
      if (!on && Notification.permission !== 'granted') {
        const choice = await Notification.requestPermission();
        if (choice !== 'granted') {
          setError('Allow notifications in browser settings to turn them on.');
          return;
        }
      }
      localStorage.setItem(key(viewer), on ? 'off' : 'on');
      setOn(!on);
      setError('');
    } catch {
      setError('Desktop alerts are unavailable in this browser.');
    }
  };
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={on} onClick={() => void toggle()}>
      <span>Desktop alerts · {on ? 'On' : 'Off'}<small>{error || 'Direct bus messages while this tab is hidden'}</small></span>
    </button>
  );
}

export function BusAlert({ chat, onOpen }: { chat: Chat; onOpen: (id: string) => void }) {
  const { notice, dismissNotice, state: { members, viewer } } = chat;
  const open = () => {
    if (notice) onOpen(notice.conversationId);
    dismissNotice();
  };
  const sender = notice ? nameOf(members, notice.sender) : '';
  const senderAtArrival = useEffectEvent(() => sender);
  const fromDesktop = useEffectEvent(open);

  useEffect(() => {
    if (!notice) return;
    let timer: number | undefined;
    let desktop: Notification | undefined;
    if (document.hidden && enabled(viewer)) {
      try {
        desktop = new Notification('Connecture', {
          body: `New bus message from ${senderAtArrival()}`,
          tag: `connecture-${viewer}-${notice.busId}`,
        });
        desktop.onclick = () => {
          window.focus();
          fromDesktop();
        };
      } catch {
        // The in-app alert still works on browsers without a Notification constructor.
      }
    }
    const visible = () => {
      window.clearTimeout(timer);
      if (!document.hidden) {
        desktop?.close();
        desktop = undefined;
        timer = window.setTimeout(dismissNotice, 8_000);
      }
    };
    visible();
    document.addEventListener('visibilitychange', visible);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      window.clearTimeout(timer);
      desktop?.close();
    };
  }, [notice, viewer, dismissNotice]);

  if (!notice) return null;
  return (
    <div className="im-bus-alert" role="status">
      <button type="button" onClick={open} className="im-bus-open">
        <Avatar member={members[notice.sender]} id={notice.sender} size={36} />
        <span><strong>{sender}</strong><small>New bus message · Open chat</small></span>
      </button>
      <button type="button" onClick={dismissNotice} aria-label="Dismiss bus alert">×</button>
    </div>
  );
}
