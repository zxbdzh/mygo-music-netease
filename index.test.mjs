import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";

let sequence = 0;
const response = (body, cookies = []) => ({
  ok: true, status: 200, json: async () => body, headers: { getSetCookie: () => cookies },
});

async function setup(handler, savedSession, settings = {}) {
  const storage = new Map(savedSession ? [["session", structuredClone(savedSession)]] : []);
  const prompts = [];
  const storageReads = [];
  globalThis.host = {
    storage: { get: (k) => { storageReads.push(k); return storage.get(k); }, set: (k, v) => storage.set(k, structuredClone(v)), remove: (k) => storage.delete(k) },
    crypto: {
      md5: (text) => createHash("md5").update(text).digest("hex"),
      aesEcbEncrypt: (key, text) => {
        const c = createCipheriv("aes-128-ecb", key, null);
        return Buffer.concat([c.update(text, "utf8"), c.final()]).toString("hex");
      },
    },
    signInPrompt: (prompt) => prompts.push(prompt),
    setting: (key) => settings[key],
  };
  globalThis.fetch = handler;
  const plugin = await import(`./index.js?test=${++sequence}`);
  return { plugin, storage, prompts, storageReads };
}

function decode(body) {
  const encrypted = new URLSearchParams(body).get("params");
  const c = createDecipheriv("aes-128-ecb", "e82ckenh8dichen8", null);
  const text = Buffer.concat([c.update(Buffer.from(encrypted, "hex")), c.final()]).toString();
  const [path, json, digest] = text.split("-36cd479b6b5-");
  assert.equal(digest, createHash("md5").update(`nobody${path}use${json}md5forencrypt`).digest("hex"));
  return { path, data: JSON.parse(json) };
}

const song = (id) => ({ id, name: `Song ${id}`, ar: [{ id: 5, name: "Artist" }], al: { id: 6, name: "Album" }, dt: 180000, fee: 1 });

// Each public search mapping must expose a template, not the full original or
// a fixed small picture that would also be used in Now Playing.
test("search provides sized artwork for tracks, albums, artists, playlists and shows", async () => {
  const picture = "http://p1.music.126.net/fixture.jpg";
  const track = { ...song(1), al: { id: 6, picUrl: picture }, ar: [{ id: 5, img1v1Url: picture }] };
  for (const [kind, key, item] of [
    ["tracks", "songs", track], ["albums", "albums", { id: 6, picUrl: picture }],
    ["artists", "artists", { id: 5, img1v1Url: picture }],
    ["playlists", "playlists", { id: 9, coverImgUrl: picture }],
    ["shows", "djRadios", { id: 8, picUrl: picture }],
  ]) {
    const { plugin } = await setup(async (url) => url.includes("cloudsearch")
      ? response({ code: 200, result: { [key]: [item] } })
      : response({ code: 200, songs: [track], privileges: [] }));
    const record = (await plugin.search({ query: "fixture", kind }))[kind][0];
    const images = kind === "tracks" ? [record.album.imageUrl, record.artists[0].imageUrl] : [record.imageUrl];
    for (const image of images) {
      const url = new URL(image);
      assert.equal(url.protocol, "https:", kind);
      assert.equal(url.searchParams.get("param"), "{size}y{size}", kind);
    }
  }
});

// Only the image CDN understands param; existing query values, fragments and
// non-CDN URLs must survive without redirecting their requests to another host.
test("artwork templates preserve query values and leave other URLs alone", async () => {
  const source = "https://p12.music.126.net/cover.jpg?quality=90&param=200y200&version=v2&param=800y800&label=a%20b&token=a%2Fb#cover";
  const unchanged = [
    "https://images.example/cover.jpg?param=200y200",
    "https://p1.music.126.net.example/cover.jpg",
    "https://m1.music.126.net/cover.jpg",
    "https://p1.music.126.net:8443/cover.jpg",
    "https://user:password@p1.music.126.net/cover.jpg",
    "file:///tmp/cover.jpg", "data:image/png;base64,fixture", "not a URL",
  ];
  const { plugin } = await setup(async () => response({ code: 200, result: {
    albums: [source, ...unchanged, "http://images.example/cover.jpg", "", null].map((picUrl, id) => ({ id, picUrl })),
  } }));
  const albums = (await plugin.search({ query: "fixture", kind: "albums" })).albums;
  const url = new URL(albums[0].imageUrl);
  assert.deepEqual(url.searchParams.getAll("param"), ["{size}y{size}"]);
  assert.equal(url.searchParams.get("quality"), "90");
  assert.equal(url.searchParams.get("version"), "v2");
  assert.equal(url.searchParams.get("label"), "a b");
  assert.equal(url.searchParams.get("token"), "a/b");
  assert.equal(url.hash, "#cover");
  assert.deepEqual(albums.slice(1, 1 + unchanged.length).map(album => album.imageUrl), unchanged);
  assert.deepEqual(albums.slice(-3).map(album => album.imageUrl), ["https://images.example/cover.jpg", "", ""]);
});

// Podcast episodes can have their own cover or fall back to their show; both
// routes need the same size contract as albums and playlist artwork.
test("podcast covers and episode fallbacks use sized artwork", async () => {
  const showPicture = "https://p2.music.126.net/show.jpg";
  const episodePicture = "https://p3.music.126.net/episode.jpg";
  const { plugin } = await setup(async (url) => url.includes("djradio/v2/get")
    ? response({ code: 200, data: { id: 8, picUrl: showPicture } })
    : response({ code: 200, programs: [
      { id: 1, coverUrl: episodePicture, mainSong: { id: 11 } },
      { id: 2, mainSong: { id: 12 } },
    ] }));
  const page = await plugin.show({ id: "8" });
  const covers = [page.show.imageUrl, ...page.episodes.map(episode => episode.album.imageUrl)];
  assert.deepEqual(covers.map(cover => new URL(cover).pathname), ["/show.jpg", "/episode.jpg", "/show.jpg"]);
  assert.ok(covers.every(cover => new URL(cover).searchParams.get("param") === "{size}y{size}"));
});

// Account and comment avatars pass through the host's image loader too.
test("account and comment avatars use the same artwork size contract", async () => {
  const picture = "https://p4.music.126.net/avatar.jpg";
  const { plugin } = await setup(async (url) => url.includes("account/get")
    ? response({ code: 200, profile: { userId: 8, nickname: "Fixture", avatarUrl: picture } })
    : response({ code: 200, comments: [{ commentId: 9, user: { nickname: "Fixture", avatarUrl: picture } }] }),
  { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  const account = await plugin.account();
  const page = await plugin.comments({ trackId: "1" });
  assert.equal(new URL(account.imageUrl).searchParams.get("param"), "{size}y{size}");
  assert.equal(new URL(page.comments[0].avatarUrl).searchParams.get("param"), "{size}y{size}");
});

// MyGo 0.1.6 holds its mutex while importing: top-level storage calls deadlock.
test("module initialization defers host storage until an action", async () => {
  const { plugin, storageReads } = await setup(async () => response({ code: 200 }));
  assert.deepEqual(storageReads, []);
  assert.equal(await plugin.account(), null);
  assert.deepEqual(storageReads, ["session"]);
});

// Details may return IDs in another order and correct search's stale privileges.
test("search preserves order, pages, and uses the account's detail privileges", async () => {
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("cloudsearch")) {
      assert.equal(new URL(url).searchParams.get("offset"), "30");
      return response({ code: 200, result: { songs: [song(1), song(2)], songCount: 90 } });
    }
    const { path, data } = decode(init.body);
    assert.equal(path, "/api/v3/song/detail");
    assert.deepEqual(JSON.parse(data.c), [{ id: 1 }, { id: 2 }]);
    return response({ code: 200, songs: [song(2), song(1)], privileges: [{ id: 1, st: 0, pl: 320000 }, { id: 2, st: 0, pl: 0 }] });
  });
  const result = await plugin.search({ query: "song", offset: 30 });
  assert.deepEqual(result.tracks.map((t) => [t.id, t.unavailable]), [["1", false], ["2", true]]);
  assert.equal(result.more, true);
});

// A playlist can contain only a preview of the actual track list.
test("playlist resolves trackIds beyond the preview and retains their order", async () => {
  const { plugin } = await setup(async (url) => url.includes("playlist/detail")
    ? response({ code: 200, playlist: { id: 9, name: "List", trackCount: 3, tracks: [song(3)], trackIds: [{ id: 3 }, { id: 2 }, { id: 1 }] } })
    : response({ code: 200, songs: [song(1), song(2), song(3)], privileges: [] }));
  assert.deepEqual((await plugin.playlist({ id: "9" })).tracks.map((t) => t.id), ["3", "2", "1"]);
});

// 平台的摘要可能落后于完整 ID 列表，不能让首屏上限截断后面的搜索。
test("playlist counts all IDs before slicing the preview and preserves totals without IDs", async () => {
  const trackIds = Array.from({ length: 1002 }, (_, i) => ({ id: i + 1 }));
  for (const [fields, total, loaded] of [
    [{ trackIds, trackCount: 999 }, 1002, 1000],
    [{ tracks: [song(1)], trackCount: 1200 }, 1200, 1],
  ]) {
    const { plugin } = await setup(async (url) => url.includes("/v6/playlist/detail")
      ? response({ code: 200, playlist: { id: 9, name: "List", description: "Original", ...fields } })
      : response({ code: 200, songs: [] }));
    const pl = await plugin.playlist({ id: "9" });
    assert.equal(pl.trackCount, total);
    assert.equal(pl.tracks.length, loaded);
    assert.equal(pl.description, "Original");
    if (!fields.trackIds) await assert.rejects(plugin.playlistTracks({ id: "9", offset: loaded }), /完整/);
  }
});

// 喜欢接口返回的是集合；固定歌单的 trackIds 才是用户看到的顺序。
test("playlist order follows cloud IDs and fetches only missing metadata", async () => {
  let order = [3, 1, 2];
  const batches = [];
  const { plugin } = await setup(async (url, init) => {
    const pl = { id: 21, creator: { userId: 8 }, specialType: 5, trackUpdateTime: 1234, trackCount: 3 };
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8 } });
    if (url.includes("user/playlist")) return response({ code: 200, playlist: [pl] });
    if (url.includes("/v6/playlist/detail")) return response({ code: 200, playlist: { ...pl, trackIds: order.map(id => ({ id })) } });
    if (url.includes("/song/detail")) {
      const ids = JSON.parse(decode(init.body).data.c).map(item => item.id);
      batches.push(ids);
      return response({ code: 200, songs: ids.map(song).reverse() });
    }
    throw new Error("unexpected request");
  }, { cookies: { MUSIC_U: "fixture" } });
  const [fixed] = await plugin.playlists();
  assert.ok(fixed.orderRevision);
  assert.deepEqual((await plugin.liked({})).tracks.map(tr => tr.id), ["3", "1", "2"]);
  const known = ["1", "2", "3"];
  order = [2, 3, 1];
  const sorted = await plugin.playlistOrder({ id: "21", known, liked: true });
  assert.deepEqual(sorted.ids, ["2", "3", "1"]);
  assert.deepEqual(sorted.tracks, []);
  order = [4, 1, 3];
  const replaced = await plugin.playlistOrder({ id: "21", known });
  assert.deepEqual(replaced.ids, ["4", "1", "3"]);
  assert.deepEqual(replaced.tracks.map(tr => tr.id), ["4"]);
  assert.deepEqual(batches, [[3, 1, 2], [4]]);
  for (order of [[1, 2], [1, 1, 2]]) {
    await assert.rejects(plugin.playlistOrder({ id: "21", known }));
  }
});

// 同一轮翻页只取一次 ID 列表；重新打开首屏、换号和成功写入必须重新取。
test("playlist pages reuse one detail snapshot without logging identities", async t => {
  const lines = [];
  t.mock.method(console, "info", line => lines.push(line));
  let details = 0;
  const { plugin } = await setup(async url => {
    if (url.includes("/v6/playlist/detail")) {
      details++;
      const id = Number(new URL(url).searchParams.get("id"));
      return response({ code: 200, playlist: { id, name: "private-title", trackIds: Array.from({ length: 1501 }, (_, i) => ({ id: 8000001 + i })) } });
    }
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 7 } });
    return response({ code: 200, songs: [] });
  }, { cookies: { MUSIC_U: "fixture-only" }, profile: { id: "7" } });
  const id = "7777777";
  const first = await plugin.playlist({ id });
  const next = await plugin.playlistTracks({ id, offset: 1000 });
  const last = await plugin.playlistTracks({ id, offset: 1500 });
  assert.deepEqual([first.tracks.length, next.tracks.length, last.tracks.length], [1000, 500, 1]);
  assert.equal(last.tracks[0].id, "8001501");
  assert.equal(details, 1);
  assert.equal(lines.filter(line => line.includes("op=playlist.detail via=network")).length, 1);
  assert.equal(lines.filter(line => line.includes("op=playlist.detail via=memory")).length, 2);
  assert.ok(lines.every(line => /^\[collection\] op=[a-z.]+ via=(network|joined|memory) offset=\d+ ok=(true|false) ms=\d+$/.test(line)));
  assert.doesNotMatch(lines.join(" "), /7777777|8001501|fixture-only|private-title|https?:/);
  await plugin.playlist({ id });
  assert.equal(details, 2);
  await plugin.addToPlaylist({ id, trackIds: ["7"] });
  await plugin.playlistTracks({ id, offset: 1500 });
  assert.equal(details, 3);
  plugin.signOut();
  await plugin.playlistTracks({ id, offset: 1500 });
  assert.equal(details, 4);
});

// 相同偏移的并发读取只合并详情，独立歌单不串用，失败不污染下一轮。
test("playlist concurrent pages share in-flight detail and retry failed reads", async () => {
  let requests = 0;
  const { plugin } = await setup(async url => {
    if (!url.includes("/v6/playlist/detail")) return response({ code: 200, songs: [] });
    if (++requests === 1) throw new Error("offline");
    const id = Number(new URL(url).searchParams.get("id"));
    return response({ code: 200, playlist: { id, trackIds: [{ id: 1 }, { id }, { id: id + 1 }] } });
  });
  const read = id => plugin.playlistTracks({ id, offset: 1 });
  await assert.rejects(read("17"));
  const pages = await Promise.all([read("17"), read("17"), read("27")]);
  assert.deepEqual(pages.map(p => p.tracks[0].id), ["17", "17", "27"]);
  assert.equal(requests, 3);
});

// 同时打开喜欢首屏并查询当前歌曲的红心时，共用同一份 ID 响应。
test("liked concurrent first page and hearts share one read", async () => {
  let reads = 0;
  const { plugin } = await setup(async url => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8 } });
    if (url.includes("like/get")) {
      reads++;
      return response({ code: 200, ids: [1, 2] });
    }
    return response({ code: 200, songs: [song(1), song(2)] });
  }, { cookies: { MUSIC_U: "fixture" } });
  await plugin.account();
  const [first, hearts] = await Promise.all([plugin.liked({ offset: 0 }), plugin.isLiked({ ids: ["1"] })]);
  assert.equal(first.total, 2);
  assert.equal(hearts["1"], true);
  assert.equal(reads, 1);
});

// 长歌单首屏只载入前一段；宿主按 offset 继续要时，批次从那里接着取。
test("playlistTracks continues from the offset and says when the list ends", async () => {
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("playlist/detail")) {
      return response({ code: 200, playlist: { id: 9, name: "List", trackCount: 3, tracks: [song(3)], trackIds: [{ id: 3 }, { id: 2 }, { id: 1 }] } });
    }
    const { data } = decode(init.body);
    assert.deepEqual(JSON.parse(data.c).map((s) => s.id), [2, 1]);
    return response({ code: 200, songs: [song(2), song(1)], privileges: [] });
  });
  const page = await plugin.playlistTracks({ id: "9", offset: 1 });
  assert.deepEqual(page.tracks.map((t) => t.id), ["2", "1"]);
  assert.equal(page.more, false);
});

// Previews and missing authorization must not be represented as full playback.
test("stream rejects previews, unavailable tracks and unexpected download hosts", async () => {
  for (const audio of [
    { id: 1, url: "https://m1.music.126.net/song.mp3", freeTrialInfo: { start: 0, end: 30 } },
    { id: 1, url: null, code: 404 },
    { id: 1, url: "https://unexpected.example/song.mp3" },
  ]) {
    const { plugin } = await setup(async () => response({ code: 200, data: [audio] }));
    await assert.rejects(plugin.stream({ id: "1" }), { code: "unavailable" });
  }
});

