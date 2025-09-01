document.addEventListener('DOMContentLoaded', () => {
    const topNInput = document.getElementById('topN');
    const topNLabel = document.getElementById('top-n-label');
    const runBtn = document.getElementById('run-btn');
    const clearBtn = document.getElementById('clear-btn');
    const statusEl = document.getElementById('status');

    // Load saved preferences from chrome.storage
    chrome.storage.sync.get(['topN'], (result) => {
        if (result.topN) {
            topNInput.value = result.topN;
            topNLabel.textContent = result.topN;
        }
    });

    // Update label and save preferences on input change
    topNInput.addEventListener('input', (e) => {
        const value = e.target.value;
        topNLabel.textContent = value;
        chrome.storage.sync.set({ topN: parseInt(value, 10) });
    });

    // Check if content script is already loaded
    function isContentScriptLoaded(tabId, callback) {
        chrome.tabs.sendMessage(tabId, { command: 'ping' }, (response) => {
            if (chrome.runtime.lastError) {
                callback(false);
            } else {
                callback(true);
            }
        });
    }

    // When "Find Best Seats" is clicked, inject the script if needed and send the run command
    runBtn.addEventListener('click', () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tab = tabs[0];
            if (!tab || !tab.id) {
                statusEl.textContent = 'Error: No active tab found.';
                return;
            }

            const topN = parseInt(topNInput.value, 10);

            isContentScriptLoaded(tab.id, (isLoaded) => {
                if (isLoaded) {
                    console.log("BestSeatFinder: Content script already loaded, sending run command.");
                    chrome.tabs.sendMessage(tab.id, { command: 'run', prefs: { topN } }, (response) => {
                        if (chrome.runtime.lastError) {
                            statusEl.textContent = `Error: ${chrome.runtime.lastError.message}`;
                        }
                    });
                } else {
                    chrome.scripting.executeScript({
                        target: { tabId: tab.id },
                        files: ['content.js']
                    })
                    .then(() => {
                        console.log("BestSeatFinder: Script injected successfully.");
                        // Wait briefly to ensure content script is ready
                        setTimeout(() => {
                            chrome.tabs.sendMessage(tab.id, { command: 'run', prefs: { topN } }, (response) => {
                                if (chrome.runtime.lastError) {
                                    statusEl.textContent = `Error: ${chrome.runtime.lastError.message}`;
                                }
                            });
                        }, 100);
                    })
                    .catch(error => {
                        statusEl.textContent = `Error injecting script: ${error.message}`;
                        console.warn(`BestSeatFinder: Script injection failed: ${error.message}`);
                    });
                }
            });
        });
    });

    // Send "clear" command
    clearBtn.addEventListener('click', () => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0] && tabs[0].id) {
                chrome.tabs.sendMessage(tabs[0].id, { command: 'clear' }, (response) => {
                    if (chrome.runtime.lastError) {
                        statusEl.textContent = `Error: ${chrome.runtime.lastError.message}`;
                    }
                });
            }
        });
    });

    // Listen for status updates from the content script
    chrome.runtime.onMessage.addListener((request) => {
        if (request.status) {
            statusEl.textContent = `Status: ${request.status}`;
            statusEl.style.color = request.isError ? '#ef4444' : '#f87171';
        }
    });
});