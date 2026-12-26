#!/usr/bin/env node
"use strict";

const assert = require("assert");
const crypto = require("crypto");

const rssCrypto = require("../functions/rss/crypto");
const rssFilters = require("../functions/rss/filters");
const rssGraphql = require("../functions/rss/x-graphql");
const rssXml = require("../functions/rss/xml");
const rssFlipboard = require("../functions/rss/flipboard");
const rssHandlers = require("../functions/rss/handlers");

let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}`);
    throw err;
  }
}

function makeFakeFirestore() {
  const store = new Map();
  function makeRef(col, id) {
    const key = `${col}/${id}`;
    return {
      _key: key,
      async get() {
        const val = store.get(key);
        return {
          exists: val !== undefined,
          data: () => (val === undefined ? undefined : JSON.parse(JSON.stringify(val))),
        };
      },
      async set(doc) {
        store.set(key, JSON.parse(JSON.stringify(doc)));
      },
      async update(patch) {
        const existing = store.get(key);
        if (!existing) throw new Error(`Missing doc ${key}`);
        store.set(key, { ...existing, ...JSON.parse(JSON.stringify(patch)) });
      },
      async delete() {
        store.delete(key);
      },
    };
  }
  function getFieldByPath(obj, fieldPath) {
    return String(fieldPath)
      .split(".")
      .reduce((acc, part) => (acc && typeof acc === "object" ? acc[part] : undefined), obj);
  }
  return {
    _store: store,
    collection(col) {
      return {
        doc(id) {
          return makeRef(col, id);
        },
        where(fieldPath, op, expected) {
          return {
            async get() {
              const docs = [];
              const prefix = `${col}/`;
              for (const [k, val] of store.entries()) {
                if (!k.startsWith(prefix)) continue;
                const id = k.slice(prefix.length);
                const actual = getFieldByPath(val, fieldPath);
                if (op === "==" && actual === expected) {
                  docs.push({
                    id,
                    ref: makeRef(col, id),
                    data: () => JSON.parse(JSON.stringify(val)),
                  });
                }
              }
              return { docs };
            },
          };
        },
      };
    },
    batch() {
      const ops = [];
      return {
        set(ref, doc) {
          ops.push(() => ref.set(doc));
        },
        delete(ref) {
          ops.push(() => ref.delete());
        },
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
  };
}

function makeMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headers,
    body: null,
    ended: false,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(obj) {
      this.body = obj;
      this.ended = true;
      return this;
    },
    send(payload) {
      this.body = payload;
      this.ended = true;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
  return res;
}

function makeMockReq({ method = "POST", path = "/", headers = {}, body = {}, query = {} } = {}) {
  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    lowerHeaders[k.toLowerCase()] = v;
  }
  return {
    method,
    path,
    url: path,
    body,
    query,
    header(name) {
      return lowerHeaders[String(name).toLowerCase()];
    },
  };
}

function makeSampleUrtResponse() {
  return {
    data: {
      home: {
        home_timeline_urt: {
          instructions: [
            {
              type: "TimelineAddEntries",
              entries: [
                {
                  entryId: "tweet-1001",
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: "Tweet",
                          rest_id: "1001",
                          core: {
                            user_results: {
                              result: {
                                core: { screen_name: "alice", name: "Alice Dev" },
                              },
                            },
                          },
                          note_tweet: {
                            note_tweet_results: {
                              result: {
                                text: "Long post about Rust & compilers https://t.co/abc123 https://t.co/pic1",
                                entity_set: {
                                  urls: [
                                    {
                                      url: "https://t.co/abc123",
                                      expanded_url: "https://example.org/rust-post",
                                    },
                                  ],
                                },
                              },
                            },
                          },
                          legacy: {
                            full_text: "Short truncated...",
                            created_at: "Thu Dec 24 12:00:00 +0000 2026",
                            lang: "en",
                            extended_entities: {
                              media: [
                                {
                                  type: "photo",
                                  url: "https://t.co/pic1",
                                  media_url_https: "https://pbs.twimg.com/media/sample1.jpg",
                                  ext_alt_text: "Compiler diagram",
                                },
                              ],
                            },
                          },
                          quoted_status_result: {
                            result: {
                              rest_id: "900",
                              core: {
                                user_results: {
                                  result: {
                                    legacy: { screen_name: "bob", name: "Bob" },
                                  },
                                },
                              },
                              legacy: {
                                full_text: "Original insight with ]]> CDATA edge case",
                                created_at: "Thu Dec 24 11:00:00 +0000 2026",
                                lang: "en",
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
                {
                  entryId: "promoted-tweet-9999",
                  content: {
                    itemContent: {
                      promotedMetadata: { impressionId: "ad-1" },
                      tweet_results: {
                        result: {
                          rest_id: "9999",
                          core: {
                            user_results: {
                              result: { legacy: { screen_name: "adbrand", name: "Ad Brand" } },
                            },
                          },
                          legacy: {
                            full_text: "Buy our product!",
                            created_at: "Thu Dec 24 12:05:00 +0000 2026",
                            lang: "en",
                          },
                        },
                      },
                    },
                  },
                },
                {
                  entryId: "tweet-1002",
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: "TweetWithVisibilityResults",
                          tweet: {
                            rest_id: "1002",
                            core: {
                              user_results: {
                                result: { legacy: { screen_name: "carol", name: "Carol" } },
                              },
                            },
                            legacy: {
                              full_text: "RT @dave: Hello from a repost!",
                              created_at: "Thu Dec 24 12:10:00 +0000 2026",
                              lang: "en",
                              retweeted_status_result: {
                                result: {
                                  rest_id: "888",
                                  core: {
                                    user_results: {
                                      result: { legacy: { screen_name: "dave", name: "Dave" } },
                                    },
                                  },
                                  legacy: {
                                    full_text: "The cat sat on the mat.",
                                    created_at: "Thu Dec 24 10:00:00 +0000 2026",
                                    lang: "en",
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
                {
                  entryId: "tweet-1003",
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: "1003",
                          core: {
                            user_results: {
                              result: { legacy: { screen_name: "erin", name: "Erin" } },
                            },
                          },
                          card: { legacy: { name: "3691233323:audiospace" } },
                          legacy: {
                            full_text: "Join our live Space now! Category talk.",
                            created_at: "Thu Dec 24 12:02:00 +0000 2026",
                            lang: "en",
                            in_reply_to_status_id_str: "777",
                          },
                        },
                      },
                    },
                  },
                },
                {
                  entryId: "tweet-1004",
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: "1004",
                          core: {
                            user_results: {
                              result: { legacy: { screen_name: "jpuser", name: "JP User" } },
                            },
                          },
                          legacy: {
                            full_text: "今日はいい天気ですね。テクノロジーの話。",
                            created_at: "Thu Dec 24 11:50:00 +0000 2026",
                            lang: "und",
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    },
  };
}

async function run() {
  console.log("Running Following RSS Feed unit tests...");

  const testSecret = crypto.randomBytes(32).toString("base64");

  await test("crypto: token generation, hashing, and timing-safe verification", () => {
    const token = rssCrypto.generateToken(32);
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(token));
    const hash = rssCrypto.hashToken(token);
    assert.strictEqual(hash.length, 64);
    assert.strictEqual(rssCrypto.verifyTokenHash(token, hash), true);
    assert.strictEqual(rssCrypto.verifyTokenHash(token + "x", hash), false);
    assert.strictEqual(rssCrypto.verifyTokenHash("", hash), false);
    assert.strictEqual(rssCrypto.verifyTokenHash(token, "not-a-hash"), false);
  });

  await test("crypto: AES-256-GCM cookie encryption round-trip, tamper & AAD rejection", () => {
    const cookies = { auth_token: "secret-auth-123", ct0: "csrf-456", twid: "u%3D1" };
    const aad = rssCrypto.hashToken("some-feed-token");
    const env = rssCrypto.encryptCookies(cookies, testSecret, aad);
    assert.strictEqual(env.v, 1);
    assert.notStrictEqual(env.ct.includes("secret-auth-123"), true);

    const decoded = rssCrypto.decryptCookies(env, testSecret, aad);
    assert.deepStrictEqual(decoded, cookies);

    // Wrong AAD fails authentication tag
    assert.throws(() => rssCrypto.decryptCookies(env, testSecret, "wrong-aad"));

    // Tampered ciphertext fails authentication tag
    const tamperedCt = Buffer.from(env.ct, "base64");
    tamperedCt[0] ^= 0xff;
    assert.throws(() =>
      rssCrypto.decryptCookies({ ...env, ct: tamperedCt.toString("base64") }, testSecret, aad)
    );
  });

  await test("x-graphql: parses note_tweet, t.co expansion, reposts, quotes, media, promoted & live", () => {
    const tweets = rssGraphql.parseHomeLatestResponse(makeSampleUrtResponse());
    assert.strictEqual(tweets.length, 5);

    const noteTweet = tweets.find((t) => t.id === "1001");
    assert.ok(noteTweet);
    assert.strictEqual(
      noteTweet.text,
      "Long post about Rust & compilers https://example.org/rust-post"
    );
    assert.strictEqual(noteTweet.media.length, 1);
    assert.strictEqual(noteTweet.media[0].url, "https://pbs.twimg.com/media/sample1.jpg");
    assert.ok(noteTweet.quoted && noteTweet.quoted.authorHandle === "bob");

    const rt = tweets.find((t) => t.id === "888");
    assert.ok(rt);
    assert.strictEqual(rt.isRetweet, true);
    assert.strictEqual(rt.repostedByHandle, "carol");
    assert.strictEqual(rt.authorHandle, "dave");
    assert.strictEqual(rt.publishedAtMs, Date.parse("Thu Dec 24 12:10:00 +0000 2026"));

    const ad = tweets.find((t) => t.id === "9999");
    assert.strictEqual(ad.isPromoted, true);

    const liveReply = tweets.find((t) => t.id === "1003");
    assert.strictEqual(liveReply.isLive, true);
    assert.strictEqual(liveReply.isReply, true);
  });

  await test("x-graphql: parses Relay HomeLatestTimelineQuery details, media_entities2, retweets & quotes", () => {
    const relayResp = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [
              {
                entries: [
                  {
                    entryId: "tweet-2001",
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            rest_id: "2001",
                            core: {
                              user_results: {
                                result: { core: { screen_name: "matthew", name: "Matthew" } },
                              },
                            },
                            details: {
                              created_at_ms: 1798123087000,
                              full_text: "Festive lobby photo https://t.co/abc123",
                              display_text_range: [0, 19],
                            },
                            legacy: {
                              conversation_id_str: "2001",
                              lang: "en",
                              quoted_status_permalink: { url: "https://t.co/qlink99" },
                            },
                            media_entities2: [
                              {
                                media_url_https: "https://pbs.twimg.com/media/lobby.jpg",
                                type: "photo",
                              },
                            ],
                            quoted_tweet_results: {
                              result: {
                                rest_id: "1999",
                                core: {
                                  user_results: {
                                    result: { core: { screen_name: "ship", name: "Ship" } },
                                  },
                                },
                                details: {
                                  created_at_ms: 1798120000000,
                                  full_text: "Original quote text https://t.co/qmedia1",
                                  display_text_range: [0, 19],
                                },
                                legacy: { conversation_id_str: "1999", lang: "en" },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                  {
                    entryId: "tweet-2002",
                    content: {
                      itemContent: {
                        tweet_results: {
                          result: {
                            rest_id: "2002",
                            core: {
                              user_results: {
                                result: { core: { screen_name: "reposter", name: "Reposter" } },
                              },
                            },
                            details: { created_at_ms: 1798123500000, full_text: "RT @orig: hi" },
                            legacy: {
                              conversation_id_str: "2002",
                              lang: "en",
                              retweeted_status_results: {
                                result: {
                                  rest_id: "1888",
                                  core: {
                                    user_results: {
                                      result: { core: { screen_name: "orig", name: "Original" } },
                                    },
                                  },
                                  details: {
                                    created_at_ms: 1798100000000,
                                    full_text: "Check https://t.co/site1",
                                  },
                                  url_entities: [
                                    { url: "https://t.co/site1", expanded_url: "https://example.com/ok" },
                                  ],
                                  legacy: { conversation_id_str: "1888", lang: "en" },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      },
    };
    const tweets = rssGraphql.parseHomeLatestResponse(relayResp);
    assert.strictEqual(tweets.length, 2);

    const photo = tweets.find((t) => t.id === "2001");
    assert.strictEqual(photo.text, "Festive lobby photo");
    assert.strictEqual(photo.createdAtMs, 1798123087000);
    assert.strictEqual(photo.media.length, 1);
    assert.strictEqual(photo.media[0].url, "https://pbs.twimg.com/media/lobby.jpg");
    assert.strictEqual(photo.quoted.text, "Original quote text");
    assert.strictEqual(photo.isReply, false);

    const rt = tweets.find((t) => t.id === "1888");
    assert.strictEqual(rt.isRetweet, true);
    assert.strictEqual(rt.repostedByHandle, "reposter");
    assert.strictEqual(rt.publishedAtMs, 1798123500000);
    assert.strictEqual(rt.text, "Check https://example.com/ok");
  });

  await test("x-graphql: falls back to next queryId on 404 and detects rotated ct0", async () => {
    const calls = [];
    const fakeFetch = async (url, init) => {
      calls.push(`${(init && init.method) || "GET"} ${url}`);
      if (url.includes("staleQueryId12345")) {
        return { status: 404, ok: false, headers: new Headers() };
      }
      const headers = new Headers();
      headers.set("set-cookie", "ct0=rotated_csrf_999; Path=/; Domain=.x.com; Secure");
      return {
        status: 200,
        ok: true,
        headers,
        async json() {
          return makeSampleUrtResponse();
        },
      };
    };

    const res = await rssGraphql.fetchHomeLatestTimeline({
      cookies: { auth_token: "a", ct0: "old_csrf" },
      clientGqlMeta: { queryId: "staleQueryId12345" },
      remoteGqlMeta: { queryId: "freshQueryId67890" },
      fetchImpl: fakeFetch,
    });
    assert.strictEqual(calls.length, 3);
    assert.ok(calls[0].startsWith("POST ") && calls[0].includes("staleQueryId12345"));
    assert.ok(calls[1].startsWith("GET ") && calls[1].includes("staleQueryId12345"));
    assert.ok(calls[2].includes("freshQueryId67890"));
    assert.strictEqual(res.rotatedCt0, "rotated_csrf_999");
    assert.strictEqual(res.tweets.length, 5);
  });

  await test("filters: promoted, live, whole-word + CJK keywords, languages, reposts & replies", () => {
    const tweets = rssGraphql.parseHomeLatestResponse(makeSampleUrtResponse());

    // Default filters hide promoted & live
    const def = rssFilters.applyFeedFilters(tweets, {});
    assert.deepStrictEqual(
      def.map((t) => t.id),
      ["888", "1001", "1004"]
    );

    // Whole-word keyword "cat" hides "The cat sat" (888), NOT "Category talk" (1003)
    const kw = rssFilters.applyFeedFilters(tweets, {
      hideLiveContent: false,
      hideKeywords: ["cat"],
    });
    assert.strictEqual(kw.some((t) => t.id === "888"), false);
    assert.strictEqual(kw.some((t) => t.id === "1003"), true);

    // CJK unspaced keyword "テクノロジー" matches inside Japanese sentence (1004)
    const cjk = rssFilters.applyFeedFilters(tweets, {
      hideKeywords: ["テクノロジー"],
    });
    assert.strictEqual(cjk.some((t) => t.id === "1004"), false);

    // Language filter ["en"] hides Japanese post (1004, even with legacy.lang="und")
    const enOnly = rssFilters.applyFeedFilters(tweets, {
      allowedLanguages: ["en"],
    });
    assert.deepStrictEqual(
      enOnly.map((t) => t.id),
      ["888", "1001"]
    );

    // includeReposts=false hides 888, includeReplies=false hides 1003
    const noRtOrReply = rssFilters.applyFeedFilters(tweets, {
      hideLiveContent: false,
      includeReposts: false,
      includeReplies: false,
    });
    assert.strictEqual(noRtOrReply.some((t) => t.id === "888"), false);
    assert.strictEqual(noRtOrReply.some((t) => t.id === "1003"), false);
    assert.strictEqual(noRtOrReply.some((t) => t.id === "1001"), true);
  });

  await test("xml: valid RSS 2.0, CDATA ]]> escaping, ETag, and session-expired item", () => {
    const tweets = rssFilters.applyFeedFilters(
      rssGraphql.parseHomeLatestResponse(makeSampleUrtResponse()),
      {}
    );
    const xml = rssXml.buildRssXml({
      feedUrl: "https://robin-evergreen.web.app/rss/abc123.xml",
      tweets,
      sessionExpired: true,
      expiredAtMs: Date.parse("Thu Dec 24 12:30:00 +0000 2026"),
      lastBuildMs: Date.parse("Thu Dec 24 12:30:00 +0000 2026"),
    });
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(xml.includes("<rss version=\"2.0\""));
    assert.ok(xml.includes("[Action Required] Reconnect your X session in Robin"));
    assert.ok(xml.includes("]]&gt; CDATA edge case"));
    assert.strictEqual(rssXml.escapeCdata("x]]>y"), "x]]]]><![CDATA[>y");
    assert.ok(xml.includes('media:content url="https://pbs.twimg.com/media/sample1.jpg"'));
    assert.ok(xml.includes("<dc:creator>Alice Dev (@alice)</dc:creator>"));

    const etag1 = rssXml.computeWeakEtag(xml);
    const etag2 = rssXml.computeWeakEtag(xml);
    assert.ok(etag1.startsWith('W/"'));
    assert.strictEqual(etag1, etag2);
  });

  await test("handlers: end-to-end create, public GET, ETag 304, filter update, rotate, expiry & delete", async () => {
    const db = makeFakeFirestore();
    let nowMs = Date.parse("Thu Dec 24 12:00:00 +0000 2026");
    let fetchMode = "ok";
    let fetchCount = 0;

    const fakeFetchTimeline = async ({ cookies }) => {
      fetchCount++;
      if (fetchMode === "expired") {
        throw new rssGraphql.XGraphQLError("SESSION_EXPIRED", "HTTP 401", 401);
      }
      return {
        tweets: rssGraphql.parseHomeLatestResponse(makeSampleUrtResponse()),
        rotatedCt0: cookies.ct0 === "csrf1" ? "csrf2" : null,
      };
    };

    const manageHandler = rssHandlers.createManageRssFeedHandler({
      getDb: () => db,
      verifyAppCheck: async (t) => {
        if (t !== "valid-appcheck") throw new Error("bad token");
      },
      getEncryptionKey: () => testSecret,
      fetchTimeline: fakeFetchTimeline,
      now: () => nowMs,
    });

    const getHandler = rssHandlers.createGetRssFeedHandler({
      getDb: () => db,
      getEncryptionKey: () => testSecret,
      fetchTimeline: fakeFetchTimeline,
      now: () => nowMs,
    });

    // Reject missing App Check
    const unauthRes = makeMockRes();
    await manageHandler(makeMockReq({ body: { action: "create" } }), unauthRes);
    assert.strictEqual(unauthRes.statusCode, 401);

    // Create feed
    const createRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck", host: "robin-evergreen.web.app" },
        body: {
          action: "create",
          cookies: { auth_token: "tok1", ct0: "csrf1" },
          filters: { hideKeywords: [], allowedLanguages: [] },
        },
      }),
      createRes
    );
    assert.strictEqual(createRes.statusCode, 200);
    const { feedToken, manageSecret, feedUrl } = createRes.body;
    assert.ok(feedToken && manageSecret && feedUrl.includes(feedToken));
    assert.strictEqual(fetchCount, 1);

    // Public GET serves cached RSS XML with privacy headers (no upstream refetch)
    const getRes1 = makeMockRes();
    await getHandler(makeMockReq({ method: "GET", path: `/rss/${feedToken}.xml` }), getRes1);
    assert.strictEqual(getRes1.statusCode, 200);
    assert.strictEqual(fetchCount, 1);
    assert.strictEqual(getRes1.headers["x-robots-tag"], "noindex, nofollow");
    assert.strictEqual(getRes1.headers["referrer-policy"], "no-referrer");
    assert.ok(getRes1.headers["content-type"].includes("application/rss+xml"));
    assert.ok(getRes1.body.includes("Alice Dev (@alice)"));

    // ETag 304 Not Modified
    const getRes304 = makeMockRes();
    await getHandler(
      makeMockReq({
        method: "GET",
        path: `/rss/${feedToken}.xml`,
        headers: { "If-None-Match": getRes1.headers.etag },
      }),
      getRes304
    );
    assert.strictEqual(getRes304.statusCode, 304);

    // Update filters dynamically hides Japanese post immediately on next GET
    const updateRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: {
          action: "updateFilters",
          feedToken,
          manageSecret,
          filters: { allowedLanguages: ["en"] },
        },
      }),
      updateRes
    );
    assert.strictEqual(updateRes.statusCode, 200);
    assert.strictEqual(updateRes.body.itemCount, 2);

    const getResFiltered = makeMockRes();
    await getHandler(makeMockReq({ method: "GET", path: `/rss/${feedToken}.xml` }), getResFiltered);
    assert.strictEqual(getResFiltered.statusCode, 200);
    assert.strictEqual(getResFiltered.body.includes("jpuser"), false);

    // Rotate link invalidates old link and preserves feed on new link
    const rotateRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: { action: "rotate", feedToken, manageSecret },
      }),
      rotateRes
    );
    assert.strictEqual(rotateRes.statusCode, 200);
    const newToken = rotateRes.body.feedToken;
    assert.notStrictEqual(newToken, feedToken);

    const oldGetRes = makeMockRes();
    await getHandler(makeMockReq({ method: "GET", path: `/rss/${feedToken}.xml` }), oldGetRes);
    assert.strictEqual(oldGetRes.statusCode, 404);

    // Advance time past 10m cache TTL and simulate X session expiration
    nowMs += 11 * 60 * 1000;
    fetchMode = "expired";
    const expiredGetRes = makeMockRes();
    await getHandler(makeMockReq({ method: "GET", path: `/rss/${newToken}.xml` }), expiredGetRes);
    assert.strictEqual(expiredGetRes.statusCode, 200);
    assert.strictEqual(fetchCount, 2);
    assert.ok(expiredGetRes.body.includes("[Action Required] Reconnect your X session in Robin"));
    assert.ok(expiredGetRes.body.includes("Alice Dev (@alice)"));

    // Delete feed removes doc and returns 404 on subsequent GET
    const deleteRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: { action: "delete", feedToken: newToken, manageSecret },
      }),
      deleteRes
    );
    assert.strictEqual(deleteRes.statusCode, 200);

    const afterDeleteRes = makeMockRes();
    await getHandler(makeMockReq({ method: "GET", path: `/rss/${newToken}.xml` }), afterDeleteRes);
    assert.strictEqual(afterDeleteRes.statusCode, 404);
  });

  await test("flipboard: cookie sanitization, magazine normalization, CSRF merge & customization fallback", async () => {
    const clean = rssFlipboard.sanitizeFlipboardCookies("userid=12345; webu_session=abc; bad=val\r\n");
    assert.ok(clean);
    assert.strictEqual(clean.cookieMap.userid, "12345");
    assert.strictEqual(clean.cookieMap.webu_session, "abc");
    assert.strictEqual(clean.cookieMap.bad, undefined);
    assert.strictEqual(rssFlipboard.sanitizeFlipboardCookies(""), null);

    const calls = [];
    const fakeFetch = async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      if (url.includes("/api/flipboard/userInfo")) {
        return {
          ok: true,
          status: 200,
          headers: { getSetCookie: () => [] },
          async json() {
            return {
              success: true,
              userInfo: {
                userid: "42",
                name: "Billy Lo",
                myServices: [{ service: "flipboard", screenname: "billylo" }],
                magazines: [
                  {
                    remoteid: "mag-1",
                    title: "Tech Reads",
                    magazineTarget: "flipboard/mag-1",
                    magazineVisibility: "private",
                    itemCount: 12,
                  },
                  {
                    remoteid: "mag-2",
                    title: "Public Picks",
                    magazineTarget: "flipboard/mag-2",
                    magazineVisibility: "public",
                    itemCount: 3,
                  },
                ],
                contributorMagazines: [
                  {
                    remoteid: "contrib-1",
                    title: "Group Mag",
                    magazineTarget: "flipboard/contrib-1",
                  },
                ],
              },
            };
          },
        };
      }
      if (url.includes("/api/token")) {
        return {
          ok: true,
          status: 200,
          headers: { getSetCookie: () => ["_csrfKey=csrf-cookie-val; Path=/; HttpOnly"] },
          async json() {
            return { success: true, token: "csrf-token-123" };
          },
        };
      }
      if (url.includes("/api/social/shareWithCustomization")) {
        // Simulate customization rejection to verify fallback to shareWithComment
        return {
          ok: true,
          status: 200,
          headers: { getSetCookie: () => [] },
          async json() {
            return { success: false, errormessage: "UNSUPPORTED" };
          },
        };
      }
      if (url.includes("/api/social/shareWithComment")) {
        return {
          ok: true,
          status: 200,
          headers: { getSetCookie: () => [] },
          async json() {
            return { success: true };
          },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const userRes = await rssFlipboard.fetchFlipboardUserAndMagazines({
      cookies: clean,
      fetchImpl: fakeFetch,
    });
    assert.strictEqual(userRes.user.screenname, "billylo");
    assert.strictEqual(userRes.magazines.length, 2); // excludes contributorMagazines
    assert.strictEqual(userRes.magazines[0].visibility, "private");
    assert.strictEqual(userRes.magazines[0].itemCount, 12);

    const tokenRes = await rssFlipboard.fetchFlipboardCsrfToken({
      cookies: clean,
      fetchImpl: fakeFetch,
    });
    assert.strictEqual(tokenRes.csrfToken, "csrf-token-123");
    assert.strictEqual(tokenRes.cookies.cookieMap._csrfKey, "csrf-cookie-val");

    const flipRes = await rssFlipboard.flipTweetToMagazine({
      cookies: tokenRes.cookies,
      csrfToken: tokenRes.csrfToken,
      magazineTarget: "flipboard/mag-1",
      tweet: {
        id: "1001",
        url: "https://x.com/alice/status/1001",
        authorHandle: "alice",
        authorName: "Alice Dev",
        isRetweet: true,
        repostedByHandle: "bob",
        text: "We are excited to release BrainToken, our multimodal neural tokenizer. One vocabulary for every brain signal: EEG, MEG, fMRI, and more! https://example.com/paper",
        media: [{ type: "photo", url: "https://pbs.twimg.com/media/sample1.jpg" }],
      },
      fetchImpl: fakeFetch,
    });
    assert.strictEqual(flipRes.ok, true);
    assert.strictEqual(flipRes.endpoint, "shareWithComment");
    const customCall = calls.find((c) => c.url.includes("shareWithCustomization"));
    assert.ok(customCall.headers.Cookie.includes("_csrfKey=csrf-cookie-val"));
    assert.ok(customCall.body.includes("_csrf=csrf-token-123"));
    assert.ok(customCall.body.includes("customizations="));
    assert.ok(customCall.body.includes("hasCustomTitle=true"));
    assert.ok(customCall.body.includes("isFlipExtension=true"));
    assert.ok(customCall.body.includes("title="));

    // Truncated mid-sentence title must NOT strip the start of the body
    const longSentence =
      "Watching a cheaper model first before routing to a frontier model ends up gaining 15.3 Route-AUC points over a router without the trajectory. Track cost per resolved issue.";
    const truncTitle = rssFlipboard.buildFlipTitle({
      authorName: "Kourosh",
      text: longSentence,
    });
    assert.ok(truncTitle.endsWith("…"));
    const fullBody = rssFlipboard.buildFlipComment(
      { authorName: "Kourosh", text: longSentence },
      truncTitle
    );
    assert.ok(fullBody.startsWith("Watching a cheaper model first"));

    // Retry transient HTTP 500 "Try again later" on shareWithCustomization before falling back
    let retryAttempts = 0;
    const retryBackoffs = [];
    const retryRes = await rssFlipboard.flipTweetToMagazine({
      cookies: tokenRes.cookies,
      csrfToken: tokenRes.csrfToken,
      magazineTarget: "flipboard/mag-1",
      tweet: {
        id: "1002",
        url: "https://x.com/dev/status/1002",
        authorName: "Dev",
        text: "Retry test post with a clean headline.",
      },
      backoffFn: async (ms) => {
        retryBackoffs.push(ms);
      },
      fetchImpl: async (url) => {
        if (url.includes("shareWithCustomization")) {
          retryAttempts++;
          if (retryAttempts === 1) {
            return {
              ok: false,
              status: 500,
              headers: { getSetCookie: () => [] },
              async json() {
                return { success: false, errormessage: "Try again later" };
              },
            };
          }
          return {
            ok: true,
            status: 200,
            headers: { getSetCookie: () => [] },
            async json() {
              return { success: true };
            },
          };
        }
        throw new Error(`Should not have fallen back to ${url}`);
      },
    });
    assert.strictEqual(retryRes.ok, true);
    assert.strictEqual(retryRes.endpoint, "shareWithCustomization");
    assert.strictEqual(retryAttempts, 2);
    assert.deepStrictEqual(retryBackoffs, [700]);

    // Verify clean magazine title & body (no @handle, no RT prefix, no raw URLs, no duplicate lead)
    const cleanTitle = rssFlipboard.buildFlipTitle({
      authorHandle: "BAAIBeijing",
      authorName: "BAAI",
      isRetweet: true,
      repostedByHandle: "AdinaYakup",
      text: "We're excited to release BrainToken, our multimodal neural tokenizer. One vocabulary for every brain signal: EEG, MEG, fMRI. https://huggingface.co/BAAI/BrainToken",
    });
    assert.strictEqual(cleanTitle, "We're excited to release BrainToken, our multimodal neural tokenizer.");
    assert.strictEqual(cleanTitle.includes("@"), false);
    assert.strictEqual(cleanTitle.includes("RT "), false);

    const cleanBody = rssFlipboard.buildFlipComment(
      {
        authorHandle: "BAAIBeijing",
        authorName: "BAAI",
        isRetweet: true,
        repostedByHandle: "AdinaYakup",
        text: "We're excited to release BrainToken, our multimodal neural tokenizer. One vocabulary for every brain signal: EEG, MEG, fMRI. https://huggingface.co/BAAI/BrainToken",
      },
      cleanTitle
    );
    assert.strictEqual(
      cleanBody,
      "One vocabulary for every brain signal: EEG, MEG, fMRI. — BAAI"
    );
    assert.strictEqual(cleanBody.includes("@"), false);
    assert.strictEqual(cleanBody.includes("RT "), false);
    assert.strictEqual(cleanBody.includes("https://"), false);
  });

  await test("flipboard: syncTweetsToFlipboardMagazine orders oldest-first, deduplicates & handles expiry", async () => {
    const flippedUrls = [];
    const fakeFetch = async (url, init) => {
      if (url.includes("/api/token")) {
        return {
          ok: true,
          status: 200,
          headers: { getSetCookie: () => [] },
          async json() {
            return { success: true, token: "tok" };
          },
        };
      }
      const m = /(?:^|&)url=([^&]+)/.exec(init.body || "");
      if (m) flippedUrls.push(decodeURIComponent(m[1]));
      return {
        ok: true,
        status: 200,
        headers: { getSetCookie: () => [] },
        async json() {
          return { success: true };
        },
      };
    };

    const tweets = [
      { id: "3", url: "https://x.com/a/status/3", authorHandle: "a", text: "Newest" },
      { id: "2", url: "https://x.com/a/status/2", authorHandle: "a", text: "Middle" },
      { id: "1", url: "https://x.com/a/status/1", authorHandle: "a", text: "Oldest" },
    ];
    const res1 = await rssFlipboard.syncTweetsToFlipboardMagazine({
      cookies: "userid=1; webu_session=xyz",
      magazineTarget: "flipboard/mag-1",
      tweets,
      alreadyFlippedIds: ["1"],
      fetchImpl: fakeFetch,
    });
    assert.strictEqual(res1.flippedCount, 2);
    assert.deepStrictEqual(flippedUrls, [
      "https://x.com/a/status/2",
      "https://x.com/a/status/3",
    ]);
    assert.deepStrictEqual(res1.updatedFlippedIds, ["1", "2", "3"]);

    // Second run with same tweets flips 0 items
    const res2 = await rssFlipboard.syncTweetsToFlipboardMagazine({
      cookies: "userid=1; webu_session=xyz",
      magazineTarget: "flipboard/mag-1",
      tweets,
      alreadyFlippedIds: res1.updatedFlippedIds,
      fetchImpl: fakeFetch,
    });
    assert.strictEqual(res2.flippedCount, 0);
  });

  await test("handlers: Flipboard list, connect, manual sync, rotate re-encrypt, schedule & disconnect", async () => {
    const db = makeFakeFirestore();
    let nowMs = Date.parse("Thu Dec 24 12:00:00 +0000 2026");
    let timelineTweets = rssGraphql.parseHomeLatestResponse(makeSampleUrtResponse());
    const syncedLog = [];

    const fakeFetchTimeline = async () => ({
      tweets: timelineTweets,
      rotatedCt0: null,
    });
    const fakeFetchFlipboardMagazines = async ({ cookies }) => {
      assert.ok(cookies && cookies.cookieHeader.includes("userid=42"));
      return {
        user: { userid: "42", screenname: "billylo", name: "Billy Lo" },
        magazines: [
          {
            id: "mag-1",
            title: "My X Following",
            magazineTarget: "flipboard/mag-1",
            visibility: "private",
            itemCount: 0,
            url: null,
          },
        ],
        cookies,
      };
    };
    const fakeSyncFlipboard = async ({ cookies, magazineTarget, tweets, alreadyFlippedIds }) => {
      assert.ok(cookies && cookies.cookieHeader.includes("userid=42"));
      const seen = new Set(alreadyFlippedIds || []);
      const fresh = tweets.filter((t) => !seen.has(t.id));
      syncedLog.push({ magazineTarget, ids: fresh.map((t) => t.id) });
      for (const t of fresh) seen.add(t.id);
      return {
        flippedCount: fresh.length,
        failedCount: 0,
        newlyFlippedIds: fresh.map((t) => t.id),
        updatedFlippedIds: Array.from(seen),
        sessionExpired: false,
        rateLimited: false,
        lastError: null,
      };
    };

    const encKey = "test-rss-encryption-secret-key-at-least-32-chars!!";
    const manageHandler = rssHandlers.createManageRssFeedHandler({
      getDb: () => db,
      verifyAppCheck: async () => ({ appId: "test-app" }),
      getEncryptionKey: () => encKey,
      fetchTimeline: fakeFetchTimeline,
      fetchFlipboardMagazines: fakeFetchFlipboardMagazines,
      syncFlipboard: fakeSyncFlipboard,
      flipboardEnabled: true,
      now: () => nowMs,
    });
    const disabledManageHandler = rssHandlers.createManageRssFeedHandler({
      getDb: () => db,
      verifyAppCheck: async () => ({ appId: "test-app" }),
      getEncryptionKey: () => encKey,
      fetchTimeline: fakeFetchTimeline,
      fetchFlipboardMagazines: fakeFetchFlipboardMagazines,
      syncFlipboard: fakeSyncFlipboard,
      now: () => nowMs,
    });
    const scheduleHandler = rssHandlers.createSyncFlipboardMagazinesHandler({
      getDb: () => db,
      getEncryptionKey: () => encKey,
      fetchTimeline: fakeFetchTimeline,
      syncFlipboard: fakeSyncFlipboard,
      now: () => nowMs,
    });

    // 1. Create RSS feed
    const createRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: {
          action: "create",
          cookies: { auth_token: "auth_tok_12345", ct0: "ct0_tok_12345" },
          filters: { includeReposts: true, includeReplies: true },
        },
      }),
      createRes
    );
    assert.strictEqual(createRes.statusCode, 200);
    let { feedToken, manageSecret } = createRes.body;

    // 2. Default handler has Flipboard disabled (returns 410)
    const disabledRes = makeMockRes();
    await disabledManageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: {
          action: "flipboardMagazines",
          feedToken,
          manageSecret,
          flipboardCookies: "userid=42; webu_session=abc",
        },
      }),
      disabledRes
    );
    assert.strictEqual(disabledRes.statusCode, 410);

    // 2b. List owned Flipboard magazines (when enabled)
    const magsRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: {
          action: "flipboardMagazines",
          feedToken,
          manageSecret,
          flipboardCookies: "userid=42; webu_session=abc",
        },
      }),
      magsRes
    );
    assert.strictEqual(magsRes.statusCode, 200);
    assert.strictEqual(magsRes.body.magazines.length, 1);
    assert.strictEqual(magsRes.body.magazines[0].title, "My X Following");

    // 3. Connect magazine (initial sync populates filtered tweets)
    const connectRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: {
          action: "flipboardConnect",
          feedToken,
          manageSecret,
          flipboardCookies: "userid=42; webu_session=abc",
          magazineTarget: "flipboard/mag-1",
        },
      }),
      connectRes
    );
    assert.strictEqual(connectRes.statusCode, 200);
    assert.strictEqual(connectRes.body.flippedCount, 3);
    assert.strictEqual(connectRes.body.flipboard.magazineTitle, "My X Following");
    assert.strictEqual(connectRes.body.flipboard.totalSyncedCount, 3);

    // 4. Rotate RSS token must re-encrypt Flipboard cookies so subsequent sync still works
    const rotateRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: { action: "rotate", feedToken, manageSecret },
      }),
      rotateRes
    );
    assert.strictEqual(rotateRes.statusCode, 200);
    feedToken = rotateRes.body.feedToken;

    // 5. Add a new tweet and advance time past 10m TTL -> scheduled sync flips only the new tweet
    nowMs += 31 * 60 * 1000;
    timelineTweets = [
      {
        id: "2001",
        url: "https://x.com/newdev/status/2001",
        authorHandle: "newdev",
        authorName: "New Dev",
        text: "Brand new post after 30 min",
        lang: "en",
        publishedAtMs: nowMs,
        isPromoted: false,
        isLive: false,
        isRetweet: false,
        isReply: false,
        media: [],
      },
      ...timelineTweets,
    ];
    const schedResult = await scheduleHandler();
    assert.strictEqual(schedResult.processed, 1);
    assert.strictEqual(schedResult.flippedTotal, 1);

    // 6. Status includes flipboard summary without leaking cookies
    const statusRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: { action: "status", feedToken, manageSecret },
      }),
      statusRes
    );
    assert.strictEqual(statusRes.statusCode, 200);
    assert.strictEqual(statusRes.body.flipboard.totalSyncedCount, 4);
    assert.strictEqual(statusRes.body.flipboard.encryptedCookies, undefined);

    // 7. Disconnect Flipboard removes magazine link while keeping RSS feed active
    const discRes = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: { action: "flipboardDisconnect", feedToken, manageSecret },
      }),
      discRes
    );
    assert.strictEqual(discRes.statusCode, 200);
    assert.strictEqual(discRes.body.disconnected, true);

    const statusAfter = makeMockRes();
    await manageHandler(
      makeMockReq({
        headers: { "X-Firebase-AppCheck": "valid-appcheck" },
        body: { action: "status", feedToken, manageSecret },
      }),
      statusAfter
    );
    assert.strictEqual(statusAfter.body.flipboard, null);
  });

  console.log(`\nAll ${passed} RSS feed tests passed!`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