// Host quality names differ from NetEase's; CDN requests must never get cookies.
test("stream maps quality and keeps the session away from the CDN", async () => {
  const { plugin } = await setup(async (_url, init) => {
    const { data } = decode(init.body);
    assert.equal(data.level, "exhigh");
    assert.equal(data.header.MUSIC_U, "synthetic-session");
    return response({ code: 200, data: [{ id: 1, code: 200, url: "http://m1.music.126.net/song.mp3?token=audio%2Ftoken&expires=123", type: "mp3", level: "exhigh", size: 100, freeTrialInfo: null }] });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  const audio = await plugin.stream({ id: "1", quality: "high" });
  assert.equal(audio.url, "https://m1.music.126.net/song.mp3?token=audio%2Ftoken&expires=123");
  assert.equal(audio.quality, "high");
  assert.equal(audio.headers.Cookie, undefined);
});

// A late account response after sign-out must not resurrect persisted credentials.
test("sign-out wins over an in-flight account request", async () => {
  let finish;
  const { plugin, storage } = await setup(() => new Promise((resolve) => { finish = resolve; }), {
    cookies: { MUSIC_U: "synthetic-session" }, profile: null,
  });
  const pending = plugin.account();
  plugin.signOut();
  finish(response({ code: 200, profile: { userId: 8, nickname: "Fixture" } }));
  await assert.rejects(pending);
  assert.equal(await plugin.account(), null);
  assert.equal(storage.has("session"), false);
});

// A QR confirmation persists only accepted session cookies, not response metadata.
test("QR sign-in stores an approved session, restores it, then removes it on sign-out", async () => {
  const { plugin, storage, prompts } = await setup(async (url, init) => {
    if (url.includes("unikey")) return response({ code: 200, unikey: "synthetic-qr" });
    if (url.includes("qrcode/client/login")) return response({ code: 803 }, [
      "MUSIC_U=synthetic-session; Expires=Wed, 09 Jun 2027 10:18:14 GMT; Path=/; HttpOnly",
      "__csrf=synthetic-csrf; Path=/", "unrelated=ignored; Path=/",
    ]);
    assert.equal(init.headers.Cookie, "MUSIC_U=synthetic-session; __csrf=synthetic-csrf");
    return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
  });
  assert.equal((await plugin.signIn()).id, "8");
  assert.equal(prompts.some((p) => !!p.qr), true);
  assert.deepEqual(Object.keys(storage.get("session").cookies).sort(), ["MUSIC_U", "__csrf"]);
  assert.equal((await plugin.account()).name, "Fixture");
  plugin.signOut();
  assert.equal(await plugin.account(), null);
  assert.equal(storage.has("session"), false);
});

// Expired credentials must lead to a sign-in prompt instead of endless retries.
test("expired session is cleared; guest private actions require sign-in", async () => {
  const { plugin, storage } = await setup(async () => response({ code: 301 }), {
    cookies: { MUSIC_U: "synthetic-session" }, profile: null,
  });
  assert.equal(await plugin.account(), null);
  assert.equal(storage.has("session"), false);
  await assert.rejects(plugin.like({ id: "1", on: true }), { code: "signIn" });
  await assert.rejects(plugin.liked({ offset: 0 }), { code: "signIn" });
  assert.deepEqual(await plugin.playlists(), []);
});

// Missing details must still consume a slot in the host's offset-based pages.
test("search and liked keep missing IDs across partial and empty detail pages", async () => {
  const all = Array.from({ length: 60 }, (_, i) => i + 1);
  for (const kind of ["search", "liked"]) {
    for (const missingAll of [false, true]) {
      const offsets = [];
      const { plugin } = await setup(async (url, init) => {
        if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
        if (url.includes("cloudsearch")) {
          const offset = Number(new URL(url).searchParams.get("offset"));
          offsets.push(offset);
          return response({ code: 200, result: { songs: all.slice(offset, offset + 30).map(song), songCount: 60 } });
        }
        const { path, data } = decode(init.body);
        if (path === "/api/song/like/get") return response({ code: 200, ids: all });
        assert.equal(path, "/api/v3/song/detail");
        const ids = JSON.parse(data.c).map(x => x.id);
        const present = ids.filter(id => missingAll ? id > 30 : id !== 1);
        return response({ code: 200, songs: present.map(song), privileges: present.map(id => ({ id, st: 0, pl: 320000 })) });
      }, kind === "liked" ? { cookies: { MUSIC_U: "synthetic-session" }, profile: null } : undefined);
      const page = offset => kind === "search" ? plugin.search({ query: "song", offset }) : plugin.liked({ offset });
      const first = await page(0);
      assert.equal(first.tracks.length, 30);
      assert.equal(first.more, true);
      assert.equal(first.tracks[0].id, "1");
      assert.equal(first.tracks[0].unavailable, true);
      if (kind === "search") assert.equal(first.tracks[0].name, "Song 1");
      if (missingAll) assert.ok(first.tracks.every(track => track.unavailable));
      const second = await page(first.tracks.length);
      assert.equal(second.more, false);
      assert.deepEqual([...first.tracks, ...second.tracks].map(track => track.id), all.map(String));
      if (kind === "search") assert.deepEqual(offsets, [0, 30]);
    }
  }
});

// A successful response can revoke a session through Set-Cookie, not only code 301.
test("server cookie deletion clears persisted state and cannot return after reload", async () => {
  for (const cookie of [
    "MUSIC_U=deleted; Max-Age=0; Path=/",
    "MUSIC_U=deleted; Max-Age=-1; Path=/",
    "MUSIC_U=; Path=/",
    "MUSIC_U=deleted; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/",
  ]) {
    const { plugin, storage } = await setup(async () => response({ code: 200, result: [] }, [cookie]), {
      cookies: { MUSIC_U: "synthetic-old-session" }, profile: { id: "8", name: "Fixture" },
    });
    await assert.rejects(plugin.home(), { code: "signIn" });
    assert.equal(storage.has("session"), false);
    assert.equal(await plugin.account(), null);
    const restored = await setup(async (_url, init) => {
      assert.equal(init.headers.Cookie, undefined);
      return response({ code: 200, result: [] });
    }, storage.get("session"));
    await restored.plugin.home();
    assert.equal(await restored.plugin.account(), null);
  }
});

// A positive Max-Age overrides Expires and must persist the replacement cookie.
test("normal cookie renewal remains persisted", async () => {
  const { plugin, storage } = await setup(async () => response({ code: 200, result: [] }, [
    "MUSIC_U=synthetic-renewed; Max-Age=3600; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/",
  ]), { cookies: { MUSIC_U: "synthetic-old" }, profile: null });
  await plugin.home();
  assert.equal(storage.get("session").cookies.MUSIC_U, "synthetic-renewed");
});

// Concurrent requests share a single retry, using the same identity and quality.
test("stream recovers from one 460 without duplicating concurrent requests", async () => {
  for (const code of [460, -460]) {
    const requests = [];
    const { plugin } = await setup(async (_url, init) => {
      requests.push(decode(init.body).data);
      if (requests.length === 1) return response({ code });
      return response({ code: 200, data: [{ id: 1, code: 200, url: "https://m1.music.126.net/song.mp3", type: "mp3", freeTrialInfo: null }] });
    }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
    const [a, b] = await Promise.all([plugin.stream({ id: "1" }), plugin.stream({ id: "1" })]);
    assert.deepEqual(a, b);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].header.deviceId, requests[1].header.deviceId);
    assert.equal(requests[0].header.MUSIC_U, requests[1].header.MUSIC_U);
    assert.equal(requests[0].level, requests[1].level);
  }
});

// Persistent rejection stops after two attempts, and the failed promise isn't cached.
test("stream bounds persistent 460 retries and releases the in-flight entry", async () => {
  let calls = 0;
  const { plugin } = await setup(async () => {
    calls++;
    if (calls <= 2) return response({ code: -460 });
    return response({ code: 200, data: [{ id: 1, url: "https://m1.music.126.net/song.mp3", freeTrialInfo: null }] });
  });
  await assert.rejects(plugin.stream({ id: "1" }), { neteaseCode: -460 });
  assert.equal(calls, 2);
  assert.equal((await plugin.stream({ id: "1" })).type, "mp3");
  assert.equal(calls, 3);
});

// Signing out during backoff must prevent the retry from using another session.
test("sign-out cancels a scheduled playback retry", async (t) => {
  const timer = globalThis.setTimeout;
  let wake;
  let scheduled;
  const queued = new Promise(resolve => { scheduled = resolve; });
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    if (ms === 1000) { wake = fn; scheduled(); return 0; }
    return timer(fn, ms, ...args);
  });
  let calls = 0;
  const { plugin } = await setup(async () => { calls++; return response({ code: -460 }); });
  const playing = plugin.stream({ id: "1" });
  await queued;
  plugin.signOut();
  wake();
  await assert.rejects(playing, /账号状态已改变/);
  assert.equal(calls, 1);
});

// The retry must not turn permission errors or previews into playback successes.
test("stream does not retry expired authentication or trial audio", async () => {
  for (const body of [
    { code: 301 },
    { code: 200, data: [{ id: 1, url: "https://m1.music.126.net/song.mp3", freeTrialInfo: { start: 0, end: 30 } }] },
  ]) {
    let calls = 0;
    const { plugin } = await setup(async () => { calls++; return response(body); });
    await assert.rejects(plugin.stream({ id: "1" }));
    assert.equal(calls, 1);
  }
});

// Personal recommendations require a real session before making their requests.
test("guests can discover entries but private recommendations ask for sign-in", async () => {
  let calls = 0;
  const { plugin } = await setup(async () => { calls++; return response({ code: 200, result: [] }); });
  const home = await plugin.home();
  assert.ok(home.sections.some(section => section.links?.some(link => link.page === "daily")));
  // 入口拆成两组，单组最多五个，避免一行挤满。
  assert.equal(home.sections.find(section => section.title === "发现").links.length, 5);
  // 私人DJ 已归入漫游站，不再占首页「为你推荐」的卡片位。
  const recommends = home.sections.find(section => section.title === "为你推荐");
  assert.equal(recommends.links.length, 5);
  assert.equal(recommends.columns, 5);
  assert.ok(!recommends.links.some(link => link.page === "aidj"));
  assert.ok(home.sections.find(section => section.title === "更多").links.length > 0);
  const pages = home.sections.flatMap(section => section.links?.map(link => link.page) || []);
  for (const page of ["import", "newsongs", "newreleases", "albums:ALL:0", "plaza", "highquality:全部:0"]) {
    assert.ok(pages.includes(page), `home should link ${page}`);
  }
  const stations = await plugin.stations();
  // 四个漫游电台加私人DJ；私人DJ 不依赖个性化开关，放最后。
  assert.equal(stations.length, 5);
  assert.equal(stations.at(-1).id, "AIDJ");
  assert.ok(stations.slice(0, 4).every(station => station.description.includes("个性化服务")));
  for (const page of ["daily", "radar", "recommendations"]) await assert.rejects(plugin.browse({ page }), { code: "signIn" });
  await assert.rejects(plugin.stationNext({ id: "DEFAULT" }), { code: "signIn" });
  assert.equal(calls, 1);
});

// 首页入口打开就是歌曲列表时，用第一首的专辑封面当卡片图。
test("home shows the first track cover for list entries", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const cover = id => `http://p1.music.126.net/cover-${id}.jpg`;
  const songs = {
    5: { ...song(5), al: { id: 6, picUrl: cover(5) } },
    7: { ...song(7), al: { id: 6, picUrl: cover(7) } },
    9: { ...song(9), al: { id: 6, picUrl: cover(9) } },
  };
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("song/detail")) {
      const { data } = decode(init.body);
      return response({ code: 200, songs: JSON.parse(data.c).map(item => songs[item.id]), privileges: [] });
    }
    if (url.includes("aidj/content/rcmd/info")) return response({ code: 200, data: {
      aiDjResources: [{ type: "song", value: { songData: songs[9] } }],
    } });
    if (url.includes("personalized/newsong")) return response({ code: 200, result: [{ song: songs[7] }] });
    if (url.includes("sub/artist/new/works")) return response({ code: 200, data: {
      newWorks: [{ info: { songLists: [songs[5]] } }], hasMore: false,
    } });
    return response({ code: 200, result: [] });
  }, session);
  const home = await plugin.home();
  const links = home.sections.find(section => section.title === "为你推荐").links;
  const imageOf = title => links.find(link => link.title === title).imageUrl || "";
  assert.match(imageOf("推荐新音乐"), /cover-7/);
  assert.match(imageOf("关注新歌"), /cover-5/);
});

// 列表为空或接口失败时，入口退回文字样式，不显示占位图。
test("home leaves list entries without a cover when tracks are missing", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const { plugin } = await setup(async (url) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("aidj/content/rcmd/info")) return response({ code: 200, data: { aiDjResources: [] } });
    if (url.includes("sub/artist/new/works")) return response({ code: 500, message: "no" });
    return response({ code: 200, result: [] });
  }, session);
  const home = await plugin.home();
  const links = home.sections.find(section => section.title === "为你推荐").links;
  for (const title of ["推荐新音乐", "关注新歌"]) {
    assert.equal(links.find(link => link.title === title).imageUrl || "", "");
  }
});


// Daily songs and each FM mode use their own endpoint and account-aware details.
test("daily, radar, personalized playlists and continuous FM map to host capabilities", async () => {
  const modes = [];
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("playlist/detail")) {
      assert.equal(new URL(url).searchParams.get("id"), "3136952023");
      assert.match(init.headers.Cookie, /MUSIC_U=synthetic-session/);
      return response({ code: 200, playlist: { id: 3136952023, name: "Fixture Radar", trackCount: 2, trackIds: [{ id: 2 }, { id: 1 }] } });
    }
    if (url.includes("recommend/songs")) return response({ code: 200, data: { dailySongs: [song(2), song(1)] } });
    if (url.includes("recommend/resource")) return response({ code: 200, recommend: [{ id: 9, name: "Fixture Radar", trackCount: 2 }] });
    const { path, data } = decode(init.body);
    assert.equal(data.header.MUSIC_U, "synthetic-session");
    if (path === "/api/v1/radio/get") {
      modes.push(data.mode);
      assert.equal(data.limit, 3);
      return response({ code: 200, data: [song(2), song(1)] });
    }
    assert.equal(path, "/api/v3/song/detail");
    return response({ code: 200, songs: [song(1), song(2)], privileges: [{ id: 1, st: 0, pl: 320000 }, { id: 2, st: 0, pl: 320000 }] });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  const daily = await plugin.browse({ page: "daily" });
  assert.deepEqual(daily.sections[0].tracks.map(track => track.id), ["2", "1"]);
  assert.ok(daily.sections[0].tracks.every(track => !track.unavailable));
  const radar = await plugin.browse({ page: "radar" });
  assert.deepEqual(radar.sections[0].tracks.map(track => track.id), ["2", "1"]);
  const lists = await plugin.browse({ page: "recommendations" });
  assert.equal(lists.sections[0].playlists[0].id, "9");
  for (const id of ["DEFAULT", "FAMILIAR", "EXPLORE", "DEFAULT"]) {
    assert.deepEqual((await plugin.stationNext({ id })).map(track => track.id), ["2", "1"]);
  }
  assert.deepEqual(modes, ["DEFAULT", "FAMILIAR", "EXPLORE", "DEFAULT"]);
  await assert.rejects(plugin.stationNext({ id: "unknown" }), { code: "unsupported" });
});

// Heart mode seeds from the account's liked playlist and must move the
// service cursor forward instead of replaying the same batch.
test("heart mode seeds from the liked playlist and advances its cursor", async () => {
  const calls = [];
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("personalized/playlist")) return response({ code: 200, result: [] });
    if (url.includes("user/playlist")) {
      assert.equal(new URL(url).searchParams.get("uid"), "8");
      return response({ code: 200, playlist: [{ id: 21, specialType: 5, creator: { userId: 8 } }], more: false });
    }
    if (url.includes("playlist/detail")) {
      assert.equal(new URL(url).searchParams.get("id"), "21");
      return response({ code: 200, playlist: { id: 21, specialType: 5, creator: { userId: 8 }, trackIds: [{ id: 100 }, { id: 101 }] } });
    }
    const { path, data } = decode(init.body);
    if (path === "/api/playmode/intelligence/list") {
      calls.push(data);
      return response({ code: 200, data: [{ songInfo: song(calls.length === 1 ? 200 : 201) }] });
    }
    assert.equal(path, "/api/v3/song/detail");
    return response({ code: 200, songs: JSON.parse(data.c).map(item => song(item.id)), privileges: [] });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });

  const stations = await plugin.stations();
  assert.ok(stations.some(station => station.id === "HEART"), "heart mode is listed for the host");
  assert.deepEqual((await plugin.stationNext({ id: "HEART" })).map(track => track.id), ["200"]);
  assert.deepEqual((await plugin.stationNext({ id: "HEART" })).map(track => track.id), ["201"]);
  assert.deepEqual(calls.map(call => call.songId), ["100", "200"]);
  assert.equal(calls[0].startMusicId, "100");
  assert.equal(calls[0].playlistId, "21");
  assert.equal(calls[0].type, "fromPlayOne");
  assert.equal(calls[0].count, 1);
});

