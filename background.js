// Redline — service worker.
// The only job here is to inject redline.js into the active tab when the
// toolbar button is clicked. Nothing runs on any page until you ask for it:
// no content_scripts block, no always-on listeners, no background polling.

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id) return;

  try {
    // Re-running the file is intentional. redline.js guards on
    // window.__REDLINE__ and toggles the panel instead of double-mounting.
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["redline.js"],
    });
  } catch (err) {
    // The usual cause is a page extensions can't touch: edge://, the Web
    // Store, a PDF viewer — or a file:// URL with "Allow access to file URLs"
    // still switched off.
    console.error("[Redline] Could not inject into this page:", err);
  }
});
