// frontend/lib/media-sync.ts

const CHANNEL_NAME = "hafflix-media-sync";
const EVENT_NAME = "cinema:media-updated";
const STORAGE_KEY = "hafflix:media-updated-time";

/**
 * Notify all open tabs/windows that media state has been updated
 * (e.g. after pipeline completion, file upload, or purge).
 */
export function broadcastMediaUpdated(): void {
  if (typeof window === "undefined") return;

  // 1. Same-window CustomEvent
  window.dispatchEvent(new CustomEvent(EVENT_NAME));

  // 2. BroadcastChannel for cross-tab communication
  if ("BroadcastChannel" in window) {
    try {
      const channel = new BroadcastChannel(CHANNEL_NAME);
      channel.postMessage({ type: EVENT_NAME, timestamp: Date.now() });
      channel.close();
    } catch {
      // Fallback handled by storage
    }
  }

  // 3. LocalStorage event fallback for cross-tab in older contexts
  try {
    localStorage.setItem(STORAGE_KEY, Date.now().toString());
  } catch {}
}

/**
 * Subscribe to media updates across all communication channels.
 * Returns an unsubscription cleanup function.
 */
export function subscribeMediaUpdated(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};

  // Handler for same-window CustomEvent
  const handleCustomEvent = () => {
    callback();
  };

  // Handler for cross-tab BroadcastChannel
  let channel: BroadcastChannel | null = null;
  if ("BroadcastChannel" in window) {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (event) => {
        if (event.data?.type === EVENT_NAME) {
          callback();
        }
      };
    } catch {}
  }

  // Handler for cross-tab localStorage change
  const handleStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      callback();
    }
  };

  window.addEventListener(EVENT_NAME, handleCustomEvent);
  window.addEventListener("storage", handleStorage);

  return () => {
    window.removeEventListener(EVENT_NAME, handleCustomEvent);
    window.removeEventListener("storage", handleStorage);
    if (channel) {
      channel.close();
    }
  };
}