test("heart mode explains a missing liked playlist, a stalled batch and a signed-out listener", async () => {
  const empty = await setup(async (url) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("user/playlist")) return response({ code: 200, playlist: [{ id: 21, specialType: 5, creator: { userId: 8 } }], more: false });
    if (url.includes("playlist/detail")) return response({ code: 200, playlist: { id: 21, specialType: 5, creator: { userId: 8 }, trackIds: [] } });
    return response({ code: 500 });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  await assert.rejects(empty.plugin.stationNext({ id: "HEART" }), error => {
    assert.equal(error.code, "unavailable");
    assert.match(error.message, /喜欢一首歌/);
    return true;
  });

  let batches = 0;
  const stalled = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("user/playlist")) return response({ code: 200, playlist: [{ id: 21, specialType: 5, creator: { userId: 8 } }], more: false });
    if (url.includes("playlist/detail")) return response({ code: 200, playlist: { id: 21, specialType: 5, creator: { userId: 8 }, trackIds: [{ id: 100 }] } });
    const { path, data } = decode(init.body);
    if (path === "/api/playmode/intelligence/list") {
      batches++;
      return response({ code: 200, data: [{ songInfo: song(100) }] });
    }
    return response({ code: 200, songs: JSON.parse(data.c).map(item => song(item.id)), privileges: [] });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  assert.deepEqual((await stalled.plugin.stationNext({ id: "HEART" })).map(track => track.id), ["100"]);
  await assert.rejects(stalled.plugin.stationNext({ id: "HEART" }), error => {
    assert.equal(error.code, "unavailable");
    assert.match(error.message, /新的心动推荐/);
    return true;
  });
  assert.equal(batches, 2, "a repeated batch is not retried into the same cursor");

  const guest = await setup(async () => response({ code: 200, profile: null }));
  await assert.rejects(guest.plugin.stationNext({ id: "HEART" }), { code: "signIn" });
});

test("disabled personalization explains an empty radio batch and permits recovery", async () => {
  for (const mode of ["DEFAULT", "FAMILIAR", "EXPLORE"]) {
    let radioCalls = 0;
    let detailCalls = 0;
    let settingsCalls = 0;
    const { plugin } = await setup(async (url, init) => {
      if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
      if (url.includes("/user/setting")) {
        settingsCalls++;
        assert.match(init.headers.Cookie, /MUSIC_U=synthetic-session/);
        return response({ code: 200, setting: { personalServiceSetting: 2 } });
      }
      const { path, data } = decode(init.body);
      if (path === "/api/v1/radio/get") {
        assert.equal(data.mode, mode);
        radioCalls++;
        return response({ code: 200, data: radioCalls === 1 ? [] : [song(1)] });
      }
      assert.equal(path, "/api/v3/song/detail");
      detailCalls++;
      return response({ code: 200, songs: [song(1)], privileges: [{ id: 1, st: 0, pl: 320000 }] });
    }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });

    await assert.rejects(plugin.stationNext({ id: mode }), error => {
      assert.equal(error.code, "unavailable");
      assert.match(error.message, /个性化服务/);
      return true;
    });
    assert.equal(radioCalls, 1);
    assert.equal(detailCalls, 0);
    assert.equal(settingsCalls, 1);
    assert.notEqual(await plugin.account(), null);
    assert.deepEqual((await plugin.stationNext({ id: mode })).map(track => track.id), ["1"]);
    assert.equal(radioCalls, 2);
    assert.equal(detailCalls, 1);
    assert.equal(settingsCalls, 1);
  }
});

test("other empty radio batches remain retryable when the setting is enabled or unknown", async () => {
  for (const preferences of [
    { code: 200, setting: { personalServiceSetting: 0 } },
    { code: 200, setting: {} },
    { code: 500 },
  ]) {
    const { plugin } = await setup(async (url, init) => {
      if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
      if (url.includes("/user/setting")) return response(preferences);
      assert.equal(decode(init.body).path, "/api/v1/radio/get");
      return response({ code: 200, data: [] });
    }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
    assert.deepEqual(await plugin.stationNext({ id: "DEFAULT" }), []);
    assert.notEqual(await plugin.account(), null);
  }
});

test("radio and diagnostic authentication failures keep their sign-in error", async () => {
  for (const failingEndpoint of ["radio", "settings"]) {
    const { plugin } = await setup(async (url, init) => {
      if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
      if (url.includes("/user/setting")) return response({ code: 301 });
      assert.equal(decode(init.body).path, "/api/v1/radio/get");
      return response(failingEndpoint === "radio" ? { code: 301 } : { code: 200, data: [] });
    }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });

    await assert.rejects(plugin.stationNext({ id: "DEFAULT" }), { code: "signIn" });
    assert.equal(await plugin.account(), null);
  }
});

// The host must recognize NetEase's built-in liked playlist without losing ownership.
test("fixed playlist mapping preserves ownership across lists and detail", async () => {
  const fixtures = [
    { id: 21, specialType: 5, creator: { userId: 7 }, expectedFixed: true, expectedMine: true },
    { id: 22, specialType: "5", creator: { userId: 8 }, subscribed: true, expectedFixed: true, expectedMine: false },
    { id: 23, specialType: 0, creator: { userId: 7 }, expectedFixed: false, expectedMine: true },
    { id: 24, creator: { userId: 8 }, subscribed: true, expectedFixed: false, expectedMine: false },
  ];
  const { plugin } = await setup(async (url) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 7, nickname: "Fixture" } });
    if (url.includes("user/playlist")) return response({ code: 200, playlist: fixtures, more: false });
    if (url.includes("playlist/detail")) {
      const id = Number(new URL(url).searchParams.get("id"));
      return response({ code: 200, playlist: { ...fixtures.find(p => p.id === id), trackIds: [] } });
    }
    throw new Error(`Unexpected request: ${url}`);
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "7", name: "Fixture" } });
  const lists = await plugin.playlists();
  assert.equal(lists.length, fixtures.length);
  for (const [i, source] of fixtures.entries()) {
    for (const mapped of [lists[i], await plugin.playlist({ id: String(source.id) })]) {
      assert.equal(mapped.fixed, source.expectedFixed, `fixed for ${source.id}`);
      assert.equal(mapped.mine, source.expectedMine, `mine for ${source.id}`);
      assert.equal(mapped.saved, !!source.subscribed, `saved for ${source.id}`);
    }
  }
});

// Word-timed lyrics come only from the desktop endpoint, and only signed in.
test("lyrics return word-timed lines for a signed-in listener without touching the web endpoint", async () => {
  let sawWeb = false;
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("/eapi/")) {
      const { path, data } = decode(init.body);
      assert.equal(path, "/api/song/lyric/v1");
      assert.equal(data.header.MUSIC_U, "synthetic-session");
      return response({
        code: 200,
        lrc: { lyric: "[00:01.00]hello world" },
        tlyric: { lyric: "[00:01.00]你好世界" },
        yrc: { lyric: "[1000,3000](1000,500,0)he(1500,500,0)llo(2000,1000,0) world" },
        ytlrc: { lyric: "[00:01.000]你好，世界" },
      });
    }
    sawWeb = true;
    return response({ code: 200, lrc: { lyric: "" }, tlyric: { lyric: "" } });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  const result = await plugin.lyrics({ id: "1" });
  assert.equal(sawWeb, false);
  const [line] = result.lines;
  assert.equal(line.start, 1000);
  assert.equal(line.end, 4000);
  assert.equal(line.text, "hello world");
  assert.equal(line.translation, "你好，世界");
  assert.deepEqual(line.words.map((word) => [word.start, word.end, word.text]), [
    [1000, 1500, "he"], [1500, 2000, "llo"], [2000, 3000, " world"],
  ]);
});

// No yrc in the answer, plain LRC stands, still without the web round trip.
test("lyrics fall back to the desktop endpoint's plain LRC when it has no yrc", async () => {
  const { plugin } = await setup(async (_url, init) => {
    const { path } = decode(init.body);
    assert.equal(path, "/api/song/lyric/v1");
    return response({ code: 200, lrc: { lyric: "[00:01.00]plain" }, tlyric: { lyric: "[00:01.00]纯文本" } });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  const result = await plugin.lyrics({ id: "1" });
  assert.equal(result.lines, undefined);
  assert.equal(result.lrc, "[00:01.00]plain");
  assert.equal(result.translation, "[00:01.00]纯文本");
});

// Signed out, the web endpoint answers and the desktop one stays fallback.
test("lyrics ask the web endpoint first when signed out, then the desktop endpoint if empty", async () => {
  const web = { lrc: { lyric: "[00:01.00]web line" }, tlyric: { lyric: "[00:01.00]网页歌词" } };
  const { plugin } = await setup(async (url) => {
    assert.ok(!url.includes("/eapi/"));
    return response({ code: 200, ...web });
  });
  const result = await plugin.lyrics({ id: "1" });
  assert.equal(result.lrc, "[00:01.00]web line");
  assert.equal(result.translation, "[00:01.00]网页歌词");

  const { plugin: fallback } = await setup(async (url, init) => {
    if (url.includes("/eapi/")) {
      const { path, data } = decode(init.body);
      assert.equal(path, "/api/song/lyric/v1");
      assert.equal(data.header.MUSIC_U, undefined);
      return response({ code: 200, lrc: { lyric: "[00:02.00]desktop line" }, tlyric: { lyric: "[00:02.00]桌面歌词" } });
    }
    return response({ code: 200, lrc: { lyric: "" }, tlyric: { lyric: "" } });
  });
  const empty = await fallback.lyrics({ id: "1" });
  assert.equal(empty.lrc, "[00:02.00]desktop line");
});

// A desktop service failure must not hide usable web lyrics.
test("lyrics regression: desktop non-auth failure falls back to web", async () => {
  for (const failure of ["network", "business"]) {
    const calls = [];
    const { plugin } = await setup(async (url) => {
      calls.push(url.includes("/eapi/") ? "desktop" : "web");
      if (url.includes("/eapi/")) {
        if (failure === "network") throw new Error("synthetic transport failure");
        return response({ code: 500 });
      }
      return response({ code: 200, lrc: { lyric: "[00:01.00]web original" }, tlyric: { lyric: "[00:01.00]网页翻译" } });
    }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
    assert.deepEqual(await plugin.lyrics({ id: "1" }), { lrc: "[00:01.00]web original", translation: "[00:01.00]网页翻译" });
    assert.deepEqual(calls, ["desktop", "web"]);
  }
});

// Web translation can be present even when only desktop has original lyrics.
test("lyrics regression: preserves web translation with desktop original", async () => {
  for (const yrc of [undefined, { lyric: "[1000,1000](1000,1000,0)original" }]) {
    const calls = [];
    const { plugin } = await setup(async (url) => {
      const desktop = url.includes("/eapi/");
      calls.push(desktop ? "desktop" : "web");
      return response(desktop
        ? { code: 200, lrc: { lyric: "[00:01.00]original" }, yrc }
        : { code: 200, lrc: { lyric: "" }, tlyric: { lyric: "[00:01.00]网页翻译" } });
    });
    const answer = await plugin.lyrics({ id: "1" });
    assert.equal(answer.lrc, "[00:01.00]original");
    assert.equal(answer.translation, "[00:01.00]网页翻译");
    if (yrc) assert.equal(answer.lines[0].translation, "网页翻译");
    assert.deepEqual(calls, ["web", "desktop"]);
  }
});

test("lyrics fallback never hides expired authentication or retries failed desktop", async () => {
  for (const code of [301, 500]) {
    let calls = 0;
    const { plugin } = await setup(async (url) => {
      calls++;
      return response(url.includes("/eapi/") ? { code } : { code: 200, lrc: { lyric: "" } });
    }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
    await assert.rejects(plugin.lyrics({ id: "1" }), code === 301 ? { code: "signIn" } : /500/);
    assert.equal(calls, code === 301 ? 1 : 2);
  }
});

// One overlapping page must not discard later subscriptions; repeated nonprogress stays bounded.
test("podcast pagination advances past one duplicate page but rejects a stalled feed", async () => {
  for (const stalled of [false, true]) {
    const offsets = [];
    const { plugin } = await setup(async (url) => {
      if (url.includes('account/get')) return response({ code: 200, profile: { userId: 8, nickname: 'Fixture' } });
      offsets.push(Number(new URL(url).searchParams.get('offset')));
      const i = offsets.length - 1;
      return response({ code: 200, djRadios: [{ id: !stalled && i === 2 ? 2 : 1 }], hasMore: stalled || i < 2 });
    }, { cookies: { MUSIC_U: 'synthetic-session' }, profile: null });
    if (stalled) {
      await assert.rejects(plugin.shows(), /完整的播客订阅列表/);
      assert.deepEqual(offsets, [0, 1, 2, 0]);
    } else {
      assert.deepEqual((await plugin.shows()).map(x => x.id), ['1', '2']);
      assert.deepEqual(offsets, [0, 1, 2]);
    }
  }
});

// 已经核实过的喜欢列表只修正自己的固定歌单，不影响收藏的其他人的歌单。
test("playlist cards use the current listener's liked count only", async () => {
  const { plugin } = await setup(async url => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8 } });
    if (url.includes("like/get")) return response({ code: 200, ids: [1, 2] });
    if (url.includes("user/playlist")) return response({ code: 200, playlist: [
      { id: 10, creator: { userId: 8 }, specialType: 5, trackCount: 1 },
      { id: 11, creator: { userId: 9 }, specialType: 5, trackCount: 4 },
      { id: 12, creator: { userId: 8 }, trackCount: 3 },
    ] });
    throw new Error("unexpected request");
  }, { cookies: { MUSIC_U: "fixture" } });
  await plugin.isLiked({ ids: ["1"] });
  assert.deepEqual((await plugin.playlists()).map(pl => pl.trackCount), [2, 4, 3]);
});

// 增删普通歌单不能清掉红心或打断在途批查；直接编辑本人喜欢歌单仍须刷新。
test("playlist edits invalidate hearts only for the listener's liked playlist", async () => {
  let reads = 0, release, started;
  const ready = new Promise(resolve => { started = resolve; });
  const { plugin } = await setup(async url => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8 } });
    if (url.includes("user/playlist")) return response({ code: 200, playlist: [
      { id: 10, creator: { userId: 8 }, specialType: 5 },
      { id: 12, creator: { userId: 8 } },
    ] });
    if (url.includes("playlist/manipulate/tracks")) return response({ code: 200 });
    if (url.includes("like/get")) {
      reads++;
      if (reads === 1) {
        started();
        return new Promise(resolve => { release = () => resolve(response({ code: 200, ids: [1] })); });
      }
      return response({ code: 200, ids: [] });
    }
    throw new Error("unexpected request");
  }, { cookies: { MUSIC_U: "fixture" } });
  await plugin.playlists();
  const hearts = () => plugin.isLiked({ ids: ["1"] });
  const pending = hearts();
  await ready;
  await plugin.addToPlaylist({ id: "12", trackIds: ["1"] });
  release();
  assert.deepEqual(await pending, { "1": true });
  await plugin.removeFromPlaylist({ id: "12", trackIds: ["1"] });
  assert.deepEqual(await hearts(), { "1": true });
  assert.equal(reads, 1);
  await plugin.removeFromPlaylist({ id: "10", trackIds: ["1"] });
  assert.deepEqual(await hearts(), { "1": false });
  assert.equal(reads, 2);
});

// 还没取回歌单列表时，写入的可能正是本人喜欢歌单，不能继续显示旧红心。
test("playlist writes before identifying the liked playlist recheck hearts", async () => {
  let ids = [];
  const { plugin } = await setup(async url => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8 } });
    if (url.includes("like/get")) return response({ code: 200, ids });
    if (url.includes("playlist/manipulate/tracks")) {
      ids = [1];
      return response({ code: 200 });
    }
    throw new Error("unexpected request");
  }, { cookies: { MUSIC_U: "fixture" } });
  const hearts = () => plugin.isLiked({ ids: ["1"] });
  assert.deepEqual(await hearts(), { "1": false });
  await plugin.addToPlaylist({ id: "10", trackIds: ["1"] });
  assert.deepEqual(await hearts(), { "1": true });
});

// 点红心只改变喜欢歌单，不能让其他歌单翻页时再拉一次详情。
test("like keeps ordinary playlist pages and refreshes the liked playlist", async () => {
  const details = [];
  const { plugin } = await setup(async url => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8 } });
    if (url.includes("user/playlist")) return response({ code: 200, playlist: [
      { id: 10, creator: { userId: 8 }, specialType: 5 },
    ] });
    if (url.includes("radio/like")) return response({ code: 200 });
    if (url.includes("v6/playlist/detail")) {
      const id = new URL(url).searchParams.get("id");
      details.push(id);
      return response({ code: 200, playlist: { id, trackIds: [{ id: 1 }] } });
    }
    throw new Error("unexpected request");
  }, { cookies: { MUSIC_U: "fixture" } });
  await plugin.playlists();
  const next = id => plugin.playlistTracks({ id, offset: 1 });
  await next("12");
  await next("10");
  await plugin.like({ id: "1", on: true });
  await next("12");
  await next("10");
  assert.deepEqual(details, ["12", "10", "10"]);
});

// 别处点过喜欢后，重新打开第一页要更新红心，后续翻页仍用同一批 ID。
test("liked first page refreshes cached hearts and rejects incomplete replies", async () => {
  let reads = 0;
  const { plugin } = await setup(async url => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8 } });
    if (url.includes("like/get")) {
      reads++;
      if (reads === 3) return response({ code: 200 });
      return response({ code: 200, ids: reads === 1 ? [1] : [2] });
    }
    return response({ code: 200, songs: [song(2)] });
  }, { cookies: { MUSIC_U: "synthetic-session" } });
  const hearts = () => plugin.isLiked({ ids: ["1", "2"] });
  assert.deepEqual(await hearts(), { 1: true, 2: false });
  const first = await plugin.liked({ offset: 0 });
  assert.equal(first.total, 1);
  assert.deepEqual(first.tracks.map(t => t.id), ["2"]);
  assert.deepEqual(await hearts(), { 1: false, 2: true });
  await plugin.liked({ offset: 1 });
  assert.equal(reads, 2);
  await assert.rejects(plugin.liked({ offset: 0 }), /喜欢/);
  assert.deepEqual(await hearts(), { 1: false, 2: true });
});

