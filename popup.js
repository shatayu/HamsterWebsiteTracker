console.log('This is a popup for real!');
console.log('Popup script loaded.');

// Defined to match background.js for consistency, though not strictly necessary to redefine here
const LOGS_STORAGE_KEY = 'websiteTrackerLogs';
const ALLOWLIST_MODE_KEY = 'allowlistModeEnabled';
const ALLOWLIST_DOMAINS_KEY = 'allowlistDomains';
const LIVE_MODE_KEY = 'liveModeEnabled';
const STUDY_MATERIALS_KEY = 'studyMaterials';
const ACTIVE_STUDY_KEY = 'activeStudy';

async function updateStudyList() {
  const state = await chrome.storage.local.get([STUDY_MATERIALS_KEY, ACTIVE_STUDY_KEY]);
  const materials = state[STUDY_MATERIALS_KEY] ?? [];
  const active = materials.find(item => item.url === state[ACTIVE_STUDY_KEY]?.url);
  const now = document.getElementById('studyNow');
  now.hidden = !active;
  now.textContent = active ? `Studying ${active.title}` : '';

  const list = document.getElementById('studyList');
  const rows = materials.map(material => {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.href = material.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = material.title;
    link.title = material.url;
    const remove = document.createElement('button');
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${material.title}`);
    remove.addEventListener('click', () => updateMaterial({ action: 'removeStudyMaterial', url: material.url }));
    row.append(link, remove);
    return row;
  });
  if (!rows.length) {
    const empty = document.createElement('li');
    empty.textContent = 'No saved links yet.';
    rows.push(empty);
  }
  list.replaceChildren(...rows);
}

async function updateMaterial(request) {
  const status = document.getElementById('studyStatus');
  try {
    const response = await chrome.runtime.sendMessage(request);
    status.textContent = response.message;
  } catch {
    status.textContent = 'Could not update Study material.';
  }
}

function updateLogSummary() {
  const totalElement = document.getElementById('logSummaryTotal');
  const breakdownListElement = document.querySelector('#logSummaryBreakdown ul');

  if (!totalElement || !breakdownListElement) {
    console.error('Log summary elements not found in popup.html');
    return;
  }

  chrome.storage.local.get(LOGS_STORAGE_KEY, (result) => {
    if (chrome.runtime.lastError) {
      console.error('Error fetching logs:', chrome.runtime.lastError.message);
      totalElement.textContent = 'Error loading summary.';
      breakdownListElement.innerHTML = ''; // Clear any old list items
      return;
    }

    const logs = result[LOGS_STORAGE_KEY] || [];

    totalElement.textContent = `Total logged entries since last sync: ${logs.length}`;

    const siteCounts = logs.reduce((acc, logEntry) => {
      const site = logEntry.eventNameOverride === 'study.material'
        ? 'Study sessions'
        : logEntry.processedHostname || logEntry.eventNameOverride || 'Unknown site';
      acc[site] = (acc[site] || 0) + 1;
      return acc;
    }, Object.create(null));

    breakdownListElement.innerHTML = ''; // Clear previous list

    if (Object.keys(siteCounts).length === 0 && logs.length > 0) {
        const li = document.createElement('li');
        li.textContent = 'Error: Logs found but hostnames are missing.';
        breakdownListElement.appendChild(li);
    } else if (Object.keys(siteCounts).length === 0) {
        const li = document.createElement('li');
        li.textContent = 'No sites logged yet.';
        breakdownListElement.appendChild(li);
    } else {
      Object.entries(siteCounts)
        .sort(([, countA], [, countB]) => countB - countA) // Sort by count, descending
        .forEach(([site, count]) => {
          const li = document.createElement('li');
          li.textContent = `${site}: ${count}`;
          breakdownListElement.appendChild(li);
        });
    }
  });
}

function loadSettings() {
  const enableAllowlistModeCheckbox = document.getElementById('enableAllowlistMode');
  const allowlistDomainsTextarea = document.getElementById('allowlistDomains');
  const enableLiveModeCheckbox = document.getElementById('enableLiveMode');
  const settingsStatusMessage = document.getElementById('settingsStatusMessage');

  if (!enableAllowlistModeCheckbox || !allowlistDomainsTextarea || !enableLiveModeCheckbox) {
    console.error('Settings UI elements not found.');
    if (settingsStatusMessage) settingsStatusMessage.textContent = 'Error: Could not load settings UI.';
    return;
  }

  chrome.storage.local.get([ALLOWLIST_MODE_KEY, ALLOWLIST_DOMAINS_KEY, LIVE_MODE_KEY], (result) => {
    if (chrome.runtime.lastError) {
      console.error('Error loading settings:', chrome.runtime.lastError.message);
      if (settingsStatusMessage) settingsStatusMessage.textContent = 'Error loading settings.';
      return;
    }
    enableAllowlistModeCheckbox.checked = !!result[ALLOWLIST_MODE_KEY];
    allowlistDomainsTextarea.value = (result[ALLOWLIST_DOMAINS_KEY] || []).join('\n');
    enableLiveModeCheckbox.checked = !!result[LIVE_MODE_KEY];
    if (settingsStatusMessage) settingsStatusMessage.textContent = 'Settings loaded.';
    setTimeout(() => { if (settingsStatusMessage) settingsStatusMessage.textContent = ''; }, 2000);
  });
}

function saveSettings() {
  const enableAllowlistModeCheckbox = document.getElementById('enableAllowlistMode');
  const allowlistDomainsTextarea = document.getElementById('allowlistDomains');
  const enableLiveModeCheckbox = document.getElementById('enableLiveMode');
  const settingsStatusMessage = document.getElementById('settingsStatusMessage');

  const isAllowlistEnabled = enableAllowlistModeCheckbox.checked;
  const domains = allowlistDomainsTextarea.value.split('\n').map(d => d.trim()).filter(d => d.length > 0);
  const isLiveModeEnabled = enableLiveModeCheckbox.checked;

  chrome.storage.local.set({
    [ALLOWLIST_MODE_KEY]: isAllowlistEnabled,
    [ALLOWLIST_DOMAINS_KEY]: domains,
    [LIVE_MODE_KEY]: isLiveModeEnabled
  }, () => {
    if (chrome.runtime.lastError) {
      console.error('Error saving settings:', chrome.runtime.lastError.message);
      if (settingsStatusMessage) settingsStatusMessage.textContent = 'Error saving settings!';
    } else {
      console.log('Settings saved:', {isAllowlistEnabled, domains, isLiveModeEnabled});
      if (settingsStatusMessage) settingsStatusMessage.textContent = 'Settings saved successfully!';
      // Optionally, notify background script if settings changed that affect its behavior immediately.
      // For now, background script will pick up settings on next logging attempt.
    }
    setTimeout(() => { if (settingsStatusMessage) settingsStatusMessage.textContent = ''; }, 2000);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const sendButton = document.getElementById('sendApiRequestBtn');
  const statusMessageElement = document.getElementById('statusMessage');
  const toggleSettingsBtn = document.getElementById('toggleSettingsBtn');
  const settingsSection = document.getElementById('settingsSection');
  const saveSettingsBtn = document.getElementById('saveSettingsBtn');

  // Initial load of log summary
  updateLogSummary();
  loadSettings();
  updateStudyList();
  chrome.commands.getAll().then(commands => {
    const shortcut = commands.find(command => command.name === 'save-study-material')?.shortcut;
    document.getElementById('studyShortcut').textContent = shortcut
      ? `Save a tab with ${shortcut}.`
      : 'Set a shortcut under Extension keyboard shortcuts in Edge.';
  });
  document.getElementById('saveStudyMaterial').addEventListener('click', () => {
    updateMaterial({ action: 'saveStudyMaterial' });
  });

  if (toggleSettingsBtn && settingsSection) {
    toggleSettingsBtn.addEventListener('click', () => {
      const isHidden = settingsSection.style.display === 'none' || settingsSection.style.display === '';
      settingsSection.style.display = isHidden ? 'block' : 'none';
      toggleSettingsBtn.textContent = isHidden ? 'Hide Settings' : 'Show Settings';
    });
  }

  if (saveSettingsBtn) {
    saveSettingsBtn.addEventListener('click', saveSettings);
  }

  if (sendButton) {
    sendButton.addEventListener('click', () => {
      console.log('Force send data button clicked.');
      if (statusMessageElement) statusMessageElement.textContent = 'Attempting to send data...';

      chrome.runtime.sendMessage({ action: "forceSendData" }, (response) => {
        if (chrome.runtime.lastError) {
          console.error('Error sending message to background:', chrome.runtime.lastError.message);
          if (statusMessageElement) statusMessageElement.textContent = `Error: ${chrome.runtime.lastError.message}`;
          return;
        }
        
        if (response) {
          console.log('Response from background:', response.status);
          if (statusMessageElement) statusMessageElement.textContent = `Status: ${response.status}`;
          // If data sending was initiated (or potentially completed and logs cleared),
          // refresh the summary. The background script handles actual log clearing.
          if (response.status && !response.status.toLowerCase().includes('error')) {
            // Add a small delay to allow storage to update, then refresh summary
            setTimeout(updateLogSummary, 500); 
          }
        } else {
          console.warn('No response from background script.');
          if (statusMessageElement) statusMessageElement.textContent = 'No response from background script.';
        }
      });
    });
  } else {
    console.error('Button with ID sendApiRequestBtn not found.');
    if (statusMessageElement) statusMessageElement.textContent = 'Error: Send button not found.';
  }
});

// Listen for storage changes to keep the summary up-to-date if logs are cleared by the background script
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === 'local') {
    const active = changes[ACTIVE_STUDY_KEY];
    if (changes[STUDY_MATERIALS_KEY] || (active && active.oldValue?.url !== active.newValue?.url)) {
      updateStudyList();
    }
    if (changes[LOGS_STORAGE_KEY]) {
      console.log('Detected storage change for logs. Updating summary.');
      updateLogSummary();
    }
    // If settings change (e.g. from another popup instance, though unlikely for simple extensions),
    // you might want to reload settings display here too.
    if (changes[ALLOWLIST_MODE_KEY] || changes[ALLOWLIST_DOMAINS_KEY] || changes[LIVE_MODE_KEY]) {
        console.log('Detected settings change in storage. Reloading settings display.');
        loadSettings();
    }
  }
});
