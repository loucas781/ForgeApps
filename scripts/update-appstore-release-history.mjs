import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const COUNTRY = process.env.APP_STORE_COUNTRY || 'gb';
const OUTPUT_PATH = 'docs/assets/appstore-release-history.json';
const HISTORY_PLATFORMS = ['ios', 'iphone', 'ipad'];

const APPS = [
  {
    key: 'payforge',
    name: 'PayForge',
    appId: '6766063577',
    fallbackStoreUrl: 'https://apps.apple.com/gb/app/payforge/id6766063577?uo=4'
  },
  {
    key: 'forgeshift',
    name: 'ForgeShift',
    appId: '6762021609',
    fallbackStoreUrl: 'https://apps.apple.com/gb/app/forgeshift/id6762021609?uo=4'
  },
  {
    key: 'forgetrack',
    name: 'ForgeTrack',
    appId: null,
    fallbackStoreUrl: null
  },
  {
    key: 'watchcue',
    name: 'WatchCue',
    appId: '6790001201',
    fallbackStoreUrl: 'https://apps.apple.com/us/app/watchcue/id6790001201'
  },
  {
    key: 'fruit_squash',
    name: 'Fruit Squash',
    appId: '6475038483',
    fallbackStoreUrl: 'https://apps.apple.com/gb/app/fruit-squash/id6475038483'
  }
];

const toIsoDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
};

const isInitialReleaseVersion = (version) => /^1(?:\.0)+$/.test(String(version || '').trim());

const releaseNotesFor = (version, notes) => {
  if (isInitialReleaseVersion(version)) return 'Initial Release';
  return notes || null;
};

const releaseIdentity = (release) => release?.version || null;

const toReleaseSnapshot = (release, app) => {
  const version = release?.version || release?.versionDisplay || release?.versionString || null;
  if (!version) return null;

  return {
    version,
    releaseDate: toIsoDate(release.releaseDate || release.releaseTimestamp || release.date),
    notes: releaseNotesFor(version, release.notes || release.releaseNotes),
    appStoreUrl: release.appStoreUrl || app.fallbackStoreUrl || null
  };
};

const sortReleasesNewestFirst = (a, b) => {
  const aTime = a.releaseDate ? new Date(a.releaseDate).getTime() : 0;
  const bTime = b.releaseDate ? new Date(b.releaseDate).getTime() : 0;

  if (Number.isNaN(aTime) && Number.isNaN(bTime)) return 0;
  if (Number.isNaN(aTime)) return 1;
  if (Number.isNaN(bTime)) return -1;
  return bTime - aTime;
};

const mergeReleases = (existingReleases = [], fetchedReleases = []) => {
  const releases = [];
  const addRelease = (release) => {
    if (!release?.version || releases.some((existing) => releaseIdentity(existing) === releaseIdentity(release))) return;
    releases.push({
      ...release,
      notes: releaseNotesFor(release.version, release.notes)
    });
  };

  fetchedReleases.forEach(addRelease);
  existingReleases.forEach(addRelease);
  releases.sort(sortReleasesNewestFirst);
  return releases;
};

const extractAmpApiToken = (html) => {
  const encodedToken = /token%22%3A%22([^%]+)%22%7D/.exec(html);
  if (encodedToken?.[1]) return encodedToken[1];

  const plainToken = /"token":"([^"]+)"/.exec(html);
  if (plainToken?.[1]) return plainToken[1];

  return null;
};

const findVersionHistory = (platformAttributes) => {
  if (!platformAttributes || typeof platformAttributes !== 'object') return [];

  for (const platform of HISTORY_PLATFORMS) {
    const history = platformAttributes[platform]?.versionHistory;
    if (Array.isArray(history)) return history;
  }

  const fallback = Object.values(platformAttributes)
    .map((platform) => platform?.versionHistory)
    .find(Array.isArray);

  return fallback || [];
};

export const extractPageVersionHistory = (html, app) => {
  const serialized = /<script\b(?=[^>]*\bid=["']serialized-server-data["'])[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!serialized) return [];
  const releases = [];
  const visit = (value) => {
    if (!value || typeof value !== 'object') return;
    if (value.page === 'versionHistory' && Array.isArray(value.pageData?.shelves)) {
      for (const shelf of value.pageData.shelves) {
        for (const item of shelf.items || []) {
          const release = toReleaseSnapshot({
            version: item.primarySubtitle,
            releaseDate: item.secondarySubtitle,
            notes: item.text
          }, app);
          if (release) releases.push(release);
        }
      }
    }
    Object.values(value).forEach(visit);
  };
  visit(JSON.parse(serialized[1]));
  return mergeReleases([], releases);
};

const fetchVersionHistory = async (app) => {
  if (!app.appId) return [];

  const country = COUNTRY.toLowerCase();
  const appPageUrl = `https://apps.apple.com/${encodeURIComponent(country)}/app/id${encodeURIComponent(app.appId)}`;
  const pageResponse = await fetch(appPageUrl, {
    headers: { Accept: 'text/html' }
  });

  if (!pageResponse.ok) {
    throw new Error(`Version history page failed for ${app.key} (${pageResponse.status})`);
  }

  const pageHtml = await pageResponse.text();
  const pageHistory = extractPageVersionHistory(pageHtml, app);
  if (pageHistory.length) return pageHistory;
  const token = extractAmpApiToken(pageHtml);

  if (!token) {
    throw new Error(`Version history token missing for ${app.key}`);
  }

  const historyParams = new URLSearchParams({
    platform: 'web',
    extend: 'versionHistory',
    additionalPlatforms: 'appletv,ipad,iphone,mac,realityDevice'
  });
  const historyUrl = `https://amp-api-edge.apps.apple.com/v1/catalog/${encodeURIComponent(country)}/apps/${encodeURIComponent(app.appId)}?${historyParams}`;

  const historyResponse = await fetch(historyUrl, {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      Origin: 'https://apps.apple.com'
    }
  });

  if (!historyResponse.ok) {
    throw new Error(`Version history lookup failed for ${app.key} (${historyResponse.status})`);
  }

  const body = await historyResponse.json();
  const platformAttributes = body?.data?.[0]?.attributes?.platformAttributes;

  return findVersionHistory(platformAttributes)
    .map((release) => toReleaseSnapshot(release, app))
    .filter(Boolean);
};

const run = async () => {
  const priorRaw = await readFile(OUTPUT_PATH, 'utf8').catch(() => null);
  const prior = priorRaw ? JSON.parse(priorRaw) : null;
  const nextApps = {};

  for (const app of APPS) {
    const existingReleases = Array.isArray(prior?.apps?.[app.key]) ? prior.apps[app.key] : [];

    if (!app.appId) {
      nextApps[app.key] = existingReleases;
      continue;
    }

    try {
      const fetchedReleases = await fetchVersionHistory(app);
      nextApps[app.key] = mergeReleases(existingReleases, fetchedReleases);
    } catch (error) {
      console.warn(`Unable to fetch version history for ${app.name}: ${error.message}`);
      nextApps[app.key] = existingReleases;
    }
  }

  await writeFile(OUTPUT_PATH, `${JSON.stringify({
    source: 'app-store-web-version-history',
    country: COUNTRY,
    generatedAt: new Date().toISOString(),
    apps: nextApps
  }, null, 2)}\n`, 'utf8');
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