test("album detail uses the listener's saved state without blocking guest browsing", async () => {
  for (const saved of [true, false, null]) {
    let checks = 0;
    const { plugin } = await setup(async url => {
      if (url.includes("/album/detail/dynamic")) {
        checks++;
        assert.equal(new URL(url).searchParams.get("id"), "6");
        return response({ code: 200, isSub: saved });
      }
      return response({ code: 200, album: { id: 6 } });
    }, saved === null ? undefined : { cookies: { MUSIC_U: "synthetic-session" } });
    assert.equal((await plugin.album({ id: "6" })).album.saved, saved === true);
    assert.equal(checks, saved === null ? 0 : 1);
  }
});

// A response started before a successful like/unlike must not restore the old cache.
test("late liked-list reads cannot overwrite a successful like or unlike", async () => {
  for (const on of [true, false]) {
    let release, started;
    const ready = new Promise(resolve => { started = resolve; });
    let reads = 0;
    const { plugin } = await setup(async (url, init) => {
      if (url.includes('account/get')) return response({ code: 200, profile: { userId: 8, nickname: 'Fixture' } });
      const { path } = decode(init.body);
      if (path === '/api/radio/like') return response({ code: 200 });
      assert.equal(path, '/api/song/like/get');
      reads++;
      if (reads === 1) {
        started();
        return new Promise(resolve => { release = () => resolve(response({ code: 200, ids: on ? [] : [1] })); });
      }
      return response({ code: 200, ids: on ? [1] : [] });
    }, { cookies: { MUSIC_U: 'synthetic-session' }, profile: null });
    const pending = plugin.isLiked({ ids: ['1'] });
    await ready;
    await plugin.like({ id: '1', on });
    release();
    await assert.rejects(pending, /喜欢状态已更新/);
    assert.deepEqual(await plugin.isLiked({ ids: ['1'] }), { '1': on });
    assert.equal(reads, 2);
  }
});

test("cloud pages preserve private tracks without public detail lookup", async () => {
  const offsets = [];
  const { plugin } = await setup(async (url) => {
    if (url.includes('account/get')) return response({ code: 200, profile: { userId: 8, nickname: 'Fixture' } });
    assert.ok(url.includes('/api/v1/cloud/get'));
    const offset=Number(new URL(url).searchParams.get('offset'));offsets.push(offset);
    return response({code:200,data:[{songId:101+offset,songName:'Private',simpleSong:{id:101+offset,fee:1,ar:[],al:{}}}],hasMore:offset===0});
  },{cookies:{MUSIC_U:'synthetic-session'},profile:null});
  const first=await plugin.browse({page:'cloud:0'});
  assert.equal(first.sections[0].tracks[0].id,'101');
  assert.equal(first.sections[0].tracks[0].unavailable,false);
  assert.equal(first.sections[0].morePage,'cloud:1');
  assert.equal((await plugin.browse({page:'cloud:1'})).sections[0].morePage,'');
  assert.deepEqual(offsets,[0,1]);
});

test("weekly and all-time records use distinct server types and retain rank order", async () => {
  const types=[];
  const {plugin}=await setup(async url=>{
    if(url.includes('account/get'))return response({code:200,profile:{userId:8,nickname:'Fixture'}});
    const type=Number(new URL(url).searchParams.get('type'));types.push(type);
    return response({code:200,[type===1?'weekData':'allData']:[{playCount:12,song:song(2)},{playCount:3,song:song(1)}]});
  },{cookies:{MUSIC_U:'synthetic-session'},profile:null});
  for(const page of ['record:week','record:all'])assert.deepEqual((await plugin.browse({page})).sections[0].tracks.map(t=>t.id),['2','1']);
  // 排行接口的播放次数随曲目带给宿主。
  const [first]=(await plugin.browse({page:'record:week'})).sections[0].tracks;
  assert.equal(first.playCount,12);
  assert.deepEqual(types,[1,0,1]);
  assert.equal((await plugin.recent())[1].playCount,3);
});

test("hot comments and chronological pagination never skip or duplicate comments", async () => {
  const item=id=>({commentId:id,content:`C${id}`,likedCount:id,user:{}});
  const offsets=[];
  const {plugin}=await setup(async url=>{
    if(url.includes('/hotcomments/'))return response({code:200,hotComments:Array.from({length:20},(_,i)=>item(i+1))});
    const offset=Number(new URL(url).searchParams.get('offset'));offsets.push(offset);
    return response({code:200,comments:Array.from({length:Math.min(30,65-offset)},(_,i)=>item(offset+i+1)),total:65,more:offset+30<65});
  });
  const a=await plugin.comments({trackId:'1'});
  const [b,again]=await Promise.all([plugin.comments({trackId:'1',offset:30}),plugin.comments({trackId:'1',offset:30})]);
  const c=await plugin.comments({trackId:'1',offset:60});
  assert.deepEqual(a.comments.slice(0,20).map(x=>x.id),Array.from({length:20},(_,i)=>String(20-i)));
  assert.deepEqual(b.comments,again.comments);
  const ids=[...a.comments,...b.comments,...c.comments].map(x=>x.id);
  assert.equal(ids.length,65);assert.equal(new Set(ids).size,65);
  assert.deepEqual(offsets,[0,30,60]);assert.equal(c.more,false);
});

test("stream accepts supported AAC containers but still rejects trials", async () => {
  for(const type of ['m4a','mp4','aac']){
    const {plugin}=await setup(async()=>response({code:200,data:[{id:1,code:200,url:`https://m1.music.126.net/song.${type}`,type,freeTrialInfo:null}]}));
    assert.equal((await plugin.stream({id:'1'})).type,type);
    const {plugin:trial}=await setup(async()=>response({code:200,data:[{id:1,code:200,url:`https://m1.music.126.net/song.${type}`,type,freeTrialInfo:{start:0,end:30}}]}));
    await assert.rejects(trial.stream({id:'1'}),{code:'unavailable'});
  }
});

test("cloud and records require login and reject missing list payloads", async()=>{
 const {plugin:guest}=await setup(async()=>{throw Error('unexpected guest request');});
 for(const page of ['cloud:0','record:week','record:all'])await assert.rejects(guest.browse({page}),{code:'signIn'});
 const {plugin}=await setup(async url=>response(url.includes('account/get')?{code:200,profile:{userId:8,nickname:'Fixture'}}:{code:200}),{cookies:{MUSIC_U:'synthetic-session'},profile:null});
 for(const page of ['cloud:0','record:week','record:all'])await assert.rejects(plugin.browse({page}),/未返回有效/);
});

// A non-JSON server response is different from failure to connect; neither may expose its contents.
test("request diagnostics distinguish unreadable responses from network errors without leaking data", async()=>{
 const secret='synthetic-private-response';
 const {plugin}=await setup(async()=>({ok:true,status:200,json:async()=>{throw new SyntaxError(secret);},headers:{getSetCookie:()=>[]}}));
 await assert.rejects(plugin.search({query:'fixture'}),e=>e.message.includes('响应无法解析')&&!e.message.includes(secret)&&!e.message.includes('代理'));
 const {plugin:network}=await setup(async()=>{throw new Error(secret);});
 await assert.rejects(network.search({query:'fixture'}),e=>e.message.includes('网络')&&!e.message.includes(secret));
 const {plugin:http}=await setup(async()=>({ok:false,status:503}));
 await assert.rejects(http.search({query:'fixture'}),/HTTP 503/);
});

// The final retry must retain the exact refusal code for safe diagnostics.
test("persistent 460 diagnostics retain the sign of the service code", async()=>{
 const {plugin}=await setup(async()=>response({code:-460}));
 await assert.rejects(plugin.stream({id:'1'}),e=>e.neteaseCode===-460&&e.message.startsWith('[-460]'));
});

test("comment retry keeps its server cursor and a repeated page is bounded", async()=>{
 const item=id=>({commentId:id,content:`C${id}`,user:{}});
 let failed=false;const offsets=[];
 const {plugin}=await setup(async url=>{
  if(url.includes('/hotcomments/'))return response({code:200,hotComments:[]});
  const offset=Number(new URL(url).searchParams.get('offset'));offsets.push(offset);
  if(offset===30&&!failed){failed=true;throw Error('synthetic transport failure');}
  return response({code:200,comments:Array.from({length:30},(_,i)=>item(offset+i+1)),total:60,more:offset===0});
 });
 const first=await plugin.comments({trackId:'1'});
 await assert.rejects(plugin.comments({trackId:'1',offset:30}));
 const second=await plugin.comments({trackId:'1',offset:30});
 assert.equal(new Set([...first.comments,...second.comments].map(c=>c.id)).size,60);
 assert.deepEqual(offsets,[0,30,30]);
 let calls=0;
 const {plugin:stalled}=await setup(async url=>{
  if(url.includes('/hotcomments/'))return response({code:200,hotComments:[]});
  calls++;return response({code:200,comments:[item(1)],total:100,more:true});
 });
 await assert.rejects(stalled.comments({trackId:'1'}),/完整的评论列表/);
 assert.equal(calls,3);
});

// Requests started while a QR login is pending still belong to the old account.
test("QR account switch rejects old likes and playlists still in flight", async () => {
  for (const kind of ["likes", "playlists"]) {
    let release, started;
    const ready = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const { plugin } = await setup(async (url, init) => {
      if (url.includes("unikey")) return response({ code: 200, unikey: "synthetic-qr" });
      if (url.includes("qrcode/client/login")) return response({ code: 803 }, ["MUSIC_U=synthetic-new; Path=/"]);
      if (url.includes("account/get")) return response({ code: 200, profile: { userId: init.headers.Cookie.includes("synthetic-new") ? 9 : 8, nickname: "Fixture" } });
      started();
      await gate;
      return response(kind === "likes" ? { code: 200, ids: [1] } : { code: 200, playlist: [{ id: 1, name: "Old account" }], more: false });
    }, { cookies: { MUSIC_U: "synthetic-old" }, profile: null });
    await plugin.account();
    const login = plugin.signIn();
    const oldRequest = kind === "likes" ? plugin.isLiked({ ids: ["1"] }) : plugin.playlists();
    await ready;
    assert.equal((await login).id, "9");
    const rejected = assert.rejects(oldRequest, /账号状态已改变/);
    release();
    await rejected;
    assert.equal((await plugin.account()).id, "9");
  }
});

// The live endpoint can accept offset while repeating the same first page.
test("podcast repeated offsets recover only with a complete bounded prefix", async () => {
  for (const capped of [false, true]) {
    const calls=[];
    const all=Array.from({length:250},(_,i)=>({id:i+1,name:`Show ${i+1}`}));
    const {plugin}=await setup(async url=>{
      if(url.includes('account/get'))return response({code:200,profile:{userId:8}});
      const q=new URL(url).searchParams;
      const limit=Number(q.get('limit'));calls.push(limit);
      const items=all.slice(0,capped?100:limit);
      return response({code:200,djRadios:items,hasMore:items.length<all.length});
    },{cookies:{MUSIC_U:'synthetic-session'},profile:null});
    if(capped)await assert.rejects(plugin.shows(),/完整的播客订阅列表/);
    else assert.deepEqual((await plugin.shows()).map(s=>s.id),all.map(s=>String(s.id)));
    assert.ok(calls.length<=8);
    assert.ok(calls.every(limit=>limit<=2000));
  }
});

// The session can change after request() validates it but before its caller resumes.
test("stream completion rejects a sign-out queued while persisting its response", async () => {
  const {plugin,storage}=await setup(async()=>response({code:200,data:[{id:1,code:200,url:'https://m1.music.126.net/song.mp3',type:'mp3'}]}),{cookies:{MUSIC_U:'synthetic'},profile:null});
  const persist=host.storage.set;
  host.storage.set=(key,value)=>{persist(key,value);if(key==='session')queueMicrotask(()=>plugin.signOut());};
  const pending=[plugin.stream({id:'1'}),plugin.stream({id:'1'})];
  for(const outcome of await Promise.allSettled(pending)){
    assert.equal(outcome.status,'rejected');
    assert.match(outcome.reason.message,/账号状态已改变/);
  }
  assert.equal(storage.has('session'),false);
});

test("concurrent stream failures are shared and a later request starts fresh", async()=>{
  let calls=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  const {plugin}=await setup(async()=>{
    calls++;
    if(calls===1){await gate;throw Error('synthetic transport failure');}
    return response({code:200,data:[{id:1,code:200,url:'https://m1.music.126.net/song.mp3',type:'mp3'}]});
  });
  const pending=[plugin.stream({id:'1'}),plugin.stream({id:'1'})];
  release();
  const outcomes=await Promise.allSettled(pending);
  assert.equal(calls,1);
  assert.ok(outcomes.every(x=>x.status==='rejected'));
  assert.equal(outcomes[0].reason,outcomes[1].reason);
  assert.ok((await plugin.stream({id:'1'})).url);
  assert.equal(calls,2);
});

test("eapi requests pair the desktop User-Agent with the PC payload and host", async () => {
  let seenUrl = "";
  let seenHeaders = {};
  let seenPayload = null;
  const { plugin } = await setup(async (url, init) => {
    seenUrl = url;
    seenHeaders = init.headers;
    seenPayload = decode(init.body);
    return response({
      code: 200,
      data: [{ id: 1, code: 200, url: "https://m1.music.126.net/song.mp3", type: "mp3", level: "exhigh" }],
    });
  });
  await plugin.stream({ id: "1" });
  assert.ok(seenUrl.startsWith("https://interfacepc.music.163.com/eapi/"));
  assert.equal(seenPayload.data.header.os, "pc");
  assert.ok(seenHeaders["User-Agent"].includes("Windows NT 10.0"));
  assert.ok(seenHeaders["User-Agent"].includes(`NeteaseMusicDesktop/${seenPayload.data.header.appver}`));
  assert.ok(!seenHeaders["User-Agent"].includes("iPhone"));
});
// ---- 外部 LX 音源 ----
// 脚本与接口用保留域名；真实域名只出现在用户设置里。
const EXTERNAL_SCRIPT = "https://audio-source.test/api/script/lx?key=fixture-key";
const EXTERNAL_API = "https://audio-source.test/api";
const CDN = "https://m801.music.126.net";
const EXTERNAL_WY = 'const API_URL = "https://audio-source.test/api";\nconst API_KEY = "fixture-key";\nconst MUSIC_QUALITY = {"wy":["128k","320k","master"]};';
const EXTERNAL_TX_ONLY = 'const API_URL = "https://audio-source.test/api";\nconst MUSIC_QUALITY = {"tx":["128k","320k","flac"]};';
const externalSettings = { externalSourceEnabled: "true", externalSourceScript: EXTERNAL_SCRIPT };
const scriptReply = (body) => ({ ok: true, status: 200, text: async () => body, headers: { getSetCookie: () => [] } });
const FLAC_HEAD = [0x66, 0x4c, 0x61, 0x43, 0x00, 0x00, 0x00, 0x22];
const MP3_HEAD = [0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00];
const audioReply = (head, status = 206) => ({
  ok: status < 400, status,
  arrayBuffer: async () => Uint8Array.from(head).buffer,
  json: async () => ({}),
});
const officialReply = () => response({
  code: 200,
  data: [{ id: 1, code: 200, url: "https://m1.music.126.net/song.mp3", type: "mp3", level: "exhigh", size: 10, freeTrialInfo: null }],
});
// 一个播放器等价的路由：脚本、取地址、CDN 三段各回各的。
function externalRoute({ script = EXTERNAL_WY, payload = { code: 200, url: CDN + "/a.flac" }, media = () => audioReply(FLAC_HEAD), onRequest } = {}) {
  return async (url) => {
    const target = String(url);
    onRequest?.(target);
    if (target === EXTERNAL_SCRIPT) return scriptReply(script);
    if (target.startsWith(EXTERNAL_API + "/music/url")) return response(payload);
    if (target.startsWith(CDN)) return media(target);
    throw new Error("unexpected " + target);
  };
}

test("lossless asks the source for master and skips the official endpoint", async () => {
  let asked = "";
  const { plugin } = await setup(externalRoute({ onRequest: (u) => { if (u.includes("/music/url")) asked = u; } }), undefined, externalSettings);
  const audio = await plugin.stream({ id: "347230", quality: "lossless" });
  assert.match(asked, /quality=master/);
  assert.equal(audio.type, "flac");
  assert.equal(audio.quality, "lossless");
  assert.equal(audio.url, CDN + "/a.flac");
});

test("the container decides the type, not the requested quality", async () => {
  const { plugin } = await setup(externalRoute({ media: () => audioReply(MP3_HEAD) }), undefined, externalSettings);
  const audio = await plugin.stream({ id: "347230", quality: "lossless" });
  assert.equal(audio.type, "mp3");
  assert.equal(audio.quality, "high", "降档后不能仍标无损");
});

test("320k is reported as mp3", async () => {
  const { plugin } = await setup(externalRoute({ media: () => audioReply(MP3_HEAD) }), undefined, externalSettings);
  const audio = await plugin.stream({ id: "347230", quality: "high" });
  assert.equal(audio.type, "mp3");
  assert.equal(audio.quality, "high");
});

