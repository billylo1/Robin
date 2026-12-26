"use strict";

const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const { getAppCheck } = require("firebase-admin/app-check");
const { getFirestore } = require("firebase-admin/firestore");

const {
  generateToken,
  hashToken,
  verifyTokenHash,
  encryptCookies,
  decryptCookies,
} = require("./crypto");
const { normalizeFeedFilters, applyFeedFilters } = require("./filters");
const {
  XGraphQLError,
  sanitizeCookies,
  sanitizeGqlMeta,
  fetchHomeLatestTimeline,
} = require("./x-graphql");
const { buildRssXml, computeWeakEtag } = require("./xml");
const {
  FlipboardError,
  sanitizeFlipboardCookies,
  fetchFlipboardUserAndMagazines,
  syncTweetsToFlipboardMagazine,
} = require("./flipboard");

const rssEncryptionKey = defineSecret("RSS_ENCRYPTION_KEY");

const COLLECTION_NAME = "rssFeeds";
const META_COLLECTION_NAME = "rssMeta";
const META_GQL_DOC_ID = "homeLatestGql";
const CACHE_TTL_MS = 10 * 60 * 1000;
const ERROR_BACKOFF_MS = 2 * 60 * 1000;
const FLIPBOARD_MANUAL_REFRESH_MIN_AGE_MS = 2 * 60 * 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

const FLIPBOARD_ENABLED_DEFAULT = false;

function flipboardAad(tokenHash) {
  return `${tokenHash}:flipboard`;
}

function formatFlipboardSummary(flipboard) {
  if (!flipboard || typeof flipboard !== "object" || !flipboard.enabled) {
    return null;
  }
  return {
    enabled: true,
    status: flipboard.status || "active",
    userName: flipboard.userName || null,
    magazineId: flipboard.magazineId || null,
    magazineTarget: flipboard.magazineTarget || null,
    magazineTitle: flipboard.magazineTitle || null,
    magazineVisibility: flipboard.magazineVisibility || "public",
    lastSyncedAt: flipboard.lastSyncedAt || null,
    lastSyncedCount: Number(flipboard.lastSyncedCount) || 0,
    totalSyncedCount: Number(flipboard.totalSyncedCount) || 0,
    lastError: flipboard.lastError || null,
  };
}

async function loadSharedGqlMeta(db) {
  try {
    const snap = await db.collection(META_COLLECTION_NAME).doc(META_GQL_DOC_ID).get();
    if (!snap.exists) return null;
    return sanitizeGqlMeta(snap.data());
  } catch (_) {
    return null;
  }
}

async function saveSharedGqlMeta(db, gqlMeta, ts) {
  const clean = sanitizeGqlMeta(gqlMeta);
  if (!clean) return;
  try {
    await db
      .collection(META_COLLECTION_NAME)
      .doc(META_GQL_DOC_ID)
      .set({ ...clean, updatedAt: ts });
  } catch (_) {}
}

function resolveProjectId() {
  return (
    process.env.GCLOUD_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    (process.env.FIREBASE_CONFIG &&
      (() => {
        try {
          return JSON.parse(process.env.FIREBASE_CONFIG).projectId;
        } catch (_) {
          return "";
        }
      })()) ||
    ""
  );
}

function buildPublicFeedUrl(feedToken, req) {
  const projectId = resolveProjectId();
  if (projectId) {
    return `https://${projectId}.web.app/rss/${feedToken}.xml`;
  }
  const host = req && typeof req.header === "function" ? req.header("host") : "";
  if (host) {
    return `https://${host}/rss/${feedToken}.xml`;
  }
  return `/rss/${feedToken}.xml`;
}

function extractTokenFromRequest(req) {
  const rawPath = String((req && (req.path || req.url)) || "");
  const cleanPath = rawPath.split("?")[0];
  const m = /(?:^|\/)(?:rss\/)?([A-Za-z0-9_-]{32,128})(?:\.xml)?\/?$/.exec(cleanPath);
  if (m && m[1] && TOKEN_RE.test(m[1])) {
    return m[1];
  }
  const queryToken = req && req.query && typeof req.query.token === "string" ? req.query.token.trim() : "";
  if (queryToken && TOKEN_RE.test(queryToken)) {
    return queryToken;
  }
  return null;
}

