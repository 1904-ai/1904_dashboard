// Gate audio-only media permissions against macOS OS microphone access so
// getUserMedia prompts via TCC when not yet determined and fails cleanly with
// NotAllowedError instead of streaming silence when denied or restricted.
function createMicrophonePermission({ platform = process.platform, systemPreferences } = {}) {
  let pending = null;

  function check() {
    if (platform !== 'darwin') return true;
    return systemPreferences?.getMediaAccessStatus?.('microphone') === 'granted';
  }

  function request(stillTrusted, callback) {
    if (!stillTrusted()) {
      callback(false);
      return;
    }
    if (platform !== 'darwin') {
      callback(true);
      return;
    }
    const status = systemPreferences?.getMediaAccessStatus?.('microphone');
    if (status === 'granted') {
      callback(true);
      return;
    }
    if (status !== 'not-determined' || typeof systemPreferences?.askForMediaAccess !== 'function') {
      callback(false);
      return;
    }
    if (!pending) {
      pending = new Promise(resolve => resolve(systemPreferences.askForMediaAccess('microphone')))
        .then(granted => Boolean(granted), () => false)
        .finally(() => { pending = null; });
    }
    void pending.then(granted => {
      callback(Boolean(granted && stillTrusted()));
    });
  }

  return { check, request };
}

module.exports = { createMicrophonePermission };