test("a dead media link falls back to the official endpoint", async () => {
  let official = 0;
  const route = externalRoute({ media: () => audioReply([], 403) });
  const { plugin } = await setup(async (url) => {
    if (String(url).includes("interfacepc")) official++;
    return String(url).includes("interfacepc") ? officialReply() : route(url);
  }, undefined, externalSettings);
  const audio = await plugin.stream({ id: "1", quality: "lossless" });
  assert.equal(official, 1);
  assert.equal(audio.type, "mp3");
});

test("script without wy falls back to the official endpoint", async () => {
  let official = 0;
  const route = externalRoute({ script: EXTERNAL_TX_ONLY });
  const { plugin } = await setup(async (url) => {
    if (String(url).includes("interfacepc")) { official++; return officialReply(); }
    return route(url);
  }, undefined, externalSettings);
  await plugin.stream({ id: "1", quality: "high" });
  assert.equal(official, 1);
});

test("a failing source falls back without touching the session", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: null };
  const route = externalRoute({ payload: { code: 500 } });
  const { plugin, storage } = await setup(async (url) => String(url).includes("interfacepc") ? officialReply() : route(url), session, externalSettings);
  const before = structuredClone(storage.get("session"));
  await plugin.stream({ id: "1", quality: "lossless" });
  assert.deepEqual(storage.get("session"), before);
});

test("the script is fetched once per URL", async () => {
  let pulled = 0;
  const route = externalRoute({ onRequest: (u) => { if (u === EXTERNAL_SCRIPT) pulled++; } });
  const { plugin } = await setup(route, undefined, externalSettings);
  await plugin.stream({ id: "1", quality: "lossless" });
  await plugin.stream({ id: "2", quality: "lossless" });
  assert.equal(pulled, 1);
});

// 主脚本不支持 wy 时，同一个播放请求要自动改问备用脚本。
test("the backup script answers when the primary cannot", async () => {
  const backup = "https://backup.test/script";
  const route = externalRoute({ script: EXTERNAL_TX_ONLY });
  const { plugin } = await setup(async url => {
    if (String(url) === backup) return scriptReply('const API_URL = "https://backup.test/api";\nconst MUSIC_QUALITY = {"wy":["flac"]};');
    if (String(url).startsWith("https://backup.test/api/music/url")) return response({ code: 200, url: CDN + "/b.flac" });
    if (String(url).startsWith(CDN)) return audioReply(FLAC_HEAD);
    return route(url);
  }, undefined, { ...externalSettings, externalSourceBackupScript: backup });
  const audio = await plugin.stream({ id: "347230", quality: "lossless" });
  assert.equal(audio.type, "flac");
  assert.equal(audio.url, CDN + "/b.flac");
});

// 备用服务按 LX 官方插件约定用 POST + musicId；GET 会 404。
test("post scripts are asked with a JSON body and musicId", async () => {
  const backup = "https://backup.test/script";
  let seen;
  const { plugin } = await setup(async (url, init) => {
    if (String(url) === backup) return scriptReply('const API_URL = "https://backup.test/api";\nconst handler = () => fetch(`${API_URL}/music/url`, { method: "POST", body: { musicId } });\nconst MUSIC_QUALITY = {"wy":["flac"]};');
    if (String(url).startsWith("https://backup.test/api/music/url")) {
      seen = { method: init.method, body: JSON.parse(init.body), key: init.headers["X-API-Key"] };
      return response({ code: 200, url: CDN + "/c.flac" });
    }
    if (String(url).startsWith(CDN)) return audioReply(FLAC_HEAD);
    throw new Error("unexpected " + url);
  }, undefined, { ...externalSettings, externalSourceScript: "", externalSourceBackupScript: backup });
  assert.equal((await plugin.stream({ id: "347230", quality: "lossless" })).type, "flac");
  assert.equal(seen.method, "POST");
  assert.deepEqual(seen.body, { source: "wy", musicId: "347230", quality: "master" });
});

// 主备都失败时只回落一次官方，不重复请求。
test("both scripts failing falls back to the official endpoint once", async () => {
  const backup = "https://backup.test/script";
  let official = 0;
  const { plugin } = await setup(async url => {
    if (String(url).includes("interfacepc")) { official++; return officialReply(); }
    if (String(url) === backup) return scriptReply('const API_URL = "https://backup.test/api";\nconst MUSIC_QUALITY = {"wy":["flac"]};');
    return response({ code: 500 });
  }, undefined, { ...externalSettings, externalSourceBackupScript: backup });
  await plugin.stream({ id: "1", quality: "lossless" });
  assert.equal(official, 1);
});

// 同一个地址恢复后应自动重拉，旧无时间戳缓存也不能永久遮住服务。
test("expired failures and legacy script caches reload without changing URL", async () => {
  let pulled = 0;
  const route = externalRoute();
  const { plugin, storage } = await setup(async url => {
    if (String(url) === EXTERNAL_SCRIPT && ++pulled === 1) throw new Error('offline');
    if (String(url).includes('interfacepc')) return officialReply();
    return route(url);
  }, undefined, externalSettings);
  await plugin.stream({ id: '1', quality: 'lossless' });
  const key = [...storage.keys()].find(key => key.startsWith('lx-script:'));
  assert.ok(key);
  assert.ok(storage.get(key).expiresAt - Date.now() <= 60000);
  await plugin.stream({ id: '1', quality: 'lossless' });
  assert.equal(pulled, 1);
  storage.get(key).expiresAt = 0;
  assert.equal((await plugin.stream({ id: '1', quality: 'lossless' })).type, 'flac');
  assert.equal(pulled, 2);
  storage.set(key, { v: 1, ok: false });
  await plugin.stream({ id: '1', quality: 'lossless' });
  assert.equal(pulled, 3);
});

test("a non-script response is rejected and falls back", async () => {
  const scriptUrl = EXTERNAL_API + "/music/url";
  let official = 0;
  const { plugin } = await setup(async (url) => {
    if (String(url) === scriptUrl) return response({ code: 200, url: CDN + "/x.flac" });
    if (String(url).includes("interfacepc")) official++;
    return officialReply();
  }, undefined, { externalSourceEnabled: "true", externalSourceScript: scriptUrl });
  await plugin.stream({ id: "1", quality: "high" });
  assert.equal(official, 1);
});

test("an internal address from the source is refused", async () => {
  let official = 0;
  const route = externalRoute({ payload: { code: 200, url: "http://127.0.0.1:1/x.mp3" } });
  const { plugin } = await setup(async (url) => {
    if (String(url).includes("interfacepc")) { official++; return officialReply(); }
    return route(url);
  }, undefined, externalSettings);
  await plugin.stream({ id: "1", quality: "high" });
  assert.equal(official, 1);
});

test("an http link from the source is upgraded to https", async () => {
  let seen = "";
  const route = externalRoute({ payload: { code: 200, url: "http://m801.music.126.net/d.flac" }, onRequest: (u) => { if (u.startsWith("https://m801")) seen = u; } });
  const { plugin } = await setup(route, undefined, externalSettings);
  const audio = await plugin.stream({ id: "347230", quality: "lossless" });
  assert.equal(audio.url, "https://m801.music.126.net/d.flac");
  assert.equal(seen, "https://m801.music.126.net/d.flac");
});

test("external source stops VIP-restricted tracks from being greyed out", async () => {
  for (const [enabled, expected] of [["false", true], ["true", false]]) {
    const { plugin } = await setup(async (url) => url.includes("cloudsearch")
      ? response({ code: 200, result: { songs: [song(1), song(2)], songCount: 2 } })
      : response({ code: 200, songs: [song(1), song(2)], privileges: [{ id: 1, st: 0, pl: 320000 }, { id: 2, st: 0, pl: 0 }] }),
      undefined, { externalSourceEnabled: enabled });
    const result = await plugin.search({ query: "song" });
    assert.deepEqual(result.tracks.map((t) => t.unavailable), [false, expected], enabled);
  }
});

// Likes stay on the web session with its csrf token; publishing goes through
// the desktop endpoint. Both use the same thread id the comment page reads.
test("comment likes carry the thread and csrf, and publishing uses the desktop path", async () => {
  const likes = [];
  const posts = [];
  let hotCalls = 0;
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("resource/hotcomments")) {
      hotCalls++;
      return response({ code: 200, hotComments: [{ commentId: 11, content: "hot", user: { nickname: "A" }, likedCount: 5 }] });
    }
    if (url.includes("/api/v1/comment/")) {
      likes.push({ url, form: new URLSearchParams(init.body) });
      return response({ code: 200 });
    }
    if (url.includes("163.com/api/v1/resource/comments/")) return response({ code: 200, comments: [], more: false, total: 1 });
    const { path, data } = decode(init.body);
    assert.equal(path, "/api/resource/comments/add");
    posts.push(data);
    return response({ code: 200, comment: {
      commentId: 99, content: data.content, user: { nickname: "Fixture" }, time: 1700000000000, likedCount: 0,
    } });
  }, { cookies: { MUSIC_U: "synthetic-session", __csrf: "fixture-csrf" }, profile: null });

  await plugin.comments({ trackId: "1" });
  assert.equal(hotCalls, 1);
  await plugin.likeComment({ trackId: "1", commentId: "11", on: true });
  assert.match(likes[0].url, /\/api\/v1\/comment\/like$/);
  assert.equal(likes[0].form.get("threadId"), "R_SO_4_1");
  assert.equal(likes[0].form.get("commentId"), "11");
  assert.equal(likes[0].form.get("csrf_token"), "fixture-csrf");
  await plugin.likeComment({ trackId: "1", commentId: "11", on: false });
  assert.match(likes[1].url, /\/api\/v1\/comment\/unlike$/);
  // A changed like count must not be served from the cached first page.
  await plugin.comments({ trackId: "1" });
  assert.equal(hotCalls, 2);

  const posted = await plugin.postComment({ trackId: "program:7:8", text: "  好听  " });
  assert.equal(posts[0].threadId, "A_DJ_1_7");
  assert.equal(posts[0].content, "好听");
  assert.equal(posted.id, "99");
  assert.equal(posted.text, "好听");
  await assert.rejects(plugin.postComment({ trackId: "1", text: "   " }), /不能为空/);
  await assert.rejects(plugin.likeComment({ trackId: "1", commentId: "abc", on: true }), /评论 ID/);
});

test("comment likes and posts ask a guest to sign in before any write", async () => {
  let wrote = 0;
  const { plugin } = await setup(async (url) => {
    if (url.includes("account/get")) return response({ code: 200, profile: null });
    wrote++;
    return response({ code: 200 });
  });
  await assert.rejects(plugin.likeComment({ trackId: "1", commentId: "11", on: true }), { code: "signIn" });
  await assert.rejects(plugin.postComment({ trackId: "1", text: "hi" }), { code: "signIn" });
  assert.equal(wrote, 0);
});

// Playlist management reuses the web session and csrf; reordering submits the
// whole id list to the same endpoint the add/remove calls use.
test("playlist create, rename, delete and reorder use their own endpoints", async () => {
  const calls = [];
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("playlist/detail")) {
      return response({ code: 200, playlist: { id: 21, trackCount: 3, trackIds: [{ id: 1 }, { id: 2 }, { id: 3 }] } });
    }
    const path = new URL(url).pathname;
    calls.push({ path, form: new URLSearchParams(init.body) });
    if (path.endsWith("/playlist/create")) {
      return response({ code: 200, id: 31, playlist: { id: 31, name: "New", creator: { userId: 8 } } });
    }
    return response({ code: 200 });
  }, { cookies: { MUSIC_U: "synthetic-session", __csrf: "fixture-csrf" }, profile: null });

  const created = await plugin.createPlaylist({ name: "  New  " });
  assert.equal(created.id, "31");
  assert.equal(created.name, "New");
  assert.equal(created.mine, true);
  assert.equal(calls[0].path, "/api/playlist/create");
  assert.equal(calls[0].form.get("name"), "New");
  assert.equal(calls[0].form.get("csrf_token"), "fixture-csrf");

  await plugin.renamePlaylist({ id: "21", name: "Renamed" });
  assert.equal(calls[1].path, "/api/playlist/update/name");
  assert.equal(calls[1].form.get("id"), "21");
  assert.equal(calls[1].form.get("name"), "Renamed");

  await plugin.deletePlaylist({ id: "21" });
  assert.equal(calls[2].path, "/api/playlist/remove");
  assert.equal(calls[2].form.get("ids"), "[21]");

  await plugin.movePlaylistTrack({ id: "21", from: 2, to: 0 });
  assert.equal(calls[3].path, "/api/playlist/manipulate/tracks");
  assert.equal(calls[3].form.get("op"), "update");
  assert.equal(calls[3].form.get("pid"), "21");
  assert.equal(calls[3].form.get("trackIds"), "[3,1,2]");

  await assert.rejects(plugin.movePlaylistTrack({ id: "21", from: 9, to: 0 }), /位置/);
  await assert.rejects(plugin.createPlaylist({ name: "   " }), /不能为空/);
  assert.equal(calls.length, 4);
});

test("playlist management asks a guest to sign in before any write", async () => {
  let wrote = 0;
  const { plugin } = await setup(async (url) => {
    if (url.includes("account/get")) return response({ code: 200, profile: null });
    wrote++;
    return response({ code: 200 });
  });
  for (const call of [
    () => plugin.createPlaylist({ name: "New" }),
    () => plugin.renamePlaylist({ id: "21", name: "Renamed" }),
    () => plugin.deletePlaylist({ id: "21" }),
    () => plugin.movePlaylistTrack({ id: "21", from: 0, to: 1 }),
  ]) await assert.rejects(call(), { code: "signIn" });
  assert.equal(wrote, 0);
});

// Saving, following and subscribing each have their own path and field names.
test("album, artist and show subscriptions use their own payload fields", async () => {
  const calls = [];
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    calls.push({ path: new URL(url).pathname, form: new URLSearchParams(init.body) });
    return response({ code: 200 });
  }, { cookies: { MUSIC_U: "synthetic-session", __csrf: "fixture-csrf" }, profile: null });

  await plugin.saveAlbum({ id: "6", on: true });
  assert.deepEqual([calls[0].path, calls[0].form.get("id")], ["/api/album/sub", "6"]);
  await plugin.saveAlbum({ id: "6", on: false });
  assert.equal(calls[1].path, "/api/album/unsub");
  await plugin.followArtist({ id: "5", on: true });
  assert.deepEqual([calls[2].path, calls[2].form.get("artistId"), calls[2].form.get("artistIds")],
    ["/api/artist/sub", "5", "[5]"]);
  await plugin.followArtist({ id: "5", on: false });
  assert.equal(calls[3].path, "/api/artist/unsub");
  await plugin.subscribeShow({ id: "8", on: true });
  assert.deepEqual([calls[4].path, calls[4].form.get("id")], ["/api/djradio/sub", "8"]);
  await plugin.subscribeShow({ id: "8", on: false });
  assert.equal(calls[5].path, "/api/djradio/unsub");
  assert.equal(calls[5].form.get("csrf_token"), "fixture-csrf");
});

// The plain GET only answers an empty shell, so the list is a form POST, and
// the service has answered with the array at either level.
test("saved albums posts a form and reads the list from either shape", async () => {
  const shapes = [
    { code: 200, hasMore: true, albums: [{ id: 6, name: "Album", picUrl: "https://p1.music.126.net/a.jpg" }] },
    { code: 200, data: { albums: [{ id: 7, name: "Album" }], hasMore: false } },
  ];
  for (const body of shapes) {
    const sent = [];
    const { plugin } = await setup(async (url, init) => {
      if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
      sent.push(new URLSearchParams(init.body));
      return response(body);
    }, { cookies: { MUSIC_U: "synthetic-session", __csrf: "fixture-csrf" }, profile: null });

    const page = await plugin.savedAlbums({ offset: 30 });
    assert.equal(page.albums[0].saved, true);
    assert.equal(page.albums.length, 1);
    assert.equal(sent[0].get("offset"), "30");
    assert.equal(sent[0].get("limit"), "30");
    assert.equal(sent[0].get("total"), "true");
    assert.equal(sent[0].get("csrf_token"), "fixture-csrf");
    assert.equal(page.more, body.hasMore ?? body.data.hasMore);
  }

  const { plugin: empty } = await setup(async (url) => url.includes("account/get")
    ? response({ code: 200, profile: { userId: 8, nickname: "Fixture" } })
    : response({ code: 200, unexpected: 1 }), { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  await assert.rejects(empty.savedAlbums({ offset: 0 }), /响应字段/);

  const { plugin: guest } = await setup(async () => response({ code: 200, profile: null }));
  await assert.rejects(guest.savedAlbums({ offset: 0 }), { code: "signIn" });
});

test("search suggestions stay plain strings and skip an empty query", async () => {
  let calls = 0;
  const { plugin } = await setup(async (url) => {
    calls++;
    assert.equal(new URL(url).searchParams.get("s"), "Fixture");
    return response({ code: 200, result: { allMatch: [{ keyword: "Fixture" }, {}, { keyword: "Fixture2" }] } });
  });
  assert.deepEqual(await plugin.suggest({ query: "  Fixture  " }), ["Fixture", "Fixture2"]);
  assert.deepEqual(await plugin.suggest({ query: "   " }), []);
  assert.equal(calls, 1);
});

// 相似歌曲匿名可用；接口固定回 5 首，详情再补一次权限标记。
test("similar returns guest-visible tracks from the fixed five-song endpoint", async () => {
  const picture = "http://p1.music.126.net/similar.jpg";
  const seed = { ...song(9), al: { id: 6, name: "Album", picUrl: picture }, ar: [{ id: 5, name: "Artist", img1v1Url: picture }] };
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("simiSong")) {
      // 不带 limit/offset：服务端都会忽略，只有种子 ID 生效。
      const query = new URL(url).searchParams;
      assert.equal(query.get("songid"), "347230");
      assert.equal(query.get("limit"), null);
      assert.equal(query.get("offset"), null);
      return response({ code: 200, songs: [seed] });
    }
    assert.equal(decode(init.body).path, "/api/v3/song/detail");
    return response({ code: 200, songs: [seed], privileges: [{ id: 9, st: 0, pl: 320000 }] });
  });
  const tracks = await plugin.similar({ id: "347230" });
  assert.deepEqual(tracks.map(track => track.id), ["9"]);
  assert.equal(tracks[0].unavailable, false);
  assert.equal(new URL(tracks[0].album.imageUrl).searchParams.get("param"), "{size}y{size}");
});

