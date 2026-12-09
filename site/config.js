// Address of the Cloudflare Worker that saves answers (relay/). Empty = answers stay queued in this browser.
// A ?relay=<url> parameter in the page address overrides it (for testing).
window.SURVEY_CONFIG = {
  relay: "https://mirror-survey-relay.aibidiysurvey.workers.dev",
  repeatAt: 69,         // the set's 2nd question comes back as question 70 of 71 (0-based index 69)
  tooFastMs: 8000,      // shorter than one loop of the call clip
};
