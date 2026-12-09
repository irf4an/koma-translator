// Minimal chrome.* shim so the real extension bundles run outside an extension host.
// storage.sync/local are in-memory; runtime.sendMessage dispatches to registered listeners,
// exactly like the extension messaging fabric, so content + offscreen bundles run unmodified.
(() => {
  const syncStore = { allowList: [location.hostname], fromLang: "ja", toLang: "id" };
  const localStore = {};
  const listeners = [];

  const pick = (store, keys) => {
    if (keys == null) return { ...store };
    const out = {};
    for (const key of [].concat(keys)) if (key in store) out[key] = store[key];
    return out;
  };

  const dispatch = (message, sender) =>
    new Promise((resolve) => {
      let responded = false;
      const sendResponse = (value) => {
        responded = true;
        resolve(value);
      };
      for (const listener of listeners) {
        let async = false;
        try {
          async = listener(message, sender, sendResponse) === true;
        } catch (error) {
          console.error("[shim] listener threw", error);
        }
        if (async) return;
      }
      if (!responded) resolve(undefined);
    });

  window.chrome = {
    i18n: { getUILanguage: () => "id", getMessage: (key) => key },
    storage: {
      sync: {
        get: async (keys) => pick(syncStore, keys),
        set: async (patch) => Object.assign(syncStore, patch),
      },
      local: {
        get: async (keys) => pick(localStore, keys),
        set: async (patch) => Object.assign(localStore, patch),
        remove: async (keys) => [].concat(keys).forEach((key) => delete localStore[key]),
      },
      onChanged: { addListener: () => {} },
    },
    runtime: {
      lastError: undefined,
      getURL: (path) => new URL("/" + path.replace(/^\/+/, ""), location.origin).href,
      // Content script talks to "background"; the background forwards OCR to the offscreen doc.
      sendMessage: (message, callback) => {
        const routed =
          message?.target === "background" ? { ...message, target: "offscreen" } : message;
        if (message?.target === "background" && message.type !== "offscreen_ocr") {
          callback?.({ ok: true });
          return;
        }
        dispatch(routed, {}).then((response) => callback?.(response));
      },
      onMessage: { addListener: (listener) => listeners.push(listener) },
    },
  };
})();