// 没有相似结果时返回空数组，不再请求歌曲详情；无效 ID 与上游错误照常抛出。
test("similar handles empty results and keeps validation and upstream errors", async () => {
  let detailCalls = 0;
  const { plugin } = await setup(async (url) => {
    if (url.includes("simiSong")) return response({ code: 200, songs: [] });
    detailCalls++;
    return response({ code: 200, songs: [], privileges: [] });
  });
  assert.deepEqual(await plugin.similar({ id: "347230" }), []);
  assert.equal(detailCalls, 0);
  await assert.rejects(plugin.similar({ id: "program:7:8" }), /无效的网易云音乐 ID/);

  const { plugin: failing } = await setup(async () => response({ code: 500 }));
  await assert.rejects(failing.similar({ id: "347230" }), /接口返回错误（500）/);
});

test("recent playback uses the weekly record list without a page wrapper", async () => {
  const { plugin } = await setup(async (url) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    const query = new URL(url).searchParams;
    assert.equal(query.get("uid"), "8");
    assert.equal(query.get("type"), "1");
    return response({ code: 200, weekData: [{ playCount: 3, song: song(2) }, { playCount: 1 }, { playCount: 2, song: song(1) }] });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  assert.deepEqual((await plugin.recent()).map(track => track.id), ["2", "1"]);

  const { plugin: guest } = await setup(async () => response({ code: 200, profile: null }));
  await assert.rejects(guest.recent(), { code: "signIn" });
});

// The ceiling only lowers what the player asks for; it never raises a lower ask.
test("the quality ceiling lowers the player's request and leaves a lower one alone", async () => {
  const levels = [];
  const { plugin } = await setup(async (url, init) => {
    const { path, data } = decode(init.body);
    assert.equal(path, "/api/song/enhance/player/url/v1");
    levels.push(data.level);
    return response({ code: 200, data: [{ id: Number(data.ids && JSON.parse(data.ids)[0]), code: 200, url: "https://m1.music.126.net/a.mp3", type: "mp3", freeTrialInfo: null }] });
  }, undefined, { qualityCeiling: "high" });
  await plugin.stream({ id: "1", quality: "lossless" });
  await plugin.stream({ id: "2", quality: "standard" });
  assert.deepEqual(levels, ["exhigh", "standard"]);
});

test("an unset ceiling keeps the player's own quality", async () => {
  const levels = [];
  const { plugin } = await setup(async (url, init) => {
    levels.push(decode(init.body).data.level);
    return response({ code: 200, data: [{ id: 1, code: 200, url: "https://m1.music.126.net/a.flac", type: "flac", level: "lossless", freeTrialInfo: null }] });
  });
  await plugin.stream({ id: "1", quality: "lossless" });
  assert.deepEqual(levels, ["lossless"]);
});

test("the master switch asks the external source for plain lossless instead", async () => {
  let asked = "";
  const route = externalRoute({ onRequest: (u) => { if (u.includes("/music/url")) asked = u; } });
  const { plugin } = await setup(route, undefined, { ...externalSettings, externalNoMaster: "true" });
  const audio = await plugin.stream({ id: "347230", quality: "lossless" });
  assert.match(asked, /quality=flac/);
  assert.equal(audio.type, "flac");
  assert.equal(audio.quality, "lossless");
});

test("saving a playlist uses the subscribe endpoints", async () => {
  const calls = [];
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    calls.push({ path: new URL(url).pathname, form: new URLSearchParams(init.body) });
    return response({ code: 200 });
  }, { cookies: { MUSIC_U: "synthetic-session", __csrf: "fixture-csrf" }, profile: null });
  await plugin.savePlaylist({ id: "9", on: true });
  assert.deepEqual([calls[0].path, calls[0].form.get("id")], ["/api/playlist/subscribe", "9"]);
  await plugin.savePlaylist({ id: "9", on: false });
  assert.equal(calls[1].path, "/api/playlist/unsubscribe");
  assert.equal(calls[1].form.get("csrf_token"), "fixture-csrf");
});

// Playback reporting must not throw: a failed report cannot interrupt the song.
test("played reports the start of a song to the client log host only when signed in", async () => {
  const seen = [];
  const { plugin } = await setup(async (url, init) => {
    seen.push({ url, body: decode(init.body) });
    return response({ code: 200 });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  await plugin.played({ id: "5" });
  assert.equal(seen[0].url, "https://clientlog.music.163.com/eapi/feedback/weblog");
  assert.equal(seen[0].body.path, "/api/feedback/weblog");
  const logs = JSON.parse(seen[0].body.data.logs);
  assert.equal(logs[0].action, "startplay");
  assert.equal(logs[0].json.id, "5");
  assert.equal(seen[0].body.data.header.os, "osx");

  await plugin.played({ id: "program:7:8" });
  assert.equal(seen.length, 1, "没有音频的节目不上报");

  const { plugin: guest } = await setup(async () => { throw new Error("guest must not report"); });
  await guest.played({ id: "5" });

  const { plugin: failing } = await setup(async () => response({ code: 500 }), { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  await failing.played({ id: "5" });
});

// Only a play that finished or got most of the way counts; a skip leaves the start play alone.
test("stopped reports a play that finished or ran most of the way", async () => {
  const seen = [];
  const { plugin } = await setup(async (url, init) => {
    seen.push({ url, body: decode(init.body) });
    return response({ code: 200 });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });

  await plugin.stopped({ id: "5", heard: 200000, duration: 200000, finished: true });
  assert.equal(seen[0].url, "https://clientlog.music.163.com/eapi/feedback/weblog");
  assert.equal(seen[0].body.path, "/api/feedback/weblog");
  let logs = JSON.parse(seen[0].body.data.logs);
  assert.equal(logs[0].action, "play");
  assert.equal(logs[0].json.id, "5");
  assert.equal(logs[0].json.time, 200);
  assert.equal(logs[0].json.end, "playend");
  assert.equal(seen[0].body.data.header.os, "osx");

  // 听过八成算有效播放，结束原因是被打断。
  await plugin.stopped({ id: "5", heard: 160000, duration: 200000, finished: false });
  logs = JSON.parse(seen[1].body.data.logs);
  assert.equal(logs[0].json.end, "interrupt");

  // 不足八成又没有播完：只留下 played 的开播记录。
  await plugin.stopped({ id: "5", heard: 30000, duration: 200000, finished: false });
  assert.equal(seen.length, 2, "未达有效播放门槛");

  // 节目没有音频 ID。
  await plugin.stopped({ id: "program:7:8", heard: 200000, duration: 200000, finished: true });
  assert.equal(seen.length, 2, "没有音频的节目不上报");

  // 时长未知时无法按比例判断，只有播完才算。
  await plugin.stopped({ id: "5", heard: 10000, duration: 0, finished: false });
  assert.equal(seen.length, 2, "时长未知时按未完成处理");

  const { plugin: guest } = await setup(async () => { throw new Error("guest must not report"); });
  await guest.stopped({ id: "5", heard: 200000, duration: 200000, finished: true });

  const { plugin: failing } = await setup(async () => response({ code: 500 }), { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  await failing.stopped({ id: "5", heard: 200000, duration: 200000, finished: true });
});





// P0 页面：新碟、歌单广场、推荐新音乐都应把接口数据映射成宿主可渲染的
// albums/playlists/tracks，并带上正确的翻页游标。
test("new albums page maps areas, albums and the offset cursor", async () => {
  const { plugin } = await setup(async (url) => {
    const query = new URL(url).searchParams;
    assert.equal(query.get("area"), "ZH");
    assert.equal(query.get("offset"), "30");
    return response({ code: 200, total: 40, albums: [
      { id: 12, name: "New Album", picUrl: "http://p1.music.126.net/a.jpg", artists: [{ id: 5, name: "Artist" }], publishTime: 1700000000000 },
      { id: 13, name: "Another", picUrl: "", artists: [], publishTime: 0 },
    ] });
  });
  const page = await plugin.browse({ page: "albums:ZH:30" });
  assert.equal(page.title, "新碟上架 · 华语");
  assert.deepEqual(page.sections[0].filters.map(link => link.page), ["albums:ALL:0", "albums:ZH:0", "albums:EA:0", "albums:KR:0", "albums:JP:0"]);
  assert.deepEqual(page.sections[0].filters.map(link => link.active), [false, true, false, false, false]);
  assert.deepEqual(page.sections[1].albums.map(album => album.id), ["12", "13"]);
  assert.equal(page.sections[1].morePage, "albums:ZH:32");
});

test("playlist plaza maps categories, playlists and the next offset", async () => {
  const { plugin } = await setup(async (url) => {
    if (url.includes("hottags")) return response({ code: 200, tags: [{ name: "华语" }, { name: "摇滚" }] });
    const query = new URL(url).searchParams;
    assert.equal(query.get("cat"), "全部");
    assert.equal(query.get("order"), "hot");
    assert.equal(query.get("offset"), "0");
    return response({ code: 200, more: true, playlists: [{ id: 9, name: "List", coverImgUrl: "", trackCount: 3 }] });
  });
  const page = await plugin.browse({ page: "plaza" });
  assert.equal(page.title, "歌单广场 · 全部");
  assert.deepEqual(page.sections[0].filters.map(link => link.page), ["plaza:%E5%85%A8%E9%83%A8:hot:0", "plaza:%E5%85%A8%E9%83%A8:new:0", "plaza-cats"]);
  assert.deepEqual(page.sections[0].filters.map(link => link.active), [true, false, undefined]);
  assert.deepEqual(page.sections[1].filters.map(link => link.page), ["plaza:%E5%8D%8E%E8%AF%AD:hot:0", "plaza:%E6%91%87%E6%BB%9A:hot:0"]);
  assert.deepEqual(page.sections[1].filters.map(link => link.active), [false, false]);
  assert.equal(page.sections[2].playlists[0].id, "9");
  assert.equal(page.sections[2].morePage, "plaza:%E5%85%A8%E9%83%A8:hot:1");
});

test("recommended new songs map through details for privileges", async () => {
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("personalized/newsong")) return response({ code: 200, result: [{ song: song(1) }] });
    const { path, data } = decode(init.body);
    assert.equal(path, "/api/v3/song/detail");
    assert.deepEqual(data.c, JSON.stringify([{ id: 1 }]));
    return response({ code: 200, songs: [song(1)], privileges: [{ id: 1, st: 0, pl: 320000 }] });
  });
  const page = await plugin.browse({ page: "newsongs" });
  assert.equal(page.title, "推荐新音乐");
  assert.deepEqual(page.sections[0].tracks.map(track => track.id), ["1"]);
  assert.equal(page.sections[0].tracks[0].unavailable, false);
});

test("followed artists' new songs flatten blocks and advance by publishTime", async () => {
  const starts = [];
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    const { path, data } = decode(init.body);
    if (path === "/api/sub/artist/new/works/song-mv/list/v2") {
      starts.push({ timestamp: data.startTimestamp, first: data.firstRequest });
      return response({ code: 200, data: {
        hasMore: true,
        newWorks: [{ publishTime: 111, info: { blockTitle: { artistName: "A" }, songLists: [song(1), song(2)] } }],
      } });
    }
    assert.equal(path, "/api/v3/song/detail");
    return response({ code: 200, songs: [song(1), song(2)], privileges: [] });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  const first = await plugin.browse({ page: "newreleases" });
  assert.deepEqual(first.sections[0].tracks.map(track => track.id), ["1", "2"]);
  assert.equal(first.sections[0].morePage, "newreleases:111");
  await plugin.browse({ page: "newreleases:111" });
  assert.deepEqual(starts.map(item => item.first), [true, false]);
  assert.equal(starts[1].timestamp, "111");
});

// 热搜榜把默认词和热搜词都映射成可点击的搜索页入口。
test("hot search lists the default keyword and hot words", async () => {
  const { plugin } = await setup(async (url) => {
    if (url.includes("hotsearchlist")) return response({ code: 200, data: [{ searchWord: "热搜词一" }, { searchWord: "晴天" }] });
    if (url.includes("defaultkeyword")) return response({ code: 200, data: { realkeyword: "网易云" } });
    return response({ code: 200 });
  });
  const page = await plugin.browse({ page: "hotsearch" });
  assert.equal(page.title, "热搜榜");
  assert.equal(page.subtitle, "默认搜索：网易云");
  assert.deepEqual(page.sections[0].links.map(link => link.page), ["searchq:%E7%BD%91%E6%98%93%E4%BA%91"]);
  assert.deepEqual(page.sections[1].links.map(link => link.page), ["searchq:" + encodeURIComponent("热搜词一"), "searchq:" + encodeURIComponent("晴天")]);
});

// 热搜词打开后按歌曲、歌手、专辑、歌单分组展示首批结果。
test("a hot search word shows grouped results", async () => {
  const { plugin } = await setup(async (url) => {
    const type = new URL(url).searchParams.get("type");
    if (type === "1") return response({ code: 200, result: { songs: [], songCount: 0 } });
    if (type === "100") return response({ code: 200, result: { artists: [{ id: 5, name: "A" }] } });
    if (type === "10") return response({ code: 200, result: { albums: [{ id: 6, name: "B" }] } });
    return response({ code: 200, result: { playlists: [{ id: 9, name: "C" }] } });
  });
  const page = await plugin.browse({ page: "searchq:" + encodeURIComponent("A B") });
  assert.equal(page.title, "搜索：A B");
  assert.deepEqual(page.sections.map(section => section.title), ["歌手", "专辑", "歌单"]);
  assert.deepEqual(page.sections.map(section => (section.artists || section.albums || section.playlists)[0].id), ["5", "6", "9"]);
});

// 历史日推先列日期，点进某天再取当天歌曲。
test("daily history lists dates and opens one day", async () => {
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("history/recent")) return response({ code: 200, data: { dates: ["2026-12-04", "2026-12-03"] } });
    if (url.includes("history/detail")) {
      assert.equal(new URL(url).searchParams.get("date"), "2026-12-04");
      return response({ code: 200, data: { songs: [song(1)] } });
    }
    const { path, data } = decode(init.body);
    assert.equal(path, "/api/v3/song/detail");
    assert.deepEqual(data.c, JSON.stringify([{ id: 1 }]));
    return response({ code: 200, songs: [song(1)], privileges: [] });
  });
  const page = await plugin.browse({ page: "daily-history" });
  assert.deepEqual(page.sections[0].links.map(link => link.title), ["2026-12-04", "2026-12-03"]);
  const day = await plugin.browse({ page: "daily-history:2026-12-04" });
  assert.deepEqual(day.sections[0].tracks.map(track => track.id), ["1"]);
});

// 没有黑胶或近期无记录时提示本地留档，而不是报错。
test("daily history explains an empty date list", async () => {
  const { plugin } = await setup(async () => response({ code: 200, data: { dates: [] } }));
  const page = await plugin.browse({ page: "daily-history" });
  assert.match(page.sections[0].empty, /本地记录/);
});