function setRssPrivacyHeaders(res, etag) {
  res.setHeader("Content-Type", "application/rss+xml; charset=utf-8");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (etag) {
    res.setHeader("ETag", etag);
  }
}

async function verifyManageCredentials(db, feedToken, manageSecret) {
  if (
    typeof feedToken !== "string" ||
    !TOKEN_RE.test(feedToken) ||
    typeof manageSecret !== "string" ||
    !TOKEN_RE.test(manageSecret)
  ) {
    return null;
  }
  const tokenHash = hashToken(feedToken);
  const ref = db.collection(COLLECTION_NAME).doc(tokenHash);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  if (!verifyTokenHash(manageSecret, data.manageHash)) {
    return null;
  }
  return { tokenHash, ref, data };
}

function createManageRssFeedHandler(deps = {}) {
  const getDb = deps.getDb || (() => getFirestore());
  const verifyAppCheck = deps.verifyAppCheck || ((token) => getAppCheck().verifyToken(token));
  const getEncryptionKey = deps.getEncryptionKey || (() => rssEncryptionKey.value());
  const fetchTimeline = deps.fetchTimeline || fetchHomeLatestTimeline;
  const fetchFlipboardMagazines =
    deps.fetchFlipboardMagazines || fetchFlipboardUserAndMagazines;
  const syncFlipboard = deps.syncFlipboard || syncTweetsToFlipboardMagazine;
  const flipboardEnabled =
    typeof deps.flipboardEnabled === "boolean"
      ? deps.flipboardEnabled
      : FLIPBOARD_ENABLED_DEFAULT;
  const now = deps.now || (() => Date.now());

  return async function handleManageRssFeed(req, res) {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    const appCheckToken = req.header("X-Firebase-AppCheck");
    if (!appCheckToken) {
      res.status(401).json({ error: "Missing App Check token" });
      return;
    }
    try {
      await verifyAppCheck(appCheckToken);
    } catch (_) {
      res.status(401).json({ error: "Invalid App Check token" });
      return;
    }

    const encKey = getEncryptionKey();
    if (!encKey) {
      res.status(503).json({ error: "RSS service is not configured" });
      return;
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const action = typeof body.action === "string" ? body.action.trim() : "";
    const db = getDb();

    try {
      if (action === "create") {
        const cookies = sanitizeCookies(body.cookies);
        if (!cookies) {
          res.status(400).json({ error: "Valid X session cookies (auth_token, ct0) are required" });
          return;
        }
        const filters = normalizeFeedFilters(body.filters);
        const gqlMeta = sanitizeGqlMeta(body.gqlMeta);
        const sharedGqlMeta = await loadSharedGqlMeta(db);
        console.log(
          "manageRssFeed create: clientGql=",
          gqlMeta
            ? `${gqlMeta.queryId}/${gqlMeta.operationName} (${gqlMeta.method} ${gqlMeta.endpointBase}, ${Object.keys(gqlMeta.features || {}).length} features, ${Object.keys(gqlMeta.variables || {}).length} vars)`
            : "none",
          "sharedGql=",
          sharedGqlMeta ? `${sharedGqlMeta.queryId}/${sharedGqlMeta.operationName}` : "none"
        );

        let initialTweets = [];
        let effectiveCookies = cookies;
        let workingGqlMeta = gqlMeta;
        try {
          const result = await fetchTimeline({
            cookies,
            clientGqlMeta: gqlMeta,
            sharedGqlMeta,
          });
          initialTweets = result.tweets;
          if (result.rotatedCt0) {
            effectiveCookies = { ...cookies, ct0: result.rotatedCt0 };
          }
          if (result.usedGqlMeta) {
            workingGqlMeta = result.usedGqlMeta;
            await saveSharedGqlMeta(db, workingGqlMeta, now());
          }
        } catch (err) {
          if (err instanceof XGraphQLError && err.code === "SESSION_EXPIRED") {
            res.status(401).json({ error: "X session is invalid or expired. Please sign in to X again." });
            return;
          }
          console.warn("Initial HomeLatestTimeline check failed during RSS create:", err && err.message);
          res.status(502).json({ error: "Could not verify X Following feed right now. Please try again." });
          return;
        }

        const feedToken = generateToken(32);
        const manageSecret = generateToken(32);
        const tokenHash = hashToken(feedToken);
        const manageHash = hashToken(manageSecret);
        const ts = now();

        const encryptedCookies = encryptCookies(effectiveCookies, encKey, tokenHash);
        const docPayload = {
          manageHash,
          encryptedCookies,
          filters,
          gqlMeta: workingGqlMeta || null,
          status: "active",
          lastError: null,
          cachedTweets: initialTweets,
          createdAt: ts,
          updatedAt: ts,
          lastFetchedAt: ts,
          lastAttemptAt: ts,
        };

        await db.collection(COLLECTION_NAME).doc(tokenHash).set(docPayload);

        res.status(200).json({
          feedToken,
          manageSecret,
          feedUrl: buildPublicFeedUrl(feedToken, req),
          status: "active",
          itemCount: applyFeedFilters(initialTweets, filters).length,
          lastFetchedAt: ts,
          filters,
        });
        return;
      }

      const verified = await verifyManageCredentials(db, body.feedToken, body.manageSecret);
      if (!verified) {
        res.status(403).json({ error: "Invalid feed credentials" });
        return;
      }
      const { tokenHash, ref, data } = verified;

      if (action === "status") {
        const filters = normalizeFeedFilters(data.filters);
        const filteredCount = applyFeedFilters(data.cachedTweets || [], filters).length;
        res.status(200).json({
          status: data.status || "active",
          lastError: data.lastError || null,
          lastFetchedAt: data.lastFetchedAt || null,
          itemCount: filteredCount,
          filters,
          flipboard: flipboardEnabled ? formatFlipboardSummary(data.flipboard) : null,
        });
        return;
      }

      if (action === "updateFilters") {
        const filters = normalizeFeedFilters(body.filters);
        const ts = now();
        await ref.update({
          filters,
          updatedAt: ts,
        });
        res.status(200).json({
          ok: true,
          filters,
          itemCount: applyFeedFilters(data.cachedTweets || [], filters).length,
        });
        return;
      }

      if (action === "refresh") {
        const cookies = sanitizeCookies(body.cookies);
        if (!cookies) {
          res.status(400).json({ error: "Valid X session cookies (auth_token, ct0) are required" });
          return;
        }
        const gqlMeta = sanitizeGqlMeta(body.gqlMeta) || data.gqlMeta || null;
        const sharedGqlMeta = await loadSharedGqlMeta(db);
        const filters = body.filters ? normalizeFeedFilters(body.filters) : normalizeFeedFilters(data.filters);

        let freshTweets = [];
        let effectiveCookies = cookies;
        let workingGqlMeta = gqlMeta;
        try {
          const result = await fetchTimeline({
            cookies,
            clientGqlMeta: gqlMeta,
            sharedGqlMeta,
          });
          freshTweets = result.tweets;
          if (result.rotatedCt0) {
            effectiveCookies = { ...cookies, ct0: result.rotatedCt0 };
          }
          if (result.usedGqlMeta) {
            workingGqlMeta = result.usedGqlMeta;
            await saveSharedGqlMeta(db, workingGqlMeta, now());
          }
        } catch (err) {
          if (err instanceof XGraphQLError && err.code === "SESSION_EXPIRED") {
            res.status(401).json({ error: "X session is invalid or expired. Please sign in to X again." });
            return;
          }
          res.status(502).json({ error: "Could not reach X Following feed right now. Please try again." });
          return;
        }

        const ts = now();
        await ref.update({
          encryptedCookies: encryptCookies(effectiveCookies, encKey, tokenHash),
          filters,
          gqlMeta: workingGqlMeta,
          status: "active",
          lastError: null,
          cachedTweets: freshTweets,
          updatedAt: ts,
          lastFetchedAt: ts,
          lastAttemptAt: ts,
        });

        res.status(200).json({
          status: "active",
          itemCount: applyFeedFilters(freshTweets, filters).length,
          lastFetchedAt: ts,
          filters,
        });
        return;
      }

      if (action === "rotate") {
        const cookies = decryptCookies(data.encryptedCookies, encKey, tokenHash);
        const newFeedToken = generateToken(32);
        const newTokenHash = hashToken(newFeedToken);
        const ts = now();

        const newDoc = {
          ...data,
          encryptedCookies: encryptCookies(cookies, encKey, newTokenHash),
          updatedAt: ts,
        };
        if (data.flipboard && data.flipboard.encryptedCookies) {
          const fbCookies = decryptCookies(
            data.flipboard.encryptedCookies,
            encKey,
            flipboardAad(tokenHash)
          );
          newDoc.flipboard = {
            ...data.flipboard,
            encryptedCookies: encryptCookies(fbCookies, encKey, flipboardAad(newTokenHash)),
          };
        }

        const batch = db.batch();
        batch.set(db.collection(COLLECTION_NAME).doc(newTokenHash), newDoc);
        batch.delete(ref);
        await batch.commit();

        res.status(200).json({
          feedToken: newFeedToken,
          feedUrl: buildPublicFeedUrl(newFeedToken, req),
          status: data.status || "active",
          lastFetchedAt: data.lastFetchedAt || ts,
        });
        return;
      }

      if (action === "delete") {
        await ref.delete();
        res.status(200).json({ deleted: true });
        return;
      }

      if (action === "flipboardMagazines") {
        if (!flipboardEnabled) {
          res.status(410).json({ error: "Flipboard integration is currently disabled." });
          return;
        }
        let fbCookies = sanitizeFlipboardCookies(body.flipboardCookies);
        if (!fbCookies && data.flipboard && data.flipboard.encryptedCookies) {
          try {
            fbCookies = sanitizeFlipboardCookies(
              decryptCookies(data.flipboard.encryptedCookies, encKey, flipboardAad(tokenHash))
            );
          } catch (_) {
            fbCookies = null;
          }
        }
        if (!fbCookies) {
          res.status(401).json({ error: "Sign in to Flipboard first to list your magazines." });
          return;
        }
        try {
          const result = await fetchFlipboardMagazines({ cookies: fbCookies });
          res.status(200).json({
            user: result.user,
            magazines: result.magazines,
          });
        } catch (err) {
          if (err instanceof FlipboardError && err.code === "SESSION_EXPIRED") {
            res.status(401).json({ error: err.message });
            return;
          }
          res.status(502).json({ error: "Could not load Flipboard magazines right now. Please try again." });
        }
        return;
      }

      if (action === "flipboardConnect") {
        if (!flipboardEnabled) {
          res.status(410).json({ error: "Flipboard integration is currently disabled." });
          return;
        }
        let fbCookies = sanitizeFlipboardCookies(body.flipboardCookies);
        if (!fbCookies && data.flipboard && data.flipboard.encryptedCookies) {
          try {
            fbCookies = sanitizeFlipboardCookies(
              decryptCookies(data.flipboard.encryptedCookies, encKey, flipboardAad(tokenHash))
            );
          } catch (_) {
            fbCookies = null;
          }
        }
        if (!fbCookies) {
          res.status(401).json({ error: "Sign in to Flipboard first to connect a magazine." });
          return;
        }

        const requestedTarget = String(
          body.magazineTarget || (body.magazine && body.magazine.magazineTarget) || ""
        ).trim();
        if (!requestedTarget) {
          res.status(400).json({ error: "Please select a Flipboard magazine." });
          return;
        }

        let fbInfo;
        try {
          fbInfo = await fetchFlipboardMagazines({ cookies: fbCookies });
        } catch (err) {
          if (err instanceof FlipboardError && err.code === "SESSION_EXPIRED") {
            res.status(401).json({ error: err.message });
            return;
          }
          res.status(502).json({ error: "Could not verify Flipboard account right now. Please try again." });
          return;
        }

        const ownedMag = fbInfo.magazines.find((m) => m.magazineTarget === requestedTarget);
        if (!ownedMag) {
          res.status(400).json({ error: "Selected magazine was not found in your Flipboard account." });
          return;
        }

        const ts = now();
        const prevFb = data.flipboard || {};
        const sameMagazine = prevFb.magazineTarget === ownedMag.magazineTarget;
        const effectiveFbCookies = fbInfo.cookies || fbCookies;
        const alreadyFlippedIds = sameMagazine && Array.isArray(prevFb.flippedTweetIds)
          ? prevFb.flippedTweetIds
          : [];

        const filters = normalizeFeedFilters(data.filters);
        const filteredTweets = applyFeedFilters(data.cachedTweets || [], filters);
        const shouldSyncNow = body.syncNow !== false;

        let syncResult = {
          flippedCount: 0,
          failedCount: 0,
          updatedFlippedIds: alreadyFlippedIds,
          sessionExpired: false,
          lastError: null,
        };
        if (shouldSyncNow && filteredTweets.length > 0) {
          try {
            syncResult = await syncFlipboard({
              cookies: effectiveFbCookies,
              magazineTarget: ownedMag.magazineTarget,
              tweets: filteredTweets,
              alreadyFlippedIds,
            });
          } catch (err) {
            syncResult.lastError = err && err.message ? err.message : "Initial Flipboard sync failed";
          }
        }

        const prevTotal = sameMagazine ? Number(prevFb.totalSyncedCount) || 0 : 0;
        const flipboardDoc = {
          enabled: true,
          status: syncResult.sessionExpired ? "expired" : "active",
          userName: fbInfo.user.screenname || fbInfo.user.name || null,
          magazineId: ownedMag.id,
          magazineTarget: ownedMag.magazineTarget,
          magazineTitle: ownedMag.title,
          magazineVisibility: ownedMag.visibility,
          encryptedCookies: encryptCookies(effectiveFbCookies, encKey, flipboardAad(tokenHash)),
          flippedTweetIds: syncResult.updatedFlippedIds,
          lastSyncedAt: shouldSyncNow ? ts : prevFb.lastSyncedAt || null,
          lastSyncedCount: syncResult.flippedCount,
          totalSyncedCount: prevTotal + syncResult.flippedCount,
          lastError: syncResult.lastError || null,
        };

        await ref.update({
          flipboard: flipboardDoc,
          updatedAt: ts,
        });

        res.status(200).json({
          flipboard: formatFlipboardSummary(flipboardDoc),
          flippedCount: syncResult.flippedCount,
          failedCount: syncResult.failedCount,
        });
        return;
      }

      if (action === "flipboardSync") {
        if (!flipboardEnabled) {
          res.status(410).json({ error: "Flipboard integration is currently disabled." });
          return;
        }
        const fb = data.flipboard;
        if (!fb || !fb.enabled || !fb.magazineTarget || !fb.encryptedCookies) {
          res.status(400).json({ error: "No Flipboard magazine is connected." });
          return;
        }

        let fbCookies;
        try {
          fbCookies = decryptCookies(fb.encryptedCookies, encKey, flipboardAad(tokenHash));
        } catch (_) {
          res.status(401).json({ error: "Flipboard session could not be read. Please reconnect Flipboard." });
          return;
        }

        const ts = now();
        let tweets = Array.isArray(data.cachedTweets) ? data.cachedTweets : [];
        let xStatus = data.status || "active";
        const lastFetchedAt = Number(data.lastFetchedAt) || 0;
        const docUpdates = { updatedAt: ts };

        if (xStatus === "active" && (tweets.length === 0 || ts - lastFetchedAt >= FLIPBOARD_MANUAL_REFRESH_MIN_AGE_MS)) {
          try {
            const xCookies = decryptCookies(data.encryptedCookies, encKey, tokenHash);
            const sharedGqlMeta = await loadSharedGqlMeta(db);
            const result = await fetchTimeline({
              cookies: xCookies,
              clientGqlMeta: data.gqlMeta || null,
              sharedGqlMeta,
            });
            tweets = result.tweets;
            docUpdates.cachedTweets = tweets;
            docUpdates.lastFetchedAt = ts;
            docUpdates.lastAttemptAt = ts;
            docUpdates.status = "active";
            docUpdates.lastError = null;
            if (result.usedGqlMeta) {
              docUpdates.gqlMeta = result.usedGqlMeta;
              await saveSharedGqlMeta(db, result.usedGqlMeta, ts);
            }
            if (result.rotatedCt0) {
              docUpdates.encryptedCookies = encryptCookies(
                { ...xCookies, ct0: result.rotatedCt0 },
                encKey,
                tokenHash
              );
            }
          } catch (err) {
            if (err instanceof XGraphQLError && err.code === "SESSION_EXPIRED") {
              xStatus = "expired";
              docUpdates.status = "expired";
              docUpdates.lastError = "session_expired";
              docUpdates.lastAttemptAt = ts;
            }
          }
        }

        if (xStatus === "expired") {
          await ref.update(docUpdates);
          res.status(401).json({ error: "X session expired. Tap Refresh Session in Robin first." });
          return;
        }

        const filters = normalizeFeedFilters(data.filters);
        const filteredTweets = applyFeedFilters(tweets, filters);
        let syncResult;
        try {
          syncResult = await syncFlipboard({
            cookies: fbCookies,
            magazineTarget: fb.magazineTarget,
            tweets: filteredTweets,
            alreadyFlippedIds: fb.flippedTweetIds || [],
          });
        } catch (err) {
          res.status(502).json({ error: err && err.message ? err.message : "Flipboard sync failed." });
          return;
        }

        const updatedFb = {
          ...fb,
          status: syncResult.sessionExpired ? "expired" : "active",
          flippedTweetIds: syncResult.updatedFlippedIds,
          lastSyncedAt: ts,
          lastSyncedCount: syncResult.flippedCount,
          totalSyncedCount: (Number(fb.totalSyncedCount) || 0) + syncResult.flippedCount,
          lastError: syncResult.lastError || null,
        };
        docUpdates.flipboard = updatedFb;
        await ref.update(docUpdates);

        if (syncResult.sessionExpired) {
          res.status(401).json({
            error: "Flipboard session expired. Please reconnect Flipboard.",
            flipboard: formatFlipboardSummary(updatedFb),
          });
          return;
        }

        res.status(200).json({
          flipboard: formatFlipboardSummary(updatedFb),
          flippedCount: syncResult.flippedCount,
          failedCount: syncResult.failedCount,
        });
        return;
      }

      if (action === "flipboardDisconnect") {
        const ts = now();
        await ref.update({
          flipboard: null,
          updatedAt: ts,
        });
        res.status(200).json({ disconnected: true });
        return;
      }

      res.status(400).json({ error: "Unsupported action" });
    } catch (err) {
      console.error("manageRssFeed failed:", err && err.message ? err.message : err);
      res.status(500).json({ error: "Internal RSS management error" });
    }
  };
}

function createGetRssFeedHandler(deps = {}) {
  const getDb = deps.getDb || (() => getFirestore());
  const getEncryptionKey = deps.getEncryptionKey || (() => rssEncryptionKey.value());
  const fetchTimeline = deps.fetchTimeline || fetchHomeLatestTimeline;
  const now = deps.now || (() => Date.now());
  const cacheTtlMs = deps.cacheTtlMs || CACHE_TTL_MS;
  const errorBackoffMs = deps.errorBackoffMs || ERROR_BACKOFF_MS;

  return async function handleGetRssFeed(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.status(405).send("Method Not Allowed");
      return;
    }

    const feedToken = extractTokenFromRequest(req);
    if (!feedToken) {
      res.status(404).send("Feed not found");
      return;
    }

    const encKey = getEncryptionKey();
    if (!encKey) {
      res.status(503).send("Service not configured");
      return;
    }

    const db = getDb();
    const tokenHash = hashToken(feedToken);
    const ref = db.collection(COLLECTION_NAME).doc(tokenHash);

    try {
      const snap = await ref.get();
      if (!snap.exists) {
        res.status(404).send("Feed not found");
        return;
      }

      const data = snap.data() || {};
      const ts = now();
      const lastFetchedAt = Number(data.lastFetchedAt) || 0;
      const lastAttemptAt = Number(data.lastAttemptAt) || 0;
      let status = data.status || "active";
      let tweets = Array.isArray(data.cachedTweets) ? data.cachedTweets : [];
      let effectiveLastBuildMs = lastFetchedAt || ts;

      const cacheFresh = ts - lastFetchedAt < cacheTtlMs && status === "active";
      const inErrorBackoff =
        status !== "active"
          ? ts - lastAttemptAt < cacheTtlMs
          : ts - lastAttemptAt < errorBackoffMs && lastAttemptAt > lastFetchedAt;

      if (!cacheFresh && !inErrorBackoff) {
        try {
          const cookies = decryptCookies(data.encryptedCookies, encKey, tokenHash);
          const sharedGqlMeta = await loadSharedGqlMeta(db);
          const result = await fetchTimeline({
            cookies,
            clientGqlMeta: data.gqlMeta || null,
            sharedGqlMeta,
          });
          tweets = result.tweets;
          status = "active";
          effectiveLastBuildMs = ts;

          const updatePayload = {
            cachedTweets: tweets,
            status: "active",
            lastError: null,
            lastFetchedAt: ts,
            lastAttemptAt: ts,
          };
          if (result.usedGqlMeta) {
            updatePayload.gqlMeta = result.usedGqlMeta;
            await saveSharedGqlMeta(db, result.usedGqlMeta, ts);
          }
          if (result.rotatedCt0) {
            updatePayload.encryptedCookies = encryptCookies(
              { ...cookies, ct0: result.rotatedCt0 },
              encKey,
              tokenHash
            );
          }
          await ref.update(updatePayload);
        } catch (err) {
          if (err instanceof XGraphQLError && err.code === "SESSION_EXPIRED") {
            status = "expired";
            await ref.update({
              status: "expired",
              lastError: "session_expired",
              lastAttemptAt: ts,
            });
          } else {
            console.warn("getRssFeed upstream refresh failed, serving cache:", err && err.message);
            await ref.update({
              lastError: (err && err.code) || "upstream_error",
              lastAttemptAt: ts,
            });
          }
        }
      }

      const filters = normalizeFeedFilters(data.filters);
      const filteredTweets = applyFeedFilters(tweets, filters);
      const xml = buildRssXml({
        feedUrl: buildPublicFeedUrl(feedToken, req),
        tweets: filteredTweets,
        sessionExpired: status === "expired",
        expiredAtMs: status === "expired" ? data.lastAttemptAt || ts : null,
        lastBuildMs: effectiveLastBuildMs,
      });

      const etag = computeWeakEtag(xml);
      setRssPrivacyHeaders(res, etag);

      const ifNoneMatch = typeof req.header === "function" ? req.header("If-None-Match") : "";
      if (ifNoneMatch && ifNoneMatch.trim() === etag) {
        res.status(304).end();
        return;
      }

      if (req.method === "HEAD") {
        res.status(200).end();
        return;
      }

      res.status(200).send(xml);
    } catch (err) {
      console.error("getRssFeed failed:", err && err.message ? err.message : err);
      res.status(500).send("Internal error generating RSS feed");
    }
  };
}

