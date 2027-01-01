import { MESSAGE } from "../shared/consts.js";

// One instance per dialog. Call cancel on close or when leaving history.
export function createHistoryDiscovery(watch = false) {
  let port, pending, version = 0;
  function settle(result) {
    pending?.resolve(result);
    pending = null;
  }
  function cancel() {
    settle({ status: "unavailable", reason: "cancelled" });
    port?.disconnect();
    port = null;
  }
  function check(chapterKey, sourceKey, tabId) {
    if (pending && pending.chapterKey === chapterKey && pending.sourceKey === sourceKey &&
        pending.tabId === tabId) return pending.promise;
    settle({ status: "unavailable", reason: "stale" });
    const request = { chapterKey, sourceKey, tabId, ...(watch ? { watch } : {}), version: ++version };
    const promise = new Promise(resolve => { pending = { ...request, resolve }; });
    pending.promise = promise;
    try {
      if (!port) {
        const channel = port = chrome.runtime.connect({ name: MESSAGE.YOMICHI_DISCOVERY });
        channel.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          if (port !== channel) return;
          port = null;
          settle({ status: "unavailable", reason: "retry" });
        });
        channel.onMessage.addListener(response => {
          if (port === channel && response.version === pending?.version) settle(response);
        });
      }
      port.postMessage(request);
    } catch {
      port = null;
      settle({ status: "unavailable", reason: "retry" });
    }
    return promise;
  }
  return { check, cancel };
}