// 每日推荐打开即写入本地，历史页和详情离线可读。
test("daily recommendation is kept locally for history", async () => {
  const { plugin, storage } = await setup(async (url, init) => {
    if (url.includes("account")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("discovery/recommend/songs")) return response({ code: 200, data: { dailySongs: [song(1)] } });
    const { path } = decode(init.body);
    assert.equal(path, "/api/v3/song/detail");
    return response({ code: 200, songs: [song(1)], privileges: [] });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  const daily = await plugin.browse({ page: "daily" });
  assert.deepEqual(daily.sections[0].tracks.map(track => track.id), ["1"]);
  const stored = storage.get("dailyHistory");
  assert.equal(stored.days.length, 1);
  const date = stored.days[0].date;
  const history = await plugin.browse({ page: "daily-history" });
  assert.deepEqual(history.sections[0].links.map(link => link.title), [date]);
  const day = await plugin.browse({ page: "daily-history:" + date });
  assert.deepEqual(day.sections[0].tracks.map(track => track.id), ["1"]);
});

// 歌手分类保留地区和类型筛选，并用接口的 more 推进偏移。
test("artist categories page filters by area and type", async () => {
  const { plugin } = await setup(async (url) => {
    const query = new URL(url).searchParams;
    assert.equal(query.get("area"), "7");
    assert.equal(query.get("type"), "1");
    assert.equal(query.get("offset"), "30");
    return response({ code: 200, more: true, artists: [{ id: 5, name: "A", img1v1Url: "" }] });
  });
  const page = await plugin.browse({ page: "artists:7:1:30" });
  assert.equal(page.title, "歌手分类");
  assert.equal(page.sections[0].filters.find(link => link.active).title, "华语");
  assert.equal(page.sections[1].filters.find(link => link.active).title, "男歌手");
  assert.equal(page.sections[2].artists[0].id, "5");
  assert.equal(page.sections[2].morePage, "artists:7:1:31");
});

// 新歌速递按地区切换，歌曲自带 privilege 时直接映射。
test("new song express maps areas and inline privileges", async () => {
  const { plugin } = await setup(async (url) => {
    assert.equal(new URL(url).searchParams.get("areaId"), "96");
    return response({ code: 200, data: [{
      id: 2, name: "Song 2", duration: 180000,
      artists: [{ id: 5, name: "A" }], album: { id: 6, name: "B", picUrl: "http://p1.music.126.net/UeTuwE7pvjBpypWLudqukA==/1.jpg" },
      privilege: { st: 0, pl: 320000 },
    }, {
      id: 3, name: "Song 3", duration: 180000,
      artists: [{ id: 5, name: "A" }], album: { id: 7, name: "C", picUrl: "http://p1.music.126.net/abc==/2.jpg" },
      privilege: { st: 0, pl: 320000 },
    }] });
  });
  const page = await plugin.browse({ page: "topsongs:96" });
  assert.equal(page.title, "新歌速递 · 欧美");
  assert.equal(page.sections[0].filters.find(link => link.active).page, "topsongs:96");
  assert.equal(page.sections[1].tracks[0].id, "2");
  assert.equal(page.sections[1].tracks[0].unavailable, false);
  // 网易的默认占位封面留空，真实封面仍按尺寸模板请求。
  assert.equal(page.sections[1].tracks[0].album.imageUrl, "");
  assert.match(page.sections[1].tracks[1].album.imageUrl, /^https:\/\/p1\.music\.126\.net\/abc==\/2\.jpg\?param=.*size.*y/);
});

// 曲风浏览先列一级/二级标签，点进去看该曲风的四类内容。
test("style browsing lists tags and opens a style", async () => {
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("tag/list/get")) return response({ code: 200, data: [
      { tagId: 1000, tagName: "流行", childrenTags: [{ tagId: 1001, tagName: "华语流行" }] },
      { tagId: 2000, tagName: "摇滚" },
    ] });
    if (url.includes("style-tag/home/head")) return response({ code: 200, data: { name: "流行", desc: "流行描述" } });
    if (url.includes("style-tag/home/song")) return response({ code: 200, data: { songs: [song(1)] } });
    if (url.includes("style-tag/home/album")) return response({ code: 200, data: { albums: [{ id: 6, name: "B" }] } });
    if (url.includes("style-tag/home/playlist")) return response({ code: 200, data: { playlist: [{ id: 9, name: "C" }] } });
    if (url.includes("style-tag/home/artist")) return response({ code: 200, data: { artists: [{ id: 5, name: "A" }] } });
    const { path, data } = decode(init.body);
    assert.equal(path, "/api/v3/song/detail");
    assert.deepEqual(data.c, JSON.stringify([{ id: 1 }]));
    return response({ code: 200, songs: [song(1)], privileges: [] });
  });
  const page = await plugin.browse({ page: "styles" });
  assert.equal(page.title, "曲风浏览");
  assert.deepEqual(page.sections[0].links.map(link => link.page), ["style:1001"]);
  assert.deepEqual(page.sections[1].links.map(link => link.title), ["摇滚"]);
  const style = await plugin.browse({ page: "style:1000" });
  assert.equal(style.title, "流行");
  assert.equal(style.description, "流行描述");
  assert.deepEqual(style.sections.map(section => section.title), ["歌曲", "专辑", "歌单", "歌手"]);
  assert.equal(style.sections[0].tracks[0].id, "1");
});

// 每日风格推荐和私人 DJ 走登录态 eapi，只把歌曲资源映射成曲目。
test("daily style and private DJ pages use the signed-in account", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const { plugin } = await setup(async (url) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("homepage/category/daily/song/list")) return response({ code: 200, data: {
      tags: { tagVOList: [{ tagName: "学习" }] }, dailySongs: [{ id: 7 }],
    } });
    if (url.includes("aidj/content/rcmd/info")) return response({ code: 200, data: {
      tagName: "午后", aiDjResources: [
        { type: "song", value: { songData: song(9) } },
        { type: "audio", value: { audioList: [] } },
      ],
    } });
    return response({ code: 200, songs: [song(7), song(9)], privileges: [] });
  }, session);
  const daily = await plugin.browse({ page: "style-daily" });
  assert.equal(daily.title, "每日风格推荐");
  assert.match(daily.subtitle, /学习/);
  assert.deepEqual(daily.sections[0].tracks.map(track => track.id), ["7"]);
  const dj = await plugin.browse({ page: "aidj" });
  assert.equal(dj.title, "私人 DJ");
  // 第一块是开始持续播放的站卡，第二块才预览本轮曲目。
  assert.equal(dj.sections[0].stations[0].id, "AIDJ");
  assert.equal(dj.sections[1].tracks.length, 1);
  assert.equal(dj.sections[1].tracks[0].id, "9");
});

// 私人DJ 把主持语音按原顺序混排进曲目，直链只在登记过的会话里可播。
test("private DJ voices play through their remembered direct URL", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const voiceURL = "http://aidj.music.126.net/20261206/voice.mp3";
  const stamps = [];
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("aidj/content/rcmd/info")) {
      const { data } = decode(init.body);
      stamps.push(JSON.parse(data.extInfo).lastRequestTimestamp);
      return response({ code: 200, data: { tagName: "午后", aiDjResources: [
        { type: "song", value: { songData: { ...song(9), al: { id: 6, name: "Album", picUrl: "https://p1.music.126.net/9.jpg" } } } },
        { type: "audio", value: { audioList: [{ audioId: "voice-1", audioUrl: voiceURL, duration: 9.5, validTime: 3600, textType: "乐评" }] } },
        { type: "song", value: { songData: song(10) } },
      ] } });
    }
    return response({ code: 200, songs: [song(9), song(10)], privileges: [] });
  }, session);
  const page = await plugin.browse({ page: "aidj" });
  const tracks = page.sections[1].tracks;
  assert.deepEqual(tracks.map(track => track.id), ["9", "aidj:voice-1", "10"]);
  assert.equal(tracks[1].name, "私人 DJ·乐评");
  assert.equal(tracks[1].duration, 9500);
  // 语音没有自己的封面，借用相邻歌曲的专辑图。
  assert.match(tracks[1].album.imageUrl, /9\.jpg/);

  assert.equal((await plugin.stream({ id: "aidj:voice-1" })).url, "https://aidj.music.126.net/20261206/voice.mp3");

  // 语音不是歌曲：喜欢状态、歌词和评论都直接给空，不去请求歌曲接口。
  assert.deepEqual(await plugin.isLiked({ ids: ["aidj:voice-1"] }), { "aidj:voice-1": false });
  assert.deepEqual(await plugin.lyrics({ id: "aidj:voice-1" }), { lrc: "", translation: "" });
  assert.deepEqual(await plugin.comments({ trackId: "aidj:voice-1" }), { comments: [], total: 0, more: false });

  // 站模式每批推进时间戳，宿主播完一批会继续拿到下一批。
  const next = await plugin.stationNext({ id: "AIDJ" });
  assert.deepEqual(next.map(track => track.id), ["9", "aidj:voice-1", "10"]);
  assert.equal(stamps.length, 2);
  assert.ok(stamps[1] > stamps[0]);
});

// 听歌足迹把总时长、今日、周/月分布、排行、年度和最近周报放在一页。
test("listening footprint maps totals, ranks, years and the latest report", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const detailSong = id => ({
    ...song(id),
    ar: [{ id: 5, name: "Artist", img1v1Url: "https://p1.music.126.net/artist.jpg" }],
    al: { id: 6, name: "Album", picUrl: `https://p1.music.126.net/${id}.jpg` },
  });
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("song/detail")) {
      const { data } = decode(init.body);
      return response({ code: 200, songs: JSON.parse(data.c).map(item => detailSong(item.id)), privileges: [] });
    }
    if (url.includes("listen/data/total")) return response({ code: 200, data: { totalDuration: 3600 } });
    if (url.includes("listen/data/today/song/play/rank")) return response({ code: 200, data: { songDTOs: [
      { songId: 9, songName: "Song 9", artists: [{ artistId: 5, artistName: "Artist" }], picUrl: "https://p1.music.126.net/9.jpg" },
    ] } });
    if (url.includes("listen/data/song/play/rank")) return response({ code: 200, data: {
      type: "month", songItems: [
        { songId: 10, songName: "Song 10", albumName: "Album", playCount: 12, artists: [{ artistId: 5, artistName: "Artist" }] },
      ],
    } });
    if (url.includes("listen/data/realtime/report")) {
      const { data } = decode(init.body);
      // 实时报告和每日分布都是分钟；最后一天对齐到本地今天，验证「今天」取当日明细。
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const days = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", today]
        .map(period => ({ period, duration: period === today ? 35 : 0 }));
      return response({ code: 200, data: { type: data.type, listenTimeDistributionBlock: {
        playDuration: data.type === "week" ? 120 : 300,
        listenDays: data.type === "week" ? 2 : 3,
        durationDetails: days,
      } } });
    }
    if (url.includes("listen/data/year/report")) return response({ code: 200, data: {
      displayYear: 2025, yearItems: [{ year: 2025, playNum: 100, playDuration: 7380 }],
    } });
    if (url.includes("listen/data/report")) {
      const { data } = decode(init.body);
      const days = Math.round((Date.now() - data.endTime) / 86400000);
      // 只有两周前那份报告有内容，其余周返回空的块结构。
      const report = days === 21 ? {
        type: "week", startTime: data.endTime - 7 * 86400000, endTime: data.endTime,
        listenTimeBlock: {
          sections: [
            { type: "totalPlayWeek", field: "本周共听", valueA: "6", textB: "生活需要音乐" },
            { type: "maxPlayWeek", field: "听歌最久", valueA: data.endTime, textB: "共收听30分钟" },
          ],
          circleTimePeriodDurations: [{ period: "afternoon", duration: 20 }],
        },
        topSongBlock: { sections: [{ field: "最多收听", songName: "Song 10", artists: [{ artistName: "Artist" }] }] },
      } : { type: "week", startTime: data.endTime - 7 * 86400000, endTime: data.endTime };
      return response({ code: 200, data: report });
    }
    return response({ code: 200, result: [] });
  }, session);
  const page = await plugin.browse({ page: "listen" });
  assert.equal(page.title, "听歌足迹");
  assert.match(page.subtitle, /1 小时/);
  const titles = page.sections.map(section => section.title);
  for (const title of ["总收听", "今日收听", "本周分布", "本月分布", "本月排行", "年度足迹"]) {
    assert.ok(titles.includes(title), `missing ${title}`);
  }
  // 宿主按 kind 排报告布局；标题改文案时这些标识必须保持稳定。
  const kinds = page.sections.map(section => section.kind);
  for (const kind of ["listen.total", "listen.today", "listen.week", "listen.month", "listen.rank", "listen.years", "listen.recap"]) {
    assert.ok(kinds.includes(kind), `missing ${kind}`);
  }
  const total = page.sections.find(section => section.title === "总收听");
  // total 和年度按秒；周/月实时报告与每日分布按分钟。
  assert.equal(total.stats[0].value, "1 小时");
  assert.equal(total.stats[1].value, "35 分钟");
  assert.equal(total.stats[2].value, "2 小时");
  assert.equal(total.stats[3].value, "5 小时");
  assert.equal(page.sections.find(section => section.title === "今日收听").tracks[0].id, "9");
  assert.equal(page.sections.find(section => section.title === "本月排行").tracks[0].playCount, 12);
  assert.equal(page.sections.find(section => section.title === "年度足迹").bars[0].label, "2025");
  assert.equal(page.sections.find(section => section.title === "年度足迹").bars[0].text, "100 次 · 2 小时 3 分");
  // 每日分布按分钟：今天 35 分钟。
  assert.equal(page.sections.find(section => section.title === "本周分布").bars.at(-1).text, "35 分钟");
  // 月分布跨周会出现两个同名的星期，标签改用日期。
  assert.equal(page.sections.find(section => section.title === "本月分布").bars[0].label, "11月23日");
  const report = page.sections.find(section => section.title.startsWith("最近报告"));
  assert.ok(report, "the latest non-empty weekly report is shown");
  assert.ok(report.stats.some(stat => stat.label === "本周共听" && stat.value === "6 天"));
  assert.ok(report.stats.some(stat => stat.label === "最多收听" && stat.value === "Song 10" && stat.kind === "song"));
  assert.ok(report.bars.some(bar => bar.label === "下午" && bar.value === 20));
});

// 统计块缺失时页面仍然打开，缺失的时长显示为零而不是 NaN。
test("listening footprint falls back when blocks fail", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const { plugin } = await setup(async url => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("listen/data/total")) return response({ code: 200, data: { totalDuration: 3600 } });
    if (url.includes("listen/data")) return response({ code: 500, message: "no" });
    return response({ code: 200, result: [] });
  }, session);
  const page = await plugin.browse({ page: "listen" });
  assert.equal(page.title, "听歌足迹");
  assert.equal(page.sections[0].stats[1].value, "0 秒");
  assert.equal(page.sections[0].stats[2].value, "0 秒");
});

// 未登录时听歌足迹要求先登录，不去请求统计接口。
test("listening footprint needs a signed-in account", async () => {
  const { plugin } = await setup(async url => {
    if (url.includes("listen/data")) throw new Error("should not request listening data");
    return response({ code: 200, result: [] });
  });
  await assert.rejects(plugin.browse({ page: "listen" }), { code: "signIn" });
});

// 播客发现把推荐、热门、精选、分类和榜单放在同一页，重复播客只出现一次。
test("podcast discovery, categories and charts map to shows", async () => {
  const radio = (id, name) => ({ id, name, picUrl: `http://p1.music.126.net/${id}.jpg`, programCount: 3, subed: false, dj: { nickname: "DJ" } });
  const { plugin } = await setup(async url => {
    if (url.includes("djradio/hot/v1")) return response({ code: 200, djRadios: [radio(1, "Hot One"), radio(2, "Hot Two")] });
    if (url.includes("djradio/recommend/v1")) return response({ code: 200, djRadios: [radio(2, "Hot Two"), radio(3, "Picked")] });
    if (url.includes("djradio/personalize/rcmd")) return response({ code: 200, data: [radio(4, "Personal")] });
    if (url.includes("djradio/toplist/pay")) return response({ code: 200, data: { list: [radio(5, "Paid")] } });
    if (url.includes("djradio/category/get")) return response({ code: 200, categories: [{ id: 3, name: "情感" }, { id: 4, name: "音乐" }] });
    if (url.includes("djradio/toplist")) return response({ code: 200, toplist: [radio(6, "Ranked")] });
    if (url.includes("program/toplist/v1")) return response({ code: 200, toplist: [{ program: {
      id: 9, name: "Episode", duration: 60000, createTime: 1700000000000,
      mainSong: { id: 10, name: "Episode" }, radio: { id: 7, name: "Show" },
    } }] });
    return response({ code: 200, result: [] });
  });
  const page = await plugin.browse({ page: "podcasts" });
  assert.equal(page.title, "播客发现");
  assert.deepEqual(page.sections.map(section => section.title),
    ["热门播客", "精选播客", "个性推荐", "付费精选", "播客分类", "电台榜单"]);
  assert.deepEqual(page.sections[0].shows.map(show => show.id), ["1", "2"]);
  // 热门和精选重复的播客只保留第一次出现。
  assert.deepEqual(page.sections[1].shows.map(show => show.id), ["3"]);
  assert.equal(page.sections.find(section => section.title === "播客分类").links.length, 2);

  const category = await plugin.browse({ page: "podcast-category:3" });
  assert.equal(category.title, "情感");
  assert.equal(category.sections[0].shows.length, 2);

  const chart = await plugin.browse({ page: "podcast-chart:hot" });
  assert.equal(chart.title, "热门电台榜");
  assert.equal(chart.sections[0].shows[0].id, "6");

  const programs = await plugin.browse({ page: "podcast-chart:program" });
  assert.equal(programs.sections[0].tracks[0].id, "program:9:10");
});

// 其他版本用同名搜索找翻唱/Live，同名的原曲和不同名的结果都排除。
test("alternatives search the same title and drop the original", async () => {
  const songs = {
    1: { id: 1, name: "Fix Song", ar: [{ id: 5, name: "Fix Artist" }], al: { id: 6, name: "Fix Album" }, dt: 269000 },
    2: { id: 2, name: "Fix Song (Live)", ar: [{ id: 5, name: "Fix Artist" }], al: { id: 7, name: "Live Album" }, dt: 280000 },
    3: { id: 3, name: "Other Song", ar: [{ id: 5, name: "Fix Artist" }], al: { id: 6, name: "Fix Album" }, dt: 223000 },
  };
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("cloudsearch")) return response({ code: 200, result: { songs: [songs[2], songs[1], songs[3]] } });
    const { data } = decode(init.body);
    const ids = JSON.parse(data.c).map(item => item.id);
    return response({ code: 200, songs: ids.map(id => songs[id]), privileges: [] });
  });
  const tracks = await plugin.alternatives({ id: "1" });
  assert.deepEqual(tracks.map(track => track.id), ["2"]);
});