const manageRssFeed = onRequest(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 60,
    maxInstances: 30,
    secrets: [rssEncryptionKey],
  },
  createManageRssFeedHandler()
);

const getRssFeed = onRequest(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 20,
    maxInstances: 50,
    secrets: [rssEncryptionKey],
  },
  createGetRssFeedHandler()
);

function createSyncFlipboardMagazinesHandler(deps = {}) {
  const getDb = deps.getDb || (() => getFirestore());
  const getEncryptionKey = deps.getEncryptionKey || (() => rssEncryptionKey.value());
  const fetchTimeline = deps.fetchTimeline || fetchHomeLatestTimeline;
  const syncFlipboard = deps.syncFlipboard || syncTweetsToFlipboardMagazine;
  const flipboardEnabled =
    typeof deps.flipboardEnabled === "boolean"
      ? deps.flipboardEnabled
      : FLIPBOARD_ENABLED_DEFAULT;
  const now = deps.now || (() => Date.now());
  const cacheTtlMs = deps.cacheTtlMs || CACHE_TTL_MS;

  return async function handleSyncFlipboardMagazines() {
    const encKey = getEncryptionKey();
    if (!encKey) {
      console.warn("syncFlipboardMagazines skipped: RSS_ENCRYPTION_KEY not configured");
      return { processed: 0, flippedTotal: 0 };
    }

    const db = getDb();
    const snap = await db
      .collection(COLLECTION_NAME)
      .where("flipboard.enabled", "==", true)
      .get();

    const sharedGqlMeta = await loadSharedGqlMeta(db);
    let processed = 0;
    let flippedTotal = 0;

    for (const doc of snap.docs) {
      const tokenHash = doc.id;
      const data = doc.data() || {};
      const fb = data.flipboard;
      if (!fb || !fb.enabled || !fb.magazineTarget || !fb.encryptedCookies) continue;
      if (data.status === "expired" || fb.status === "expired") continue;

      processed++;
      const ts = now();
      let tweets = Array.isArray(data.cachedTweets) ? data.cachedTweets : [];
      const lastFetchedAt = Number(data.lastFetchedAt) || 0;
      const docUpdates = { updatedAt: ts };

      if (tweets.length === 0 || ts - lastFetchedAt >= cacheTtlMs) {
        try {
          const xCookies = decryptCookies(data.encryptedCookies, encKey, tokenHash);
          const result = await fetchTimeline({
            cookies: xCookies,
            clientGqlMeta: data.gqlMeta || null,
            sharedGqlMeta,
          });
          tweets = result.tweets;
          docUpdates.cachedTweets = tweets;
          docUpdates.lastFetchedAt = ts;
          docUpdates.lastAttemptAt = ts;
          docUpdates.status = "active";
          docUpdates.lastError = null;
          if (result.usedGqlMeta) {
            docUpdates.gqlMeta = result.usedGqlMeta;
            await saveSharedGqlMeta(db, result.usedGqlMeta, ts);
          }
          if (result.rotatedCt0) {
            docUpdates.encryptedCookies = encryptCookies(
              { ...xCookies, ct0: result.rotatedCt0 },
              encKey,
              tokenHash
            );
          }
        } catch (err) {
          if (err instanceof XGraphQLError && err.code === "SESSION_EXPIRED") {
            docUpdates.status = "expired";
            docUpdates.lastError = "session_expired";
            docUpdates.lastAttemptAt = ts;
            await doc.ref.update(docUpdates);
            continue;
          }
          console.warn(
            `syncFlipboardMagazines X refresh failed for ${tokenHash.slice(0, 8)}:`,
            err && err.message
          );
        }
      }

      let fbCookies;
      try {
        fbCookies = decryptCookies(fb.encryptedCookies, encKey, flipboardAad(tokenHash));
      } catch (err) {
        console.warn(`syncFlipboardMagazines cookie decrypt failed for ${tokenHash.slice(0, 8)}`);
        continue;
      }

      const filters = normalizeFeedFilters(data.filters);
      const filteredTweets = applyFeedFilters(tweets, filters);
      try {
        const syncResult = await syncFlipboard({
          cookies: fbCookies,
          magazineTarget: fb.magazineTarget,
          tweets: filteredTweets,
          alreadyFlippedIds: fb.flippedTweetIds || [],
        });
        flippedTotal += syncResult.flippedCount;
        docUpdates.flipboard = {
          ...fb,
          status: syncResult.sessionExpired ? "expired" : "active",
          flippedTweetIds: syncResult.updatedFlippedIds,
          lastSyncedAt: ts,
          lastSyncedCount: syncResult.flippedCount,
          totalSyncedCount: (Number(fb.totalSyncedCount) || 0) + syncResult.flippedCount,
          lastError: syncResult.lastError || null,
        };
        await doc.ref.update(docUpdates);
      } catch (err) {
        console.warn(
          `syncFlipboardMagazines flip failed for ${tokenHash.slice(0, 8)}:`,
          err && err.message
        );
      }
    }

    return { processed, flippedTotal };
  };
}

const syncFlipboardMagazines = onSchedule(
  {
    schedule: "every 30 minutes",
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 180,
    secrets: [rssEncryptionKey],
  },
  createSyncFlipboardMagazinesHandler()
);

module.exports = {
  rssEncryptionKey,
  manageRssFeed,
  getRssFeed,
  syncFlipboardMagazines,
  createManageRssFeedHandler,
  createGetRssFeedHandler,
  createSyncFlipboardMagazinesHandler,
  formatFlipboardSummary,
  extractTokenFromRequest,
  buildPublicFeedUrl,
  CACHE_TTL_MS,
  ERROR_BACKOFF_MS,
};
