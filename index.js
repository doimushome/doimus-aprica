"use strict";

const API_URL =
  "https://www.apricaspa.it/api/service/area-services/calendar-items";

let timer = null;
let watchdog = null;
let savedApi = null;
let registeredDeviceIds = new Set();
let log = null;

// Italian waste descriptions → stable slug for device IDs and short human label
// for the `collection_type` state key. Any unknown desc is slugified at runtime.
const WASTE_TYPES = {
  "Raccolta organico": { slug: "organico", label: "Organico" },
  "Raccolta plastica": { slug: "plastica", label: "Plastica" },
  "Raccolta vetro e metallo": { slug: "vetro-metallo", label: "Vetro e metallo" },
  "Raccolta indifferenziato": { slug: "indifferenziato", label: "Indifferenziato" },
  "Raccolta carta e cartone": { slug: "carta-cartone", label: "Carta e cartone" },
};

// One table lookup yields both halves of a waste type: the stable slug used
// in device IDs and the short human label used for the `collection_type`
// state key. Unknown descriptions fall back to a runtime slug and their raw
// text as the label.
function wasteType(desc) {
  const entry = WASTE_TYPES[desc];
  const slug =
    (entry && entry.slug) ||
    desc
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-]/g, "");
  return { slug, label: entry ? entry.label : desc };
}

const DAY_MS = 1000 * 60 * 60 * 24;

// Fetch the calendar for a geociv. Returns the parsed payload, or null when
// the response does not carry a usable calendar.
async function fetchCalendar(geociv) {
  let res;
  try {
    res = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ geociv: Number(geociv) }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    if (e && e.name === "TimeoutError") throw new Error("request timed out");
    throw e;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error(`invalid JSON response: ${e.message}`);
  }
  if (!data || data.status !== 1 || !Array.isArray(data.data)) return null;
  return data;
}

// Connection test surfaced by the app's "Test connection" button
// (`doimus.test_action`). Confirms the geociv resolves to a calendar.
async function testConfig(config) {
  const geociv = config.geociv;
  if (!geociv) {
    return { ok: false, message: "Set your Geo-Civic ID (geociv) first." };
  }
  try {
    const data = await fetchCalendar(geociv);
    if (data) {
      return { ok: true, message: `Calendar found — ${data.data.length} collection date(s).` };
    }
    return { ok: false, message: "Aprica returned no calendar for this geociv; double-check the value." };
  } catch (e) {
    return { ok: false, message: `Aprica request failed: ${e.message}` };
  }
}

module.exports = {
  start(config, api) {
    savedApi = api;
    log = (level, msg) => api.log(level, `[Aprica] ${msg}`);

    api.onAction(async (action) => {
      if (action === "testConfig") return testConfig(config);
      throw new Error(`unknown action: ${action}`);
    });

    const geociv = config.geociv;
    if (!geociv) {
      log("error", "geociv is required. Set it in plugin settings.");
      return;
    }

    // Timezone of the collection area. Aprica timestamps are midnight local.
    const tz = config.timezone || "Europe/Rome";
    let dayFmt;
    try {
      dayFmt = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
    } catch (e) {
      log("error", `Invalid timezone "${tz}": ${e.message}`);
      return;
    }
    // Clamp the poll interval so a too-long setting can't leave stale (past)
    // dates on screen for hours after a missed tick. 60 min is the default;
    // 120 min is the longest we accept.
    const pollIntervalMs = Math.min(120, Math.max(15, config.pollInterval || 60)) * 60 * 1000;

    let lastFetchTime = 0;

    async function fetchAndUpdate() {
      try {
        const data = await fetchCalendar(geociv);
        if (!data) {
          log("error", "Unexpected API response from Aprica");
          return;
        }

        const items = data.data;
        const now = Date.now();
        const todayKey = dayFmt.format(new Date(now));

        // Group by waste desc, keeping the earliest collection whose calendar
        // day is today or later.
        const byType = new Map();

        for (const item of items) {
          const desc = item && item.desc;
          const date = item && item.date; // epoch ms
          if (!desc || !date) continue;

          if (dayFmt.format(new Date(date)) < todayKey) continue;

          if (!byType.has(desc)) {
            byType.set(desc, {
              desc,
              date,
              note: item.note,
            });
            continue;
          }

          const current = byType.get(desc);
          if (date < current.date) {
            current.date = date;
            current.note = item.note;
          }
        }

        const seenIds = new Set();

        for (const [desc, info] of byType) {
          const { slug, label } = wasteType(desc);
          const deviceId = `aprica-${geociv}-${slug}`;
          seenIds.add(deviceId);

          const daysUntil =
            (Date.parse(dayFmt.format(new Date(info.date))) - Date.parse(dayFmt.format(new Date(now)))) / DAY_MS;

          const state = {
            next_collection: info.date,
            days_until: daysUntil,
            collection_timezone: tz,
            collection_type: label,
            collection_note: info.note || "",
          };

          if (!registeredDeviceIds.has(deviceId)) {
            api.registerDevice({
              id: deviceId,
              name: `Rifiuti — ${desc}`,
              type: "sensor",
              capabilities: Object.keys(state),
              state,
              metadata: {
                activity: {
                  days_until: { label: "Days until collection", threshold: 1 },
                },
              },
            });
            registeredDeviceIds.add(deviceId);
            log("info", `Registered Aprica sensor: ${deviceId} (${desc})`);
          } else {
            api.updateDeviceState(deviceId, state);
          }
        }

        // Drop waste types that disappeared from the calendar from our in-memory
        // set so they get re-registered if they come back. Stale device rows are
        // retired by the hub's cleanup sweep on the next plugin restart.
        const staleIds = [...registeredDeviceIds].filter((id) => !seenIds.has(id));
        for (const id of staleIds) registeredDeviceIds.delete(id);

        lastFetchTime = Date.now();

        log(
          "debug",
          `Aprica updated for geociv=${geociv} (${byType.size} waste types)`,
        );
      } catch (err) {
        log("error", `Aprica fetch failed: ${err.message}`);
      }
    }

    fetchAndUpdate();

    timer = setInterval(fetchAndUpdate, pollIntervalMs);

    // Watchdog: if a poll is missed (e.g. after the host wakes from sleep),
    // detect the stall and re-fetch. Runs on a short interval so it can fire
    // promptly after a wake even when the long poll timer was stretched.
    watchdog = setInterval(() => {
      if (lastFetchTime > 0 && Date.now() - lastFetchTime > 2 * pollIntervalMs) {
        log("warn", `Aprica watchdog: last fetch ${Math.round((Date.now() - lastFetchTime) / 60000)} min ago, re-fetching`);
        fetchAndUpdate();
      }
    }, 15 * 60 * 1000);
    watchdog.unref();

    // Keep the main timer ref'd so the process stays alive; the watchdog
    // is unref'd so it alone can't keep a dead process running.
  },

  stop() {
    if (timer) clearInterval(timer);
    if (watchdog) clearInterval(watchdog);
    timer = null;
    watchdog = null;
    registeredDeviceIds = new Set();
  },

  setConfig(cfg) {
    this.stop();
    this.start(cfg, savedApi);
  },
};