// 详情缺失或不是歌曲 ID 时，其他版本不发搜索请求。
test("alternatives skip non-song ids and missing details", async () => {
  const { plugin } = await setup(async (url) => {
    if (url.includes("cloudsearch")) throw new Error("should not search");
    return response({ code: 200, songs: [], privileges: [] });
  });
  assert.deepEqual(await plugin.alternatives({ id: "program:9:123" }), []);
  assert.deepEqual(await plugin.alternatives({ id: "1" }), []);
});

// 风格设置页按分类列出风格，点一个即保存该分类的选择。
test("daily style settings save one tag per category", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  let saved = null;
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("daily/song/config/get")) return response({ code: 200, data: { categorys: [
      { categoryId: 5000, categoryName: "场景", tagVOList: [{ categoryId: 5000, tagId: 50001, tagName: "学习" }, { categoryId: 5000, tagId: 50002, tagName: "通勤" }] },
    ] } });
    if (url.includes("daily/song/list")) return response({ code: 200, data: { tags: { tagVOList: [{ tagId: 50002, tagName: "通勤" }] }, dailySongs: [] } });
    const { path, data } = decode(init.body);
    assert.equal(path, "/api/homepage/daily/song/tag/save");
    saved = JSON.parse(data.tags);
    return response({ code: 200, data: {} });
  }, session);
  const page = await plugin.browse({ page: "style-daily-config" });
  assert.deepEqual(page.sections[0].filters.map(link => link.page), ["style-daily-set:5000:50001", "style-daily-set:5000:50002"]);
  assert.deepEqual(page.sections[0].filters.map(link => link.active), [false, true]);
  await plugin.browse({ page: "style-daily-set:5000:50001" });
  assert.deepEqual(saved, { tagIds: [50001], categoryId: 5000 });
});

// 收藏列表读取失败时不能把频道当成未收藏，只隐藏收藏按钮。
test("DIFM hides the favorite link when subscription state is unknown", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const { plugin } = await setup(async (url) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("difm/subscribe/channels/get")) return response({ code: 500 });
    if (url.includes("difm/playing/tracks/list")) return response({ code: 200, data: { list: [] } });
    throw new Error(`unexpected URL: ${url}`);
  }, session);
  const page = await plugin.browse({ page: "difm:10505" });
  assert.equal(page.sections.length, 1);
  assert.equal(page.sections[0].empty, "这个频道暂时没有可播放的曲目");
});

// 普通歌曲与 DIFM 曲目撞号时，普通取流优先，不被频道直链抢走。
test("DIFM ids fall back only after normal streaming fails", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const { plugin } = await setup(async (url) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("difm/subscribe/channels/get")) return response({ code: 200, data: { total: 0, list: [] } });
    if (url.includes("difm/playing/tracks/list")) return response({ code: 200, data: { list: [{
      id: 246894728, name: "Britannia", artist: "A", duration: 401, channelId: 10505,
      audio: "http://m7.music.126.net/britannia.mp3?sign=1",
    }] } });
    if (url.includes("player/url")) return response({ code: 200, data: [{
      id: 246894728, url: "http://m7.music.126.net/song.mp3", type: "mp3", code: 200, br: 320000,
    }] });
    throw new Error(`unexpected URL: ${url}`);
  }, session);
  await plugin.browse({ page: "difm:10505" });
  const audio = await plugin.stream({ id: "246894728", quality: "high" });
  assert.match(audio.url, /song\.mp3/);
});

// DIFM 频道列表点进频道后，曲目取流用的是频道重新下发的带签名直链。
test("DIFM channels open and stream their direct audio", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const picture = "https://p1.music.126.net/channel.jpg";
  const { plugin } = await setup(async (url) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("difm/subscribe/channels/get")) return response({ code: 200, data: { total: 0, list: [] } });
    if (url.includes("difm/all/style/channel")) return response({ code: 200, data: { list: [{
      id: 1020, name: "New", chineseName: "最新电音",
      channels: [{ id: 10505, name: "Deep Progressive House", cover: picture }],
    }] } });
    if (url.includes("difm/playing/tracks/list")) return response({ code: 200, data: { list: [{
      id: 246894728, name: "Britannia", artist: "A", cover: picture,
      duration: 401, channelId: 10505, audio: "http://m7.music.126.net/britannia.mp3?sign=1",
    }] } });
    throw new Error(`unexpected URL: ${url}`);
  }, session);
  const channels = await plugin.browse({ page: "difm" });
  assert.equal(channels.sections[0].title, "最新电音");
  assert.deepEqual(channels.sections[0].links.map(link => link.page), ["difm:10505"]);
  const channel = await plugin.browse({ page: "difm:10505" });
  assert.equal(channel.sections[0].tracks[0].duration, 401000);
  assert.equal(channel.sections[1].links[0].page, "difm-fav:10505:on");
  const audio = await plugin.stream({ id: "246894728", quality: "high" });
  assert.equal(audio.type, "mp3");
  assert.match(audio.url, /^https:\/\/m7\.music\.126\.net\/britannia\.mp3/);
});

// 收藏频道写接口带上频道 id，保存后回到频道页显示取消收藏。
test("DIFM channel favorite saves through the eapi write", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  let subscribed = false;
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("difm/subscribe/channels/get")) return response({ code: 200, data: { total: subscribed ? 1 : 0, list: subscribed ? [{ id: 10505, name: "Channel" }] : [] } });
    if (url.includes("difm/playing/tracks/list")) return response({ code: 200, data: { list: [] } });
    const { path, data } = decode(init.body);
    assert.equal(path, "/api/dj/difm/channel/subscribe");
    assert.equal(data.id, "10505");
    subscribed = true;
    return response({ code: 200, data: {} });
  }, session);
  const page = await plugin.browse({ page: "difm-fav:10505:on" });
  assert.equal(page.sections[1].links[0].title, "取消收藏频道");
});

// 歌手页在专辑之后追加相似歌手区块；接口失败时也不影响歌手本身。
test("artist page appends similar artists as a section", async () => {
  const { plugin } = await setup(async (url) => {
    if (url.includes("/api/v1/artist/12")) return response({ code: 200, artist: { id: 12, name: "A" }, hotSongs: [] });
    if (url.includes("/api/artist/albums/12")) return response({ code: 200, hotAlbums: [], more: false });
    if (url.includes("simiArtist")) return response({ code: 200, artists: [{ id: 5, name: "B" }] });
    return response({ code: 200 });
  });
  const page = await plugin.artist({ id: 12 });
  assert.equal(page.artist.id, "12");
  assert.equal(page.sections[0].title, "相似歌手");
  assert.equal(page.sections[0].artists[0].id, "5");
});

// 专辑评论走资源线程 ID，与歌曲评论共用分页和映射。
test("album comments use the album resource thread", async () => {
  const { plugin } = await setup(async (url) => {
    assert.match(url, /R_AL_3_12/);
    if (url.includes("hotcomments")) return response({ code: 200, hotComments: [] });
    return response({ code: 200, comments: [{ commentId: 1, content: "好听", user: { nickname: "A" }, time: 0, likedCount: 0 }], more: false, total: 1 });
  });
  const page = await plugin.commentsOf({ kind: "album", id: 12, offset: 0 });
  assert.equal(page.comments[0].text, "好听");
  assert.equal(page.comments[0].author, "A");
});

// 首页发现 block 按可渲染类型拆 section，并跨区块去重。
test("homepage blocks map playlists, songs, albums and artists", async () => {
  const { plugin } = await setup(async (url) => {
    assert.match(url, /homepage\/block\/page/);
    const item = (type, id, title, extra = {}) => ({
      resourceType: type, resourceId: id, valid: true,
      uiElement: { mainTitle: { title }, image: { imageUrl: "http://p1.music.126.net/x.jpg" }, labelTexts: ["流行"] },
      resourceExtInfo: extra,
    });
    return response({ code: 200, data: { blocks: [
      { blockCode: "HOMEPAGE_BANNER", creatives: [] },
      { blockCode: "HOMEPAGE_BLOCK_PLAYLIST_RCMD", creatives: [{ resources: [item("list", 9, "List")] }] },
      { blockCode: "HOMEPAGE_BLOCK_NEW_ALBUM_NEW_SONG", creatives: [{ resources: [
        item("album", 6, "Album", { artists: [{ id: 5, name: "A" }] }),
        item("song", 2, "Song", { song: song(2) }),
      ] }] },
      { blockCode: "HOMEPAGE_BLOCK_PLAYLIST_RCMD", creatives: [{ resources: [item("list", 9, "List")] }] },
      { blockCode: "HOMEPAGE_MUSIC_CALENDAR", creatives: [{ resources: [item("ARTIST", 5, "Artist")] }] },
    ] } });
  });
  const page = await plugin.browse({ page: "homepage" });
  assert.equal(page.title, "首页推荐");
  assert.deepEqual(page.sections.map(section => section.title), ["推荐歌单", "新歌新碟 · 歌曲", "新歌新碟 · 专辑", "音乐日历 · 歌手"]);
  assert.equal(page.sections[0].playlists.length, 1);
  assert.equal(page.sections[0].playlists[0].id, "9");
  assert.equal(page.sections[1].tracks[0].id, "2");
  assert.equal(page.sections[2].albums[0].id, "6");
  assert.equal(page.sections[3].artists[0].id, "5");
});

test("playlist import creates once, reports status and links the imported playlist", async () => {
  let created = 0;
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    const { path, data } = decode(init.body);
    if (path === "/api/playlist/import/name/task/create") {
      created++;
      assert.match(data.songs, /rpc:\/\/playlist\/import\?text=/);
      return response({ code: 200, data: { taskId: 55 } });
    }
    assert.equal(path, "/api/playlist/import/task/status/v2");
    assert.equal(data.taskIds, "[55]");
    return response({ code: 200, data: { tasks: [{ id: 55, status: "COMPLETE", playlistId: 77, msg: "导入完成" }] } });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null }, { importPlaylist: "Song One Artist" });
  const page = await plugin.browse({ page: "import" });
  assert.equal(page.sections[0].empty, "导入完成");
  assert.deepEqual(page.sections[1].links.map(link => link.page), ["imported:77", page.sections[1].links[1].page, page.sections[1].links[2].page]);
  assert.match(page.sections[1].links[1].page, /^import:refresh:/);
  assert.match(page.sections[1].links[2].page, /^import:new:/);
  await plugin.browse({ page: "import:refresh:1" });
  assert.equal(created, 1);
});

// High-quality playlists offer tag links and keep the lasttime cursor, and a
// failing tag request must not hide the playlists.
test("high quality page keeps genre filters and the lasttime cursor", async () => {
  const { plugin } = await setup(async (url) => {
    if (url.includes("highquality/tags")) return response({ code: 200, tags: [{ name: "华语" }, { name: "摇滚" }] });
    const query = new URL(url).searchParams;
    assert.equal(query.get("cat"), "华语");
    assert.equal(query.get("lasttime"), "500");
    return response({ code: 200, more: true, lasttime: 300, playlists: [{ id: 9, name: "List", coverImgUrl: "", trackCount: 3 }] });
  });
  const page = await plugin.browse({ page: "highquality:华语:500" });
  assert.deepEqual(page.sections[0].filters.map(link => link.page), ["highquality:%E5%8D%8E%E8%AF%AD:0", "highquality:%E6%91%87%E6%BB%9A:0"]);
  assert.deepEqual(page.sections[0].filters.map(link => link.active), [true, false]);
  assert.equal(page.sections[1].playlists[0].id, "9");
  assert.equal(page.sections[1].morePage, "highquality:%E5%8D%8E%E8%AF%AD:300");

  const fallback = await setup(async (url) => {
    if (url.includes("highquality/tags")) throw new Error("network down");
    return response({ code: 200, more: false, playlists: [{ id: 9, name: "List", coverImgUrl: "", trackCount: 3 }] });
  });
  const plain = await fallback.plugin.browse({ page: "highquality:全部:0" });
  assert.deepEqual(plain.sections[0].filters.map(link => link.title), ["全部"]);
  assert.equal(plain.sections[0].filters[0].active, true);
  assert.equal(plain.sections[1].playlists[0].id, "9");
});

// 页面输入优先于设置：用户粘贴的歌曲文字直接建任务，不必先存设置。
test("playlist import takes text typed on the page", async () => {
  let songs;
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    const { path, data } = decode(init.body);
    if (path === "/api/playlist/import/name/task/create") {
      songs = JSON.parse(data.songs);
      return response({ code: 200, data: { taskId: 66 } });
    }
    assert.equal(path, "/api/playlist/import/task/status/v2");
    return response({ code: 200, data: { tasks: [{ id: 66, status: "IMPORTING", playlistId: 0, msg: "" }] } });
  }, { cookies: { MUSIC_U: "synthetic-session" }, profile: null });
  const typed = "第一首 甲\n第二首 乙";
  const page = await plugin.browse({ page: "import:input:" + encodeURIComponent(typed).replace(/%20/g, "+") });
  assert.equal(page.sections[0].input.page, "import:input:{value}");
  const url = decodeURIComponent(songs[0].url.replace("rpc://playlist/import?text=", ""));
  assert.equal(url, typed);
  assert.match(page.sections[0].empty, /正在匹配歌曲/);
});

// 统计协议只交原始数值：分钟换算成毫秒，缺失字段省略，不反解析格式化文案。
test("statistics exports numeric listening totals per period", async () => {
  const session = { cookies: { MUSIC_U: "synthetic-session" }, profile: { id: "8", name: "Fixture" } };
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const { plugin } = await setup(async (url, init) => {
    if (url.includes("nuser/account/get")) return response({ code: 200, profile: { userId: 8, nickname: "Fixture" } });
    if (url.includes("listen/data/realtime/report")) {
      const { data } = decode(init.body);
      return response({ code: 200, data: { type: data.type, listenTimeDistributionBlock: {
        playDuration: 120,
        durationDetails: data.type === "week"
          ? [{ period: today, duration: 35 }, { period: "2026-01-02", duration: 5 }]
          : [{ period: "2026-01-02", duration: 40 }],
      } } });
    }
    if (url.includes("song/detail")) {
      const { data } = decode(init.body);
      return response({ code: 200, songs: JSON.parse(data.c).map(item => ({
        id: item.id, name: "Song",
        ar: [{ id: 5, name: "Artist", img1v1Url: "https://p1.music.126.net/artist.jpg" }],
        al: { id: 6, name: "Album" }, dt: 180000,
      })), privileges: [] });
    }
    if (url.includes("listen/data/today/song/play/rank")) return response({ code: 200, data: { songDTOs: [
      { songName: "Today Song", songId: 9, playCount: 3, artists: [{ artistName: "A" }], picUrl: "https://p1.music.126.net/t.jpg" },
    ] } });
    if (url.includes("listen/data/song/play/rank")) return response({ code: 200, data: { songItems: [
      { songName: "Month Song", songId: 10, playCount: 7, artists: [{ artistName: "B" }], picUrl: "https://p1.music.126.net/m.jpg" },
    ] } });
    if (url.includes("listen/data/year/report")) return response({ code: 200, data: { yearItems: [
      { year: now.getFullYear(), playNum: 100, playDuration: 3600 },
    ] } });
    return response({ code: 200, result: [] });
  }, session);

  const day = await plugin.statistics({ period: "today" });
  assert.equal(day.schema, 1);
  assert.equal(day.totalMs, 35 * 60000);
  assert.deepEqual(day.daily, [{ date: today, ms: 35 * 60000 }]);
  assert.equal(day.topSongs[0].name, "Today Song");
  assert.equal(day.topSongs[0].plays, 3);
  assert.equal(day.topArtists[0].name, "Artist");
  assert.equal(day.topArtists[0].plays, 3);
  assert.match(day.topArtists[0].cover, /artist\.jpg/);
  assert.equal(new URL(day.topSongs[0].cover).searchParams.get("param"), "{size}y{size}");

  const week = await plugin.statistics({ period: "week" });
  assert.equal(week.totalMs, 120 * 60000);
  assert.deepEqual(week.daily.map(item => item.ms), [35 * 60000, 5 * 60000]);
  assert.equal("topSongs" in week, false, "a source without a weekly chart must not invent one");

  const month = await plugin.statistics({ period: "month" });
  assert.equal(month.totalMs, 120 * 60000);
  assert.equal(month.topSongs[0].name, "Month Song");
  assert.equal(month.topSongs[0].plays, 7);
  assert.equal(month.topArtists[0].name, "Artist");
  assert.match(month.topArtists[0].cover, /artist\.jpg/);

  const year = await plugin.statistics({ period: "year" });
  assert.equal(year.totalMs, 3600 * 1000);
  assert.equal(year.plays, 100);
  assert.deepEqual(year.periods, ["today", "week", "month", "year"]);
});

// 未登录时统计接口明确要求登录，不能返回空统计冒充成功。
test("statistics requires a signed-in account", async () => {
  const { plugin } = await setup(async () => response({ code: 200, result: [] }));
  await assert.rejects(() => plugin.statistics({ period: "today" }), error => error.code === "signIn");
});
