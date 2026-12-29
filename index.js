// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from sogud/mygo-cloudmusic (originally egoist/mygo-cloudmusic).
// See THIRD_PARTY_NOTICES.md for the source revision and scope of the port.
// MyGo Music supplies host and fetch; this module has no Node dependencies.

const SITE = "https://music.163.com";
const EAPI = "https://interfacepc.music.163.com";
// 播放记录上报走客户端日志域名，不用播放接口所在的主机。
const CLIENT_LOG = "https://clientlog.music.163.com";
// Protocol key shared by the upstream client, not a user's credential.
const EAPI_KEY = "e82ckenh8dichen8";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
// Keep the HTTP User-Agent paired with the Windows desktop EAPI header and
// interfacepc host to avoid NetEase -460 risk-control rejections on playback.
const EAPI_CLIENT = {
  osver: "Microsoft-Windows-10-Professional-build-19045-64bit",
  os: "pc",
  appver: "3.1.17.204416",
  versioncode: "140",
  resolution: "1920x1080",
  channel: "netease",
};
const EAPI_UA = `Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/${EAPI_CLIENT.appver}`;
const PAGE_SIZE = 30;
const PLAYLIST_LIMIT = 1000;
// 宿主点「继续搜索」时一次取多少首；太大容易触发风控，太小点太多次。
const PLAYLIST_PAGE_SIZE = 500;
const PRIVATE_RADAR = "3136952023";
const COOKIE_NAMES = ["MUSIC_U", "__csrf", "NMTID"];

// MyGo 0.1.6 loads a module while holding the storage mutex. Host calls must
// happen inside an exported action, never during module initialization.
let session = null;
let epoch = 0;
let profileCheckedAt = 0;
let likedCache = null;
let likedPlaylistID = null;
let likedRevision = 0;
// 只复用同账号同轮翻页，首屏刷新和写入核对始终走新请求。
const playlistPages = new Map();
let pendingLikes = null;
const pendingStreams = new Map();
let discoveryCovers = null;
let heartState = null;
let pendingHeart = null;
let commentSnapshot = null;
// 私人DJ 的语音直链约 24 小时有效，按 audioId 记住，播放时直接取用。
let aidjVoices = null;
// 私人DJ 用时间戳推进批次；同一毫秒内连续请求会拿到同一批，必须严格递增。
let aidjStamp = 0;

function currentSession() {
  if (!session) session = host.storage.get("session") || { cookies: {}, profile: null };
  return session;
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function idOf(value) {
  const id = String(value);
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
    throw new Error("无效的网易云音乐 ID");
  }
  return id;
}

function pageOffset(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function secureURL(value) {
  return typeof value === "string" ? value.replace(/^http:\/\//, "https://") : "";
}

// 网易在专辑无封面时返回的占位图标识；命中时不当作专辑封面。
const DEFAULT_ALBUM_ART = "UeTuwE7pvjBpypWLudqukA";

// MyGo Music 0.1.20+ replaces {size} (including URL-encoded braces) with the
// pixels needed by each view. Ask NetEase's image CDN to resize before the
// download, instead of fetching and decoding an original for a small row.
function artworkURL(value) {
  const picture = secureURL(value);
  if (!picture) return "";
  try {
    const url = new URL(picture);
    if (url.protocol !== "https:" || !/^p\d+\.music\.126\.net$/.test(url.hostname) ||
        url.port || url.username || url.password) return picture;
    // 带 imageView/thumbnail 的地址再拼 param 会被服务端拒掉；这些裁图参数
    // 不是必需的，清掉后只留尺寸模板。
    if (url.searchParams.has("imageView") || url.searchParams.has("thumbnail")) {
      url.search = "";
    }
    // Set just the resize parameter, preserving other query values and the
    // fragment. Audio and external image services keep their original URLs.
    url.searchParams.set("param", "{size}y{size}");
    return url.toString();
  } catch {
    return picture;
  }
}

function deviceID() {
  let id = host.storage.get("deviceId");
  if (!id) {
    // This is an install identifier, never a credential or encryption key.
    id = Array.from({ length: 52 }, () => Math.floor(Math.random() * 16).toString(16)).join("").toUpperCase();
    host.storage.set("deviceId", id);
  }
  return id;
}

function cookieHeader(cookies) {
  return COOKIE_NAMES.filter((key) => cookies[key]).map((key) => `${key}=${cookies[key]}`).join("; ");
}

function acceptCookies(response, cookies) {
  // moejs supplies getSetCookie(): do not split a combined header on commas,
  // because an Expires attribute itself contains a comma.
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(";", 1)[0];
    const separator = pair.indexOf("=");
    const name = pair.slice(0, separator).trim();
    if (separator < 1 || !COOKIE_NAMES.includes(name)) continue;
    const value = pair.slice(separator + 1);
    const maxAge = /;\s*max-age\s*=\s*(-?\d+)/i.exec(line);
    const expires = /;\s*expires\s*=\s*([^;]+)/i.exec(line);
    const expired = maxAge ? Number(maxAge[1]) <= 0 : expires && Date.parse(expires[1]) <= Date.now();
    if (!value || expired) delete cookies[name];
    else cookies[name] = value;
  }
}

function persistSession() {
  if (session.cookies.MUSIC_U) host.storage.set("session", session);
  else host.storage.remove("session");
}

function clearSession() {
  epoch++;
  session = { cookies: {}, profile: null };
  profileCheckedAt = 0;
  likedCache = null;
  likedPlaylistID = null;
  playlistPages.clear();
  pendingStreams.clear();
  heartState = null;
  pendingHeart = null;
  host.storage.remove("session");
}

function acceptResponseCookies(response, activeSession) {
  const wasSignedIn = !!activeSession.cookies.MUSIC_U;
  acceptCookies(response, activeSession.cookies);
  if (activeSession === session) {
    if (wasSignedIn && !activeSession.cookies.MUSIC_U) {
      clearSession();
      throw fail("signIn", "网易云登录状态已失效，请重新登录");
    }
    persistSession();
  }
}

// 只输出固定操作名和数值。请求参数、歌曲/歌单 ID、URL、错误正文均不可进入日志。
const collectionOps = new Map([
  ["/api/user/playlist", "playlists"], ["/api/v6/playlist/detail", "playlist.detail"],
  ["/api/song/like/get", "liked.ids"], ["/api/v3/song/detail", "songs.detail"],
  ["/api/playlist/detail/rcmd/get", "playlist.related"], ["/api/discovery/simiPlaylist", "playlist.similar"],
]);
function traceCollection(op, via, offset, started, ok = true) {
  try {
    console.info(`[collection] op=${op} via=${via} offset=${pageOffset(offset)} ok=${ok} ms=${Math.max(0, Date.now() - started)}`);
  } catch { /* 日志不可影响播放和收藏。 */ }
}
async function request(path, params = {}, options = {}) {
  const activeSession = options.session || currentSession();
  const startedEpoch = epoch;
  let url;
  const headers = { "User-Agent": UA, Referer: `${SITE}/` };
  const init = { headers, redirect: "error" };
  if (options.eapi) {
    const now = Date.now();
    const header = {
      ...EAPI_CLIENT,
      deviceId: deviceID(),
      mobilename: "",
      buildver: String(Math.floor(now / 1000)),
      requestId: `${now}_${String(Math.floor(Math.random() * 1000)).padStart(4, "0")}`,
      __csrf: "",
      ...activeSession.cookies,
    };
    const text = JSON.stringify({ ...params, header, e_r: false });
    const digest = host.crypto.md5(`nobody${path}use${text}md5forencrypt`);
    const encrypted = host.crypto.aesEcbEncrypt(EAPI_KEY, `${path}-36cd479b6b5-${text}-36cd479b6b5-${digest}`);
    url = (options.eapiHost || EAPI) + path.replace(/^\/api\//, "/eapi/");
    init.method = "POST";
    init.body = `params=${encrypted.toUpperCase()}`;
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    headers["User-Agent"] = EAPI_UA;
    headers.Cookie = Object.keys(header).map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(header[key])}`).join("; ");
  } else {
    url = SITE + path;
    if (options.form !== undefined) {
      init.method = "POST";
      init.body = options.form;
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    } else {
      const query = new URLSearchParams(params).toString();
      if (query) url += `?${query}`;
    }
    const cookie = cookieHeader(activeSession.cookies);
    if (cookie) headers.Cookie = cookie;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  init.signal = controller.signal;
  let response, body;
  const op = collectionOps.get(path), started = Date.now();
  try {
    response = await fetch(url, init);
    if (!response.ok) throw new Error(`网易云请求失败（HTTP ${response.status}）`);
    body = await response.json();
  } catch (error) {
    if (controller.signal.aborted) throw new Error("网易云请求超时，请稍后重试");
    // Never put response bodies, request headers or login cookies in errors.
    if (response && !response.ok) throw error;
    if (response) throw new Error("网易云返回的响应无法解析，请稍后重试");
    throw new Error("无法读取网易云音乐，请检查网络及系统代理后重试");
  } finally {
    clearTimeout(timer);
    if (op) traceCollection(op, "network", options.traceOffset ?? params.offset, started,
      !!response?.ok && (options.codes || [200]).includes(Number(body?.code)));
  }
  if (startedEpoch !== epoch) throw new Error("账号状态已改变，请重试");
  if (!body || typeof body !== "object") throw new Error("网易云返回了无效数据");
  const code = Number(body.code);
  const allowed = options.codes || [200];
  if (!allowed.includes(code)) {
    // Content access can be forbidden while the account is still signed in.
    if (code === 401 && options.keepSession) {
      acceptResponseCookies(response, activeSession);
      throw fail("unavailable", "当前账号无权访问该内容");
    }
    if ([301, 302, 401].includes(code)) {
      if (activeSession === session) clearSession();
      throw fail("signIn", "请重新登录网易云音乐");
    }
    if (code === 460 || code === -460) {
      // A refused response can still renew NMTID. Keep the server's cookie
      // update for the same device/account retry, including session expiry.
      acceptResponseCookies(response, activeSession);
      const error = new Error(`网易云暂时拒绝了请求（${code}），请稍后重试`);
      error.neteaseCode = code;
      throw error;
    }
    if (code === 405) throw new Error("网易云暂时限制了请求，请稍后再试");
    throw new Error(`网易云接口返回错误（${Number.isFinite(code) ? code : "未知"}）`);
  }
  acceptResponseCookies(response, activeSession);
  return body;
}

const eapi = (path, params, options = {}) => request(path, params, { ...options, eapi: true });

function toArtist(artist = {}) {
  return { id: String(artist.id || ""), name: artist.name || "", imageUrl: artworkURL(artist.img1v1Url || artist.picUrl) };
}

function toAlbum(album = {}) {
  const date = Number(album.publishTime);
  // 网易在专辑无封面时返回这张灰色音符占位图；留空交给宿主画占位，
  // 避免把占位图当成专辑封面显示。
  const picture = album.picUrl?.includes(DEFAULT_ALBUM_ART) ? "" : album.picUrl;
  return {
    id: String(album.id || ""), name: album.name || "", imageUrl: artworkURL(picture),
    artists: (album.artists || (album.artist ? [album.artist] : [])).map(toArtist),
    released: date > 0 ? new Date(date).toISOString().slice(0, 10) : "",
  };
}

function toTrack(track) {
  const privilege = track.privilege;
  return {
    id: String(track.id), name: track.name || "",
    artists: (track.ar || track.artists || []).map(toArtist),
    album: toAlbum(track.al || track.album), duration: track.dt || track.duration || 0,
    url: `${SITE}/song?id=${track.id}`,
    // 外部音源不看会员权限。若仍按 privilege 打标记，宿主会把整行置灰并在播放前拦住，
    // 开关打开后这些歌其实能放，所以这里一律放行。
    unavailable: externalSourceOn() ? false : privilege ? privilege.st < 0 || privilege.pl <= 0 : track.fee === 1 || track.fee === 4,
  };
}

// 曲目时间或版本能发现数量不变的换歌和重排，只有封面、歌单名变化不触发重查。
function orderRevision(playlist) {
  return [playlist.trackUpdateTime, playlist.trackNumberUpdateTime, playlist.trackVersion]
    .map(value => Number.isSafeInteger(value) && value > 0 ? String(value) : "").join(":").replace(/^::$/, "");
}
function toPlaylist(playlist) {
  return {
    id: String(playlist.id), name: playlist.name || "",
    imageUrl: artworkURL(playlist.coverImgUrl || playlist.picUrl),
    description: playlist.description || "", owner: playlist.creator?.nickname || "",
    trackCount: playlist.trackCount || 0, saved: !!playlist.subscribed,
    fixed: Number(playlist.specialType) === 5,
    orderRevision: orderRevision(playlist),
    mine: !!session?.profile && String(playlist.creator?.userId) === session.profile.id,
  };
}

function toShow(show) {
  return {
    id: String(show.id), name: show.name || "", imageUrl: artworkURL(show.picUrl),
    description: show.desc || show.rcmdtext || "", publisher: show.dj?.nickname || show.creatorName || "",
    episodeCount: show.programCount || 0, subscribed: !!show.subed,
  };
}

function toEpisode(program, show) {
  const programID = idOf(program.id);
  const audioID = program.mainSong?.id ? idOf(program.mainSong.id) : null;
  const published = new Date(Number(program.createTime));
  return {
    // Keep the program ID for comments and the audio ID for playback. Missing
    // audio stays visible so the host's next offset still counts this episode.
    id: `program:${programID}${audioID ? ":" + audioID : ""}`,
    name: program.name || "", showId: String(show.id),
    artists: show.dj?.nickname ? [{ id: "", name: show.dj.nickname }] : [],
    album: { id: "", name: show.name || "", imageUrl: artworkURL(program.coverUrl || show.picUrl) },
    duration: program.duration || program.mainSong?.duration || 0,
    description: program.description || "",
    published: published.getTime() > 0 ? published.toISOString().slice(0, 10) : "",
    url: `${SITE}/program?id=${programID}`, unavailable: !audioID,
  };
}

function trackIdentity(value) {
  const match = /^program:(\d+)(?::(\d+))?$/.exec(String(value));
  if (match) {
    const program = idOf(match[1]);
    return { program, audio: match[2] ? idOf(match[2]) : null, thread: `A_DJ_1_${program}` };
  }
  // 私人DJ 的主持语音是独立音频，不属于歌曲或节目；
  // 用 aidj: 前缀区分，避免被当成歌曲 ID 去请求取流、评论和喜欢状态。
  const voice = /^aidj:(.+)$/.exec(String(value));
  if (voice) return { voice: voice[1], audio: voice[1], thread: "" };
  const audio = idOf(value);
  return { audio, thread: `R_SO_4_${audio}` };
}

function toComment(comment) {
  const quote = (comment.beReplied || []).map(reply =>
    `${reply.user?.nickname || ""}：${reply.content || ""}`).join("\n");
  return {
    id: String(comment.commentId), author: comment.user?.nickname || "",
    avatarUrl: artworkURL(comment.user?.avatarUrl),
    text: (comment.content || "") + (quote ? `\n\n回复：${quote}` : ""),
    time: comment.time || 0, likes: comment.likedCount || 0, liked: !!comment.liked,
  };
}

async function songDetails(ids, originals = [], options = {}) {
  if (!ids.length) return [];
  const batches = [];
  for (let offset = 0; offset < ids.length; offset += 400) {
    batches.push(ids.slice(offset, offset + 400));
  }
  const results = await Promise.all(batches.map(async (batch, index) => {
    const data = await eapi("/api/v3/song/detail", { c: JSON.stringify(batch.map((id) => ({ id: Number(idOf(id)) }))) },
      { ...options, traceOffset: (options.traceOffset || 0) + index * 400 });
    const privileges = new Map((data.privileges || []).map((p) => [String(p.id), p]));
    return (data.songs || []).map((song) => ({ ...song, privilege: privileges.get(String(song.id)) || song.privilege }));
  }));
  const byID = new Map(results.flat().map((song) => [String(song.id), song]));
  const fallback = new Map(originals.map((song) => [String(song.id), song]));
  // MyGo advances offset by the number of returned tracks. Keep a slot for
  // every requested ID, including songs removed from the detail response.
  return ids.map((id) => byID.get(String(id)) || {
    ...(fallback.get(String(id)) || { id, name: "歌曲暂不可用" }),
    privilege: { st: -1, pl: 0 },
  });
}

async function profileFor(activeSession) {
  const data = await request("/api/nuser/account/get", {}, { session: activeSession });
  const profile = activeSession.cookies.MUSIC_U ? data.profile : null;
  return profile ? { id: String(profile.userId), name: profile.nickname, imageUrl: artworkURL(profile.avatarUrl) } : null;
}

export async function account() {
  const activeSession = currentSession();
  if (!activeSession.cookies.MUSIC_U) return null;
  if (activeSession.profile && Date.now() - profileCheckedAt < 60000) return activeSession.profile;
  try {
    const profile = await profileFor(activeSession);
    // A QR login can finish without another epoch change. Do not apply the
    // previous account's profile or sign-out to that newly accepted session.
    if (activeSession !== session) throw new Error("账号状态已改变，请重试");
    if (!profile) { clearSession(); return null; }
    if (activeSession.profile?.id !== profile.id) {
      playlistPages.clear();
      likedCache = null;
      likedPlaylistID = null;
    }
    activeSession.profile = profile;
    profileCheckedAt = Date.now();
    persistSession();
    return profile;
  } catch (error) {
    if (error.code === "signIn") return null;
    throw error;
  }
}

async function requireAccount() {
  const profile = await account();
  if (!profile) throw fail("signIn", "请先扫码登录网易云音乐");
  return profile;
}

export async function signIn() {
  const startedEpoch = ++epoch;
  const pending = { cookies: {}, profile: null };
  host.signInPrompt({ text: "正在生成网易云音乐登录二维码…" });
  const key = await eapi("/api/login/qrcode/unikey", { type: 3 }, { session: pending });
  if (!key.unikey) throw new Error("网易云未返回登录二维码，请稍后重试");
  const qr = `${SITE}/login?codekey=${encodeURIComponent(key.unikey)}`;
  host.signInPrompt({ qr, text: "请用网易云音乐手机 App 扫码，并在手机上确认登录" });
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline && startedEpoch === epoch) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (startedEpoch !== epoch) break;
    const result = await eapi("/api/login/qrcode/client/login", { key: key.unikey, type: 3 }, {
      session: pending, codes: [800, 801, 802, 803],
    });
    if (result.code === 800) throw new Error("二维码已过期，请重新点击登录");
    if (result.code === 802) host.signInPrompt({ qr, text: "已扫码，请在手机上确认登录" });
    if (result.code === 803) {
      if (!pending.cookies.MUSIC_U) throw new Error("网易云未返回有效会话，请重新扫码登录");
      pending.profile = await profileFor(pending);
      if (!pending.profile) throw new Error("无法读取已登录账号，请重新扫码");
      if (startedEpoch !== epoch) break;
      session = pending;
      // Reject requests started against the previous account during QR login.
      epoch++;
      pendingStreams.clear();
      heartState = null;
      pendingHeart = null;
      profileCheckedAt = Date.now();
      likedCache = null;
      likedPlaylistID = null;
      playlistPages.clear();
      persistSession();
      host.signInPrompt({ text: "登录成功" });
      return pending.profile;
    }
  }
  throw new Error("登录已取消或超时，请重新点击登录");
}

export function signOut() {
  // Forget this plugin's session. Do not affect other NetEase clients.
  clearSession();
}

export async function search({ query, kind = "tracks", offset = 0 }) {
  const types = {
    tracks: [1, "songs", "songCount", toTrack], albums: [10, "albums", "albumCount", toAlbum],
    artists: [100, "artists", "artistCount", toArtist], playlists: [1000, "playlists", "playlistCount", toPlaylist],
    shows: [1009, "djRadios", "djRadiosCount", toShow],
  };
  const type = types[kind];
  if (!type) throw fail("unsupported", "支持歌曲、专辑、歌手、歌单和播客搜索");
  const text = String(query || "").trim();
  if (!text) return { [kind]: [], more: false };
  offset = pageOffset(offset);
  const data = await request("/api/cloudsearch/pc", { s: text, type: type[0], limit: PAGE_SIZE, offset, total: "true" });
  const result = data.result || {};
  const items = result[type[1]] || [];
  const records = kind === "tracks" ? await songDetails(items.map((song) => song.id), items) : items;
  return { [kind]: records.map(type[3]), more: items.length > 0 && offset + items.length < (result[type[2]] || 0) };
}

// 补全只要关键词，且访客也能用。
export async function suggest({ query }) {
  const keyword = String(query ?? "").trim();
  if (!keyword) return [];
  const data = await request("/api/search/suggest/web", { s: keyword });
  const matches = data.result?.allMatch;
  return Array.isArray(matches) ? matches.map((item) => item?.keyword).filter(Boolean) : [];
}

// 相似歌曲沿用网页版旧接口：匿名可用，服务端固定只回 5 首，limit/offset
// 都不生效，所以不按页实现。再走一次 songDetails，让权限标记与播放一致。
export async function similar({ id }) {
  const data = await request("/api/v1/discovery/simiSong", { songid: idOf(id) });
  const songs = data.songs || [];
  if (!songs.length) return [];
  return (await songDetails(songs.map((song) => song.id), songs)).map(toTrack);
}

// 官方 copyright 接口只回原曲信息，没有候选列表；改用同名搜索找翻唱、Live
// 等版本。先去掉括号后缀和标点再比对，避免把同专辑的其他歌当成版本。
function titleBase(value) {
  return String(value || "").toLowerCase()
    .replace(/[（(\[【][^）)\]】]*[）)\]】]/g, "")
    .replace(/[\s\p{P}\p{S}]/gu, "");
}

export async function alternatives({ id }) {
  // 播客节目不是歌曲 ID，没有可替换的版本。
  if (!/^\d+$/.test(String(id ?? ""))) return [];
  const [song] = await songDetails([String(id)], [], { keepSession: true });
  // 详情缺失时 songDetails 会回占位对象，不能拿占位名去搜索。
  if (!song?.name || song.name === "歌曲暂不可用") return [];
  const data = await request("/api/cloudsearch/pc", {
    s: song.name, type: 1, limit: PAGE_SIZE, offset: 0, total: "true",
  });
  const base = titleBase(song.name);
  const candidates = (data.result?.songs || [])
    .filter(item => String(item.id) !== String(id) && base && titleBase(item.name) === base);
  if (!candidates.length) return [];
  // 同名版本可能很多，取前 20 个足够宿主弹层展示。
  return (await songDetails(candidates.slice(0, 20).map(item => item.id), candidates.slice(0, 20), { keepSession: true })).map(toTrack);
}

async function discoveryPlaylists() {
  const data = await request("/api/personalized/playlist", { limit: 24 });
  const playlists = (data.result || []).map(toPlaylist);
  // Decorative artwork for navigation, not a preview of private recommendations.
  discoveryCovers = playlists.map(item => item.imageUrl).filter(Boolean);
  return playlists;
}

function discoveryCover(index) {
  return discoveryCovers?.length ? discoveryCovers[index % discoveryCovers.length] : "";
}

// 新碟上架的地区代码由网易接口定义，顺序也用于页面上的地区切换。
const NEW_ALBUM_AREAS = [["ALL", "全部"], ["ZH", "华语"], ["EA", "欧美"], ["KR", "韩国"], ["JP", "日本"]];
const NEW_ALBUM_AREA_NAMES = Object.fromEntries(NEW_ALBUM_AREAS);
// 歌手分类与地区代码由网易接口定义，顺序也用于页面上的筛选栏。
const ARTIST_AREAS = [["-1", "全部"], ["7", "华语"], ["96", "欧美"], ["8", "日本"], ["16", "韩国"], ["0", "其他"]];
const ARTIST_TYPES = [["-1", "全部"], ["1", "男歌手"], ["2", "女歌手"], ["3", "乐队"]];
const TOP_SONG_AREAS = [["0", "全部"], ["7", "华语"], ["96", "欧美"], ["8", "日本"], ["16", "韩国"]];
// 首页发现 block 里只接宿主能渲染的类型；播客、视频、话题和外部小程序交给后续。
const HOMEPAGE_BLOCKS = {
  HOMEPAGE_BLOCK_PLAYLIST_RCMD: "推荐歌单",
  HOMEPAGE_BLOCK_MGC_PLAYLIST: "推荐歌单",
  HOMEPAGE_BLOCK_OFFICIAL_PLAYLIST: "官方歌单",
  HOMEPAGE_BLOCK_STYLE_RCMD: "风格推荐",
  HOMEPAGE_BLOCK_NEW_ALBUM_NEW_SONG: "新歌新碟",
  HOMEPAGE_MUSIC_CALENDAR: "音乐日历",
};
// 每日推荐在本地留档，历史日推不必依赖官方黑胶回看。
const DAILY_HISTORY_KEY = "dailyHistory";
const DAILY_HISTORY_LIMIT = 120;
// 导入任务的终态；非终态继续提示等待，不把它当成失败。
const IMPORT_FINISHED = new Set(["COMPLETE", "FAILED", "PLAYLIST_DELETE", "PLAYLIST_FULL_SOME_SUCCESS", "PLAYLIST_FULL_NONE_SUCCESS", "RECOGNIZE_NO_SONGS"]);
const IMPORT_MESSAGES = {
  IMPORTING: "网易云正在匹配歌曲并导入",
  COMPLETE: "导入完成",
  FAILED: "导入失败，请检查歌单内容",
  PLAYLIST_DELETE: "目标歌单已删除",
  PLAYLIST_FULL_SOME_SUCCESS: "歌单已满，仅部分歌曲导入成功",
  PLAYLIST_FULL_NONE_SUCCESS: "歌单已满，没有歌曲导入成功",
  RECOGNIZE_NO_SONGS: "没有识别到可导入的歌曲",
};

// 页面 id 用 encodeURIComponent 携带分类名，避免分类里的 / 和 & 干扰分隔符。
function pageName(value) {
  return encodeURIComponent(String(value));
}

function pageValue(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

// 宿主把输入值按 URL 查询转义后放进 page："+" 是空格，%2B 才是加号。
function queryValue(value) {
  try { return decodeURIComponent(String(value).replace(/\+/g, " ")); } catch { return value; }
}

// 导入页在宿主支持页面输入时直接填写；旧版宿主忽略 input，仍从设置读取。
const IMPORT_INPUT = {
  label: "歌曲文字或歌单链接",
  placeholder: "每行「歌名 歌手」，或粘贴歌单分享链接（最多 10 个）",
  submit: "导入",
  page: "import:input:{value}",
};

async function newAlbumsPage(area, offset) {
  const data = await request("/api/album/new", { area, limit: PAGE_SIZE, offset, total: "true" });
  if (!Array.isArray(data.albums)) throw new Error("网易云未返回有效的新碟列表");
  const albums = data.albums.map(toAlbum);
  const more = Number(data.total) > offset + albums.length ? `albums:${area}:${offset + albums.length}` : "";
  return {
    title: `新碟上架 · ${NEW_ALBUM_AREA_NAMES[area] || "全部"}`,
    sections: [
      { title: "地区", filters: NEW_ALBUM_AREAS.map(([code, name]) => ({ title: name, page: `albums:${code}:0`, active: code === area })) },
      { albums, empty: "暂时没有新碟", morePage: more },
    ],
  };
}

async function plazaTags() {
  const data = await request("/api/playlist/hottags");
  // 首页热标签已经够用，全部 70 个分类放在「全部分类」页。
  return (data.tags || []).map(tag => tag.name).filter(Boolean).slice(0, 5);
}

async function plazaPage(cat, order, offset) {
  const data = await request("/api/playlist/list", { cat, order, limit: PAGE_SIZE, offset, total: "true" });
  if (!Array.isArray(data.playlists)) throw new Error("网易云未返回有效的歌单列表");
  const playlists = data.playlists.map(toPlaylist);
  const more = data.more ? `plaza:${pageName(cat)}:${order}:${offset + playlists.length}` : "";
  const sections = [{
    title: "排序", filters: [
      { title: "最热", page: `plaza:${pageName(cat)}:hot:0`, active: order === "hot" },
      { title: "最新", page: `plaza:${pageName(cat)}:new:0`, active: order === "new" },
      { title: "全部分类", page: "plaza-cats" },
    ],
  }];
  if (!offset) {
    sections.push({ title: "热门分类", filters: (await plazaTags()).map(name => ({ title: name, page: `plaza:${pageName(name)}:hot:0`, active: name === cat })) });
  }
  sections.push({ playlists, empty: "暂时没有歌单", morePage: more });
  return { title: `歌单广场 · ${cat}`, sections };
}

async function plazaCategoriesPage() {
  const data = await request("/api/playlist/catalogue");
  const names = data.categories || {};
  const groups = new Map();
  for (const item of data.sub || []) {
    const group = names[item.category] || "其他";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(item.name);
  }
  const sections = [{ title: "返回", links: [{ title: "歌单广场", page: "plaza" }] }];
  for (const [title, categories] of groups) {
    sections.push({ title, links: categories.filter(Boolean).map(name => ({ title: name, page: `plaza:${pageName(name)}:hot:0` })) });
  }
  return { title: "歌单分类", sections };
}

async function highQualityPage(cat, lasttime) {
  // 标签接口失败时只影响分类入口，不该拖垮歌单列表。
  const [data, tags] = await Promise.all([
    request("/api/playlist/highquality/list", { cat, limit: PAGE_SIZE, lasttime, total: "true" }),
    request("/api/playlist/highquality/tags").catch(() => ({})),
  ]);
  if (!Array.isArray(data.playlists)) throw new Error("网易云未返回有效的精品歌单");
  const playlists = data.playlists.map(toPlaylist);
  const more = data.more && data.lasttime ? `highquality:${pageName(cat)}:${data.lasttime}` : "";
  const genres = (tags.tags || []).map(tag => tag.name).filter(Boolean).slice(0, 5);
  // 默认的「全部」或当前分类可能不在热门标签里，仍要显示当前选择。
  if (!genres.includes(cat)) genres.unshift(cat);
  const sections = [{
    title: "精品分类",
    filters: genres.map(name => ({ title: name, page: `highquality:${pageName(name)}:0`, active: name === cat })),
  }, { playlists, empty: "暂时没有精品歌单", morePage: more }];
  return { title: `精品歌单 · ${cat}`, sections };
}

async function newSongsPage() {
  const data = await request("/api/personalized/newsong", { type: "recommend", limit: PAGE_SIZE });
  const songs = (data.result || []).map(item => item.song).filter(item => item && item.id);
  const tracks = (await songDetails(songs.map(item => item.id), songs)).map(toTrack);
  return { title: "推荐新音乐", sections: [{ tracks, empty: "暂时没有推荐新音乐" }] };
}

// 关注新歌走 eapi 客户端接口，返回的是按歌手分组的新作品区块；
// 这里把区块里的歌曲摊平，并用 publishTime 作为下一页游标。
async function newReleasesPage(cursor) {
  await requireAccount();
  const activeSession = currentSession();
  const generation = epoch;
  const data = await eapi("/api/sub/artist/new/works/song-mv/list/v2", {
    startTimestamp: String(cursor || Date.now()), sourceType: 1, limit: 10, firstRequest: !cursor,
  }, { session: activeSession, keepSession: true });
  checkAccountSession(activeSession, generation);
  const payload = data.data || {};
  const works = Array.isArray(payload.newWorks) ? payload.newWorks : [];
  const songs = [];
  const seen = new Set();
  let capped = false;
  for (const work of works) {
    for (const song of work?.info?.songLists || []) {
      const id = String(song?.id || "");
      if (!id || seen.has(id)) continue;
      // 专辑区块会内联整张专辑，限制首屏总曲目，避免一次返回上千首。
      if (songs.length >= 300) { capped = true; break; }
      seen.add(id);
      songs.push(song);
    }
    if (capped) break;
  }
  const tracks = (await songDetails(songs.map(item => item.id), songs)).map(toTrack);
  const last = works[works.length - 1];
  const more = !capped && payload.hasMore && last?.publishTime ? `newreleases:${last.publishTime}` : "";
  return {
    title: "关注新歌", subtitle: "你关注的歌手的新作品",
    sections: [{ tracks, empty: "关注的歌手暂时没有新作品", morePage: more }],
  };
}

// 热搜接口和默认搜索词都是可选的入口数据；热搜为空时整页报错，
// 默认词失败只少一行，不影响榜单。
async function hotSearchPage() {
  const [hot, fallback] = await Promise.all([
    request("/api/hotsearchlist/get"),
    request("/api/search/defaultkeyword/get").catch(() => ({})),
  ]);
  const list = Array.isArray(hot.data) ? hot.data : hot.data?.data || [];
  const words = list.map(item => item?.searchWord).filter(Boolean);
  if (!words.length) throw new Error("网易云未返回热搜列表");
  const keyword = fallback.data?.realkeyword || fallback.data?.showkeyword || "";
  const sections = [];
  if (keyword) sections.push({ title: "默认搜索", links: [{ title: keyword, page: `searchq:${pageName(keyword)}` }] });
  sections.push({
    title: "热搜榜",
    // 热搜词没有图，宿主会排成紧凑胶囊；点开是插件内的综合搜索结果页。
    links: words.map(word => ({ title: word, page: `searchq:${pageName(word)}` })),
  });
  return { title: "热搜榜", subtitle: keyword ? `默认搜索：${keyword}` : "", sections };
}

// 热搜词点进来后按歌曲、歌手、专辑、歌单分组展示首批结果，
// 不替代宿主搜索页，只补上从热搜直接看结果的入口。
async function searchResultsPage(word) {
  const [tracks, artists, albums, playlists] = await Promise.all([
    search({ query: word, kind: "tracks" }),
    search({ query: word, kind: "artists" }),
    search({ query: word, kind: "albums" }),
    search({ query: word, kind: "playlists" }),
  ]);
  const sections = [];
  if (tracks.tracks.length) sections.push({ title: "歌曲", tracks: tracks.tracks });
  if (artists.artists.length) sections.push({ title: "歌手", artists: artists.artists });
  if (albums.albums.length) sections.push({ title: "专辑", albums: albums.albums });
  if (playlists.playlists.length) sections.push({ title: "歌单", playlists: playlists.playlists });
  if (!sections.length) sections.push({ empty: "没有找到相关内容" });
  return { title: `搜索：${word}`, sections };
}

// 历史日推的日期列表在不同版本里放在 dates 或 data.dates，
// 统一抽出字符串日期，避免因一层包装差异整页失败。
function historyDates(data) {
  const raw = data.dates || data.data?.dates || data.data?.data?.dates || data.history || [];
  return (Array.isArray(raw) ? raw : [])
    .map(item => (typeof item === "string" ? item : item?.date))
    .filter(Boolean);
}

// 本地日期键按本机时区算，跨天以本地零点为界。
function localDateKey(date = new Date()) {
  const pad = value => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localDailyHistory() {
  const stored = host.storage.get(DAILY_HISTORY_KEY);
  return Array.isArray(stored?.days) ? stored.days : [];
}

// 只留展示需要的字段，120 天约几百 KB，不把完整接口响应写进本地存储。
function dailySnapshot(track) {
  return {
    id: track.id, name: track.name, artists: track.artists, album: track.album,
    duration: track.duration, url: track.url, unavailable: track.unavailable,
  };
}

function rememberDaily(tracks) {
  if (!tracks.length) return;
  const date = localDateKey();
  // 同一天再次打开时用最新结果替换，避免重复记录。
  const days = localDailyHistory().filter(day => day.date !== date);
  days.unshift({ date, tracks: tracks.map(dailySnapshot) });
  host.storage.set(DAILY_HISTORY_KEY, { version: 1, days: days.slice(0, DAILY_HISTORY_LIMIT) });
}

// 登录后在发现页自动留档；未登录或接口失败都静默跳过，不影响页面。
async function recordDaily() {
  const activeSession = currentSession();
  if (!activeSession.cookies?.MUSIC_U) return;
  const data = await request("/api/v3/discovery/recommend/songs", {}, { session: activeSession, keepSession: true });
  const songs = data.data?.dailySongs || [];
  if (!songs.length) return;
  rememberDaily((await songDetails(songs.map(song => song.id), songs)).map(toTrack));
}

async function dailyHistoryPage() {
  const local = localDailyHistory();
  const dates = new Set(local.map(day => day.date));
  // 官方回看需要黑胶：可用就补充日期，不可用只用本地记录。
  try {
    for (const date of historyDates(await request("/api/discovery/recommend/songs/history/recent"))) dates.add(date);
  } catch {}
  const all = [...dates].sort().reverse();
  if (!all.length) return { title: "历史日推", sections: [{ empty: "还没有本地记录，打开每日推荐后会自动保存" }] };
  return {
    title: "历史日推",
    subtitle: local.length ? `本地已记录 ${local.length} 天` : "选择日期，回看当天的每日推荐",
    sections: [{ links: all.map(date => ({ title: date, page: `daily-history:${date}` })) }],
  };
}

async function dailyHistoryDetailPage(date) {
  // 本地有记录就直接展示，离线也能回看。
  const local = localDailyHistory().find(day => day.date === date);
  if (local) return { title: `历史日推 · ${date}`, sections: [{ tracks: local.tracks, empty: "这一天没有记录到歌曲" }] };
  const data = await request("/api/discovery/recommend/songs/history/detail", { date });
  const songs = data.data?.songs || data.songs || [];
  if (!Array.isArray(songs)) throw new Error("网易云未返回历史日推歌曲");
  const tracks = (await songDetails(songs.map(item => item.id), songs)).map(toTrack);
  return { title: `历史日推 · ${date}`, sections: [{ tracks, empty: "这一天没有推荐歌曲" }] };
}

async function artistListPage(area, type, offset) {
  const data = await request("/api/v1/artist/list", { area, type, limit: PAGE_SIZE, offset, total: "true" });
  if (!Array.isArray(data.artists)) throw new Error("网易云未返回有效的歌手列表");
  const artists = data.artists.map(toArtist);
  // more 由接口直接给出；缺失时保守地不提供下一页，避免无限翻页。
  const more = data.more && artists.length ? `artists:${area}:${type}:${offset + artists.length}` : "";
  return {
    title: "歌手分类",
    sections: [
      { title: "地区", filters: ARTIST_AREAS.map(([code, name]) => ({ title: name, page: `artists:${code}:${type}:0`, active: code === String(area) })) },
      { title: "类型", filters: ARTIST_TYPES.map(([code, name]) => ({ title: name, page: `artists:${area}:${code}:0`, active: code === String(type) })) },
      { artists, empty: "没有找到歌手", morePage: more },
    ],
  };
}

async function topSongsPage(area) {
  // 新歌速递接口一次返回整批（按地区），没有 offset 分页。
  const data = await request("/api/v1/discovery/new/songs", { areaId: area });
  const songs = data.data || data.songs || data.newSongs || [];
  if (!Array.isArray(songs)) throw new Error("网易云未返回有效的新歌列表");
  // 这个接口的歌曲自带 privilege，直接映射即可，不必再查一次详情。
  const tracks = songs.map(toTrack);
  const name = Object.fromEntries(TOP_SONG_AREAS)[area] || "全部";
  return {
    title: `新歌速递 · ${name}`,
    sections: [
      { title: "地区", filters: TOP_SONG_AREAS.map(([code, label]) => ({ title: label, page: `topsongs:${code}`, active: code === String(area) })) },
      { tracks, empty: "暂时没有新歌" },
    ],
  };
}

// 曲风浏览：一级曲风下挂二级曲风，点进去看这个曲风的歌、专辑、歌单和歌手。
async function stylesPage() {
  const data = await request("/api/tag/list/get");
  const tags = Array.isArray(data.data) ? data.data : [];
  if (!tags.length) throw new Error("网易云未返回曲风列表");
  const sections = tags.map(tag => ({
    title: tag.tagName || "曲风",
    // 没有二级标签时直接把自己作为入口。
    links: (tag.childrenTags?.length ? tag.childrenTags : [tag])
      .map(child => ({ title: child.tagName, page: `style:${child.tagId}` })),
  }));
  return { title: "曲风浏览", subtitle: "按曲风找歌、专辑、歌单和歌手", sections };
}

async function stylePage(tagId) {
  if (!/^\d+$/.test(tagId)) throw fail("unsupported", "没有这个页面");
  // 四个列表各自独立，任一为空不影响其他区块。
  const [head, songs, albums, playlists, artists] = await Promise.all([
    request("/api/style-tag/home/head", { tagId }),
    request("/api/style-tag/home/song", { tagId, size: PAGE_SIZE, cursor: 0, sort: 0 }),
    request("/api/style-tag/home/album", { tagId, size: PAGE_SIZE, cursor: 0, sort: 0 }),
    request("/api/style-tag/home/playlist", { tagId, size: PAGE_SIZE, cursor: 0, sort: 0 }),
    request("/api/style-tag/home/artist", { tagId, size: PAGE_SIZE, cursor: 0, sort: 0 }),
  ]);
  const info = head.data || {};
  const songsList = songs.data?.songs || [];
  const tracks = (await songDetails(songsList.map(item => item.id), songsList)).map(toTrack);
  const sections = [];
  if (tracks.length) sections.push({ title: "歌曲", tracks });
  if (albums.data?.albums?.length) sections.push({ title: "专辑", albums: albums.data.albums.map(toAlbum) });
  if (playlists.data?.playlist?.length) sections.push({ title: "歌单", playlists: playlists.data.playlist.map(toPlaylist) });
  if (artists.data?.artists?.length) sections.push({ title: "歌手", artists: artists.data.artists.map(toArtist) });
  if (!sections.length) sections.push({ empty: "这个曲风暂时没有内容" });
  return { title: info.name || "曲风", description: info.desc || "", sections };
}

// 每日风格推荐和私人 DJ 走客户端 eapi，必须登录。
async function styleDailyPage() {
  await requireAccount();
  const data = await eapi("/api/homepage/category/daily/song/list", {}, { keepSession: true });
  const songs = data.data?.dailySongs || [];
  const tags = data.data?.tags?.tagVOList || [];
  // 列表里的歌没有 privilege，统一查一次详情再映射。
  const tracks = (await songDetails(songs.map(item => item.id), songs)).map(toTrack);
  return {
    title: "每日风格推荐",
    subtitle: tags.length ? `按你设置的风格：${tags.map(tag => tag.tagName).join("、")}` : "",
    sections: [
      { tracks, empty: "今天还没有风格推荐" },
      { links: [{ title: "设置风格", page: "style-daily-config" }] },
    ],
  };
}

// 配置页用筛选条展示每个分类下的风格；点一下即按该分类保存。
async function styleConfigPage() {
  await requireAccount();
  const [configs, current] = await Promise.all([
    eapi("/api/homepage/daily/song/config/get", {}, { keepSession: true }),
    eapi("/api/homepage/category/daily/song/list", {}, { keepSession: true }),
  ]);
  const selected = new Set((current.data?.tags?.tagVOList || []).map(tag => String(tag.tagId)));
  const sections = (configs.data?.categorys || []).map(category => ({
    title: category.categoryName || "风格",
    filters: (category.tagVOList || []).map(tag => ({
      title: tag.tagName,
      page: `style-daily-set:${tag.categoryId || category.categoryId}:${tag.tagId}`,
      active: selected.has(String(tag.tagId)),
    })),
  })).filter(section => section.filters.length);
  sections.push({ links: [{ title: "返回每日风格推荐", page: "style-daily" }] });
  return { title: "每日风格推荐设置", subtitle: "点一个风格即保存，每天按它生成推荐", sections };
}

async function styleConfigSave(categoryId, tagId) {
  if (!/^\d+$/.test(categoryId) || !/^\d+$/.test(tagId)) throw fail("unsupported", "没有这个页面");
  await requireAccount();
  await eapi("/api/homepage/daily/song/tag/save", {
    tags: JSON.stringify({ tagIds: [Number(tagId)], categoryId: Number(categoryId) }),
  }, { keepSession: true });
  return styleConfigPage();
}

const AIDJ_STATION = "AIDJ";
const AIDJ_VOICES_KEY = "aidjVoices";
const AIDJ_NAME = "私人 DJ";

// 语音直链带签名，只在这里登记，后续取流按 audioId 查回。
function aidjVoiceStore() {
  if (aidjVoices) return aidjVoices;
  const stored = host.storage.get(AIDJ_VOICES_KEY) || {};
  const now = Date.now();
  aidjVoices = new Map(Object.entries(stored).filter(([, entry]) => entry?.url && entry.expires > now));
  return aidjVoices;
}

function rememberAidjVoices(resources) {
  const store = aidjVoiceStore();
  let changed = false;
  for (const resource of resources) {
    if (resource?.type !== "audio") continue;
    const audio = (resource.value?.audioList || []).find(item => item?.audioId && item?.audioUrl);
    if (!audio) continue;
    // validTime 是秒，缺省按接口惯例的 24 小时处理。
    const ttl = (Number(audio.validTime) || 86399) * 1000;
    store.set(String(audio.audioId), { url: secureURL(audio.audioUrl), expires: Date.now() + ttl });
    changed = true;
  }
  if (!changed) return;
  // 清掉过期项，并保留最近 200 段，长时间使用不会无限增长。
  const now = Date.now();
  const kept = [...store].filter(([, entry]) => entry.expires > now).slice(-200);
  aidjVoices = new Map(kept);
  host.storage.set(AIDJ_VOICES_KEY, Object.fromEntries(kept));
}

function aidjVoiceURL(value) {
  const match = /^aidj:(.+)$/.exec(String(value));
  if (!match) return "";
  const entry = aidjVoiceStore().get(match[1]);
  return entry && entry.expires > Date.now() ? entry.url : "";
}

// 每次请求推进时间戳，服务端才会给出下一批推荐；同一时间戳会重复上一批。
async function aidjBatch() {
  const stamp = Math.max(Date.now(), aidjStamp + 1);
  aidjStamp = stamp;
  const data = await eapi("/api/aidj/content/rcmd/info", {
    extInfo: JSON.stringify({ noAidjToAidj: false, lastRequestTimestamp: stamp, listenedTs: false }),
  }, { keepSession: true });
  const resources = data.data?.aiDjResources || [];
  rememberAidjVoices(resources);
  return { resources, tagName: data.data?.tagName || "" };
}

// 歌曲和主持语音按接口给出的顺序混排；语音借用前一首歌的封面，
// 没有歌曲时用首页图，避免在列表里出现一块空白。
function aidjTracks(resources, fallbackCover = "") {
  const tracks = [];
  let cover = fallbackCover;
  for (const resource of resources) {
    const value = resource?.value || {};
    if (resource?.type === "song" && value.songData) {
      const track = toTrack(value.songData);
      if (track.album?.imageUrl) cover = track.album.imageUrl;
      tracks.push(track);
      continue;
    }
    if (resource?.type !== "audio") continue;
    const audio = (value.audioList || []).find(item => item?.audioId && item?.audioUrl);
    if (!audio) continue;
    tracks.push({
      id: `aidj:${audio.audioId}`,
      name: audio.textType ? `${AIDJ_NAME}·${audio.textType}` : AIDJ_NAME,
      artists: [{ id: "", name: AIDJ_NAME }],
      album: { id: "", name: AIDJ_NAME, imageUrl: cover },
      duration: Math.round((Number(audio.duration) || 0) * 1000),
      url: "",
      unavailable: false,
    });
  }
  return tracks;
}

async function privateDjPage() {
  await requireAccount();
  const { resources, tagName } = await aidjBatch();
  const tracks = aidjTracks(resources, discoveryCover(0));
  const description = "按你的口味连续推荐，DJ 会穿插讲解";
  return {
    title: AIDJ_NAME,
    subtitle: tagName || description,
    sections: [
      // 这一页只预览本轮内容；点这张卡从同一个站开始，播放到末尾由 stationNext 接着生成。
      { stations: [{ id: AIDJ_STATION, name: AIDJ_NAME, description, imageUrl: tracks[0]?.album?.imageUrl || discoveryCover(0) }] },
      { title: "本轮推荐", tracks, empty: "暂时没有 DJ 推荐" },
    ],
  };
}

const LISTEN_API = "/api/content/activity/listen/data";
// 时段代码由接口定义，顺序固定，页面按这个顺序显示分布。
const LISTEN_PERIOD_NAMES = {
  early_morning: "清晨", morning: "上午", noon: "中午",
  afternoon: "下午", night: "夜晚", deep_night: "深夜",
};

// 听歌数据里时长单位不统一：总时长（totalDuration）和年度（yearItems[].playDuration）按秒，
// 周/月实时报告（playDuration）与每日分布（durationDetails[].duration）按分钟。
function listenDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

function listenDayLabel(period) {
  const date = new Date(`${period}T00:00:00`);
  return Number.isNaN(date.getTime()) ? String(period || "") : `周${"日一二三四五六"[date.getDay()]}`;
}

function listenDate(ms) {
  const date = new Date(Number(ms));
  return Number.isNaN(date.getTime()) ? "" : `${date.getMonth() + 1}月${date.getDate()}日`;
}

// 今日和排行接口只给歌曲摘要，用一次详情请求补齐时长与封面；
// 详情失败时退回摘要，页面仍然能播。
function listenTrack(item, detail) {
  const playCount = Number(item.playCount) || 0;
  if (detail) return { ...toTrack(detail), playCount };
  return {
    id: String(item.songId), name: item.songName || "",
    artists: (item.artists || []).map(artist => ({ id: String(artist.artistId || ""), name: artist.artistName || "" })),
    album: { id: "", name: item.albumName || "", imageUrl: artworkURL(item.picUrl) },
    duration: 0, unavailable: false, playCount,
  };
}

function listenMonthLabel(period) {
  const date = new Date(`${period}T00:00:00`);
  return Number.isNaN(date.getTime()) ? String(period || "") : `${date.getMonth() + 1}月${date.getDate()}日`;
}

// 统计只给榜单歌曲的摘要；要补歌手头像时再按 id 取一次歌曲详情。
async function listenTracksWithDetails(items) {
  const ids = [...new Set((items || []).map(item => String(item.songId || "")).filter(id => /^\d+$/.test(id)))];
  const details = ids.length ? await songDetails(ids, [], { keepSession: true }).catch(() => []) : [];
  const detailOf = new Map(details.map(track => [String(track.id), track]));
  return (items || []).filter(item => item?.songId).map(item => listenTrack(item, detailOf.get(String(item.songId))));
}

const artistCoverCache = new Map();

// 歌曲详情通常不带歌手头像，按 id 再查一次歌手信息；同一进程内缓存。
async function artistCover(id) {
  if (!id) return "";
  if (artistCoverCache.has(id)) return artistCoverCache.get(id);
  const detail = await request(`/api/v1/artist/${id}`).catch(() => null);
  const artist = detail?.artist;
  const cover = artworkURL(artist?.img1v1Url || artist?.picUrl) || "";
  artistCoverCache.set(id, cover);
  return cover;
}

// 歌手榜从歌曲榜聚合；头像补齐后交给宿主，缺失时仍回退首字。
async function topArtistsFromTracks(tracks, limit = 6) {
  const grouped = new Map();
  for (const track of tracks) {
    const plays = Number(track.playCount) || 0;
    for (const artist of track.artists || []) {
      const key = artist.id || artist.name;
      if (!key || !artist.name) continue;
      const entry = grouped.get(key) || { id: artist.id || "", name: artist.name, cover: artist.imageUrl || "", plays: 0 };
      entry.plays += plays;
      if (!entry.cover) entry.cover = artist.imageUrl || "";
      grouped.set(key, entry);
    }
  }
  const items = [...grouped.values()].sort((a, b) => b.plays - a.plays).slice(0, limit);
  await Promise.all(items.map(async (item) => {
    if (!item.cover) item.cover = await artistCover(item.id);
  }));
  return items.map(({ id, name, cover, plays }) => {
    const item = { name };
    if (id) item.id = id;
    if (cover) item.cover = cover;
    if (plays > 0) item.plays = plays;
    return item;
  });
}

// 统计协议只交原始数值，宿主自绘；不能反解析 browse 里已经格式化好的文案。
// 各块接口都可能失败，失败的那块就不出现，不能用 0 冒充。
export async function statistics({ period } = {}) {
  await requireAccount();
  const optional = promise => promise.catch(error => {
    if (error.code === "signIn") throw error;
    return null;
  });
  const stats = { schema: 1, periods: ["today", "week", "month", "year"], period: period || "today" };
  if (!stats.periods.includes(stats.period)) stats.period = "today";
  const positive = value => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  const topSongs = items => (items || [])
    .filter(item => item?.songName)
    .slice(0, 20)
    .map(item => {
      const plays = positive(item.playCount);
      const song = {
        id: String(item.songId || ""),
        name: item.songName,
        artist: (item.artists || []).map(artist => artist.artistName).filter(Boolean).join(" / "),
        cover: artworkURL(item.picUrl || item.album?.picUrl),
      };
      if (plays > 0) song.plays = plays;
      return song;
    });
  if (stats.period === "year") {
    const year = await optional(eapi(`${LISTEN_API}/year/report`, {}, { keepSession: true }));
    const items = year?.data?.yearItems || [];
    const current = items.find(item => Number(item.year) === new Date().getFullYear()) || items.at(-1);
    if (current) {
      const seconds = positive(current.playDuration);
      const plays = positive(current.playNum);
      if (seconds !== undefined) stats.totalMs = seconds * 1000;
      if (plays !== undefined) stats.plays = plays;
    }
    return stats;
  }
  if (stats.period === "today" || stats.period === "week") {
    const week = await optional(eapi(`${LISTEN_API}/realtime/report`, { type: "week" }, { keepSession: true }));
    const block = week?.data?.listenTimeDistributionBlock;
    const days = block?.durationDetails || [];
    if (stats.period === "today") {
      const today = days.find(day => day.period === localDateKey());
      const minutes = positive(today?.duration);
      if (minutes !== undefined) {
        stats.totalMs = minutes * 60000;
        stats.daily = [{ date: today.period, ms: minutes * 60000 }];
      }
      const rank = await optional(eapi(`${LISTEN_API}/today/song/play/rank`, {}, { keepSession: true }));
      const items = rank?.data?.songDTOs || [];
      const songs = topSongs(items);
      if (songs.length) stats.topSongs = songs;
      const artists = await topArtistsFromTracks(await listenTracksWithDetails(items));
      if (artists.length) stats.topArtists = artists;
    } else {
      const minutes = positive(block?.playDuration);
      if (minutes !== undefined) stats.totalMs = minutes * 60000;
      const daily = days
        .map(day => ({ date: String(day.period || ""), ms: Math.max(0, positive(day.duration) ?? 0) * 60000 }))
        .filter(day => day.date);
      if (daily.length) stats.daily = daily;
    }
    return stats;
  }
  const [month, rank] = await Promise.all([
    optional(eapi(`${LISTEN_API}/realtime/report`, { type: "month" }, { keepSession: true })),
    optional(eapi(`${LISTEN_API}/song/play/rank`, { type: "month" }, { keepSession: true })),
  ]);
  const block = month?.data?.listenTimeDistributionBlock;
  const minutes = positive(block?.playDuration);
  if (minutes !== undefined) stats.totalMs = minutes * 60000;
  const daily = (block?.durationDetails || [])
    .map(day => ({ date: String(day.period || ""), ms: Math.max(0, positive(day.duration) ?? 0) * 60000 }))
    .filter(day => day.date);
  if (daily.length) stats.daily = daily;
  const items = rank?.data?.songItems || [];
  const songs = topSongs(items);
  if (songs.length) stats.topSongs = songs;
  const artists = await topArtistsFromTracks(await listenTracksWithDetails(items));
  if (artists.length) stats.topArtists = artists;
  return stats;
}

function listenBars(details, labelOf = listenDayLabel) {
  return (details || []).map(day => {
    const minutes = Number(day.duration) || 0;
    return { label: labelOf(day.period), value: minutes, text: listenDuration(minutes * 60) };
  });
}

async function listenPage() {
  await requireAccount();
  const now = Date.now();
  // 报告只给已结束的周期，最近几周未必有内容：并行取四周，选最近的一份。
  const reports = [7, 14, 21, 28].map(days =>
    eapi(`${LISTEN_API}/report`, { type: "week", endTime: now - days * 86400000 }, { keepSession: true }).catch(() => null));
  const optional = promise => promise.catch(error => {
    if (error.code === "signIn") throw error;
    return null;
  });
  const [total, today, week, month, rank, year] = await Promise.all([
    optional(eapi(`${LISTEN_API}/total`, {}, { keepSession: true })),
    optional(eapi(`${LISTEN_API}/today/song/play/rank`, {}, { keepSession: true })),
    optional(eapi(`${LISTEN_API}/realtime/report`, { type: "week" }, { keepSession: true })),
    optional(eapi(`${LISTEN_API}/realtime/report`, { type: "month" }, { keepSession: true })),
    optional(eapi(`${LISTEN_API}/song/play/rank`, { type: "month" }, { keepSession: true })),
    optional(eapi(`${LISTEN_API}/year/report`, {}, { keepSession: true })),
  ]);
  const weekBlock = week?.data?.listenTimeDistributionBlock;
  const monthBlock = month?.data?.listenTimeDistributionBlock;
  const weekDays = weekBlock?.durationDetails || [];
  const monthDays = monthBlock?.durationDetails || [];
  const todayMinutes = Number(weekDays.find(day => day.period === localDateKey())?.duration) || 0;
  const totalDuration = Number(total?.data?.totalDuration) || 0;

  const todayItems = today?.data?.songDTOs || [];
  const rankItems = rank?.data?.songItems || [];
  const ids = [...new Set([...todayItems, ...rankItems].map(item => String(item.songId || ""))
    .filter(id => /^\d+$/.test(id)))];
  const details = ids.length ? await songDetails(ids, [], { keepSession: true }).catch(() => []) : [];
  const detailOf = new Map(details.map(track => [String(track.id), track]));
  const todayTracks = todayItems.filter(item => item?.songId)
    .map(item => listenTrack(item, detailOf.get(String(item.songId))));
  const rankTracks = rankItems.filter(item => item?.songId)
    .map(item => listenTrack(item, detailOf.get(String(item.songId))));
  const years = year?.data?.yearItems || [];

  // 周报各块并非每周都有，取最近一份真正带内容的报告。
  const report = (await Promise.all(reports)).map(r => r?.data).find(data => data &&
    (data.listenTimeBlock || data.listenTimeDistributionBlock || data.topSongBlock ||
      data.topArtistBlock || data.topStyleBlock || data.topLanguageBlock));

  const sections = [{
    title: "总收听",
    // 宿主按 kind 识别报告区块，不依赖中文标题；标题可随文案调整。
    kind: "listen.total",
    stats: [
      { label: "累计", value: listenDuration(totalDuration) },
      { label: "今天", value: listenDuration(todayMinutes * 60) },
      { label: "本周", value: listenDuration((Number(weekBlock?.playDuration) || 0) * 60), hint: `听了 ${Number(weekBlock?.listenDays) || 0} 天` },
      { label: "本月", value: listenDuration((Number(monthBlock?.playDuration) || 0) * 60), hint: `听了 ${Number(monthBlock?.listenDays) || 0} 天` },
    ],
  }];
  if (todayTracks.length) sections.push({ title: "今日收听", kind: "listen.today", tracks: todayTracks });
  if (weekDays.some(day => Number(day.duration) > 0)) sections.push({ title: "本周分布", kind: "listen.week", bars: listenBars(weekDays) });
  if (monthDays.some(day => Number(day.duration) > 0)) sections.push({ title: "本月分布", kind: "listen.month", bars: listenBars(monthDays, listenMonthLabel) });
  if (rankTracks.length) sections.push({ title: "本月排行", kind: "listen.rank", tracks: rankTracks });
  if (years.length) {
    sections.push({
      title: "年度足迹",
      kind: "listen.years",
      bars: years.map(item => ({
        label: String(item.year || ""), value: Number(item.playNum) || 0,
        text: `${Number(item.playNum) || 0} 次 · ${listenDuration(item.playDuration)}`,
      })),
    });
  }
  if (report) {
    const stats = [];
    for (const item of report.listenTimeBlock?.sections || []) {
      if (item.type === "totalPlayWeek") {
        // valueA 是本周有收听记录的天数，不是分钟。
        stats.push({ label: item.field || "本周共听", value: `${item.valueA || "0"} 天`, hint: item.textB || "" });
      } else if (item.type === "maxPlayWeek" || item.type === "maxBpm") {
        stats.push({ label: item.field || "本周", value: item.textB || "", hint: listenDate(item.valueA) });
      }
    }
    const topSong = report.topSongBlock?.sections?.[0];
    if (topSong?.songName) {
      stats.push({
        label: topSong.field || "最爱歌曲", value: topSong.songName, kind: "song",
        hint: (topSong.artists || []).map(artist => artist.artistName).filter(Boolean).join(" / "),
      });
    }
    const topArtist = report.topArtistBlock?.sections?.[0];
    if (topArtist?.artistName) stats.push({ label: topArtist.field || "最爱歌手", value: topArtist.artistName, kind: "artist" });
    if (report.topStyleBlock?.genreName) stats.push({ label: "最爱风格", value: report.topStyleBlock.genreName, kind: "style" });
    // 时段分布的 duration 以分钟计。
    const periodBars = (report.listenTimeBlock?.circleTimePeriodDurations || []).map(item => ({
      label: LISTEN_PERIOD_NAMES[item.period] || item.period,
      value: Number(item.duration) || 0,
      text: `${Number(item.duration) || 0} 分钟`,
    }));
    const from = listenDate(report.startTime), to = listenDate(report.endTime);
    sections.push({
      title: from && to ? `最近报告 · ${from}–${to}` : "最近报告",
      kind: "listen.recap",
      stats: stats.length ? stats : undefined,
      bars: periodBars.length ? periodBars : undefined,
      empty: "这周还没有生成报告",
    });
  }
  return { title: "听歌足迹", subtitle: `累计收听 ${listenDuration(totalDuration)}`, sections };
}

// 播客发现：推荐、热门、精选、分类和榜单入口放在同一页；
// 单块接口失败只少一块，不影响其他入口。
async function podcastPage() {
  const [hot, picked, personal, paid, categoryData] = await Promise.all([
    eapi("/api/djradio/hot/v1", { limit: 12, offset: 0 }, { keepSession: true }).catch(() => null),
    eapi("/api/djradio/recommend/v1", {}, { keepSession: true }).catch(() => null),
    eapi("/api/djradio/personalize/rcmd", { limit: 12 }, { keepSession: true }).catch(() => null),
    eapi("/api/djradio/toplist/pay", { limit: 12 }, { keepSession: true }).catch(() => null),
    eapi("/api/djradio/category/get", {}, { keepSession: true }).catch(() => null),
  ]);
  // 同一个播客可能同时出现在热门和精选里，按 id 去重后再分区块。
  const seen = new Set();
  const toShows = items => (items || [])
    .filter(item => item?.id && !seen.has(String(item.id)) && seen.add(String(item.id)))
    .map(toShow);
  const sections = [];
  const add = (title, items) => {
    const shows = toShows(items);
    if (shows.length) sections.push({ title, shows });
  };
  add("热门播客", hot?.djRadios);
  add("精选播客", picked?.djRadios);
  add("个性推荐", personal?.data);
  add("付费精选", paid?.data?.list);
  const categories = (categoryData?.categories || []).filter(category => category?.id);
  if (categories.length) {
    sections.push({ title: "播客分类", links: categories.map(category => ({
      title: category.name || "分类",
      page: `podcast-category:${category.id}`,
      imageUrl: artworkURL(category.picWebUrl || category.pic96x96Url),
    })) });
  }
  sections.push({ title: "电台榜单", links: [
    { title: "新晋电台", page: "podcast-chart:new" },
    { title: "热门电台", page: "podcast-chart:hot" },
    { title: "付费精选", page: "podcast-chart:pay" },
    { title: "节目榜", page: "podcast-chart:program" },
  ] });
  return { title: "播客发现", subtitle: "热门、精选与分类", sections };
}

async function podcastCategoryPage(categoryId) {
  const [data, categoryData] = await Promise.all([
    eapi("/api/djradio/hot/v1", { cateId: categoryId, limit: 24, offset: 0 }, { keepSession: true }),
    eapi("/api/djradio/category/get", {}, { keepSession: true }).catch(() => null),
  ]);
  const name = (categoryData?.categories || []).find(category => String(category.id) === String(categoryId))?.name || "播客分类";
  return {
    title: name,
    subtitle: "这个分类下的热门播客",
    sections: [{ shows: (data.djRadios || []).map(toShow), empty: "这个分类暂时没有播客" }],
  };
}

async function podcastChartPage(type) {
  if (type === "program") {
    const data = await eapi("/api/program/toplist/v1", { limit: 30, offset: 0 }, { keepSession: true });
    const tracks = (data.toplist || []).map(item => item.program).filter(Boolean)
      .map(program => toEpisode(program, program.radio || {}));
    return { title: "节目榜", sections: [{ tracks, empty: "暂时没有节目榜" }] };
  }
  const paid = type === "pay";
  const data = await eapi(paid ? "/api/djradio/toplist/pay" : "/api/djradio/toplist",
    paid ? { limit: 30 } : { limit: 30, offset: 0, type: type === "hot" ? 1 : 0 }, { keepSession: true });
  const items = paid ? data.data?.list : data.toplist;
  return {
    title: paid ? "付费精选" : type === "hot" ? "热门电台榜" : "新晋电台榜",
    sections: [{ shows: (items || []).map(toShow), empty: "暂时没有电台榜" }],
  };
}

async function difmPage() {
  await requireAccount();
  const [data, subscribed] = await Promise.all([
    request("/api/dj/difm/all/style/channel", { sources: "[0]" }),
    difmSubscribed(),
  ]);
  const favorites = (subscribed || []).map(channel => ({
    title: channel.chineseName || channel.name || "频道",
    page: `difm:${channel.id}`,
    imageUrl: artworkURL(channel.cover),
  }));
  const sections = (data.data?.list || []).map(category => ({
    title: category.chineseName || category.name || "DIFM 电台",
    links: (category.channels || []).map(channel => ({
      title: channel.chineseName || channel.name,
      page: `difm:${channel.id}`,
      imageUrl: artworkURL(channel.cover),
    })),
  })).filter(section => section.links.length);
  if (favorites.length) sections.unshift({ title: "我的收藏", links: favorites });
  if (!sections.length) sections.push({ empty: "暂时没有 DIFM 频道" });
  return { title: "DIFM 电台", subtitle: "按风格持续播放", sections };
}

// DIFM 的音频是列表里单独给的直链，不是歌曲版权库里能取流的地址；
// 记下曲目属于哪个频道，取流时按频道重新拿一次带签名的地址。
const difmTrackChannels = new Map();
const DIFM_TRACKS_KEY = "difmTracks";

function rememberDifmTracks(tracks, channelId) {
  const stored = host.storage.get(DIFM_TRACKS_KEY) || {};
  for (const item of tracks) {
    const id = String(item.id);
    difmTrackChannels.set(id, String(channelId));
    stored[id] = String(channelId);
  }
  const ids = Object.keys(stored);
  for (const id of ids.slice(0, Math.max(0, ids.length - 200))) delete stored[id];
  // 内存映射也设上限，长时间浏览不会无限增长。
  while (difmTrackChannels.size > 500) difmTrackChannels.delete(difmTrackChannels.keys().next().value);
  host.storage.set(DIFM_TRACKS_KEY, stored);
}

function difmChannelOf(id) {
  if (difmTrackChannels.has(id)) return difmTrackChannels.get(id);
  const stored = host.storage.get(DIFM_TRACKS_KEY) || {};
  return stored[id] ? String(stored[id]) : "";
}

async function difmChannelPage(channelId) {
  if (!/^\d+$/.test(channelId)) throw fail("unsupported", "没有这个页面");
  await requireAccount();
  // 这个接口一次只给 5 首，同一频道重复请求返回同一批，没有翻页。
  const [data, subscribed] = await Promise.all([
    request("/api/dj/difm/playing/tracks/list", { limit: 5, source: 0, channelId }),
    difmSubscribed(),
  ]);
  const list = data.data?.list || [];
  rememberDifmTracks(list, channelId);
  const tracks = list.map(item => ({
    id: String(item.id), name: item.name || "",
    artists: item.artist ? [{ id: "", name: item.artist }] : [],
    album: { id: "", name: "", imageUrl: artworkURL(item.cover) },
    duration: (item.duration || 0) * 1000, url: `${SITE}/song?id=${item.id}`, unavailable: false,
  }));
  const saved = subscribed ? subscribed.some(channel => String(channel.id) === String(channelId)) : null;
  return {
    title: "DIFM 电台",
    sections: [
      { tracks, empty: "这个频道暂时没有可播放的曲目" },
      // 收藏状态查询失败时（非登录问题）不给按钮，避免显示反了。
      ...(saved === null ? [] : [{ links: [{ title: saved ? "取消收藏频道" : "收藏频道", page: `difm-fav:${channelId}:${saved ? "off" : "on"}` }] }]),
    ],
  };
}

// 收藏列表失败时返回 null 表示状态未知；登录失效仍要抛给宿主。
async function difmSubscribed() {
  try {
    const data = await request("/api/dj/difm/subscribe/channels/get", {}, { keepSession: true });
    return data.data?.list || [];
  } catch (error) {
    if (error.code === "signIn") throw error;
    return null;
  }
}

async function difmFavorite(channelId, action) {
  if (!/^\d+$/.test(channelId)) throw fail("unsupported", "没有这个页面");
  await requireAccount();
  await eapi(action === "off" ? "/api/dj/difm/channel/unsubscribe" : "/api/dj/difm/channel/subscribe",
    { id: channelId }, { keepSession: true });
  return difmChannelPage(channelId);
}

async function difmStream(id, channelId) {
  const data = await request("/api/dj/difm/playing/tracks/list", { limit: 5, source: 0, channelId }, { keepSession: true });
  const item = (data.data?.list || []).find(track => String(track.id) === id);
  const url = secureURL(item?.audio);
  if (!url) throw fail("unavailable", "这个频道的音频暂时不可用");
  if (!/^https:\/\/(?:[a-z0-9-]+\.)*music\.126\.net\//i.test(url)) throw fail("unavailable", "网易云返回了不支持的音频地址");
  return { url, type: "mp3", quality: "standard", bitRate: 128000 };
}

// 首页发现 block 把歌单、歌曲、专辑和歌手混在多个区块里，
// 这里按宿主能渲染的类型拆成 section，并全局去重。
async function homepageBlocksPage() {
  const data = await request("/api/homepage/block/page", { refresh: "false" });
  const blocks = data.data?.blocks || [];
  const sections = [];
  const seen = new Set();
  // 不同 block 可能给出同一个标题（例如两个推荐歌单区块），合并到同一个 section。
  const add = (title, key, items) => {
    if (!items.length) return;
    let section = sections.find(item => item.title === title);
    if (!section) { section = { title }; sections.push(section); }
    section[key] = [...(section[key] || []), ...items];
  };
  for (const block of blocks) {
    const base = HOMEPAGE_BLOCKS[block.blockCode];
    if (!base) continue;
    const groups = { playlists: [], tracks: [], albums: [], artists: [] };
    for (const creative of block.creatives || []) {
      for (const resource of creative.resources || []) {
        if (resource.valid === false) continue;
        const id = String(resource.resourceId || "");
        if (!id) continue;
        const key = `${resource.resourceType}:${id}`;
        if (seen.has(key)) continue;
        const ui = resource.uiElement || {};
        const title = ui.mainTitle?.title || resource.name || "";
        const imageUrl = ui.image?.imageUrl || "";
        const ext = resource.resourceExtInfo || {};
        if (resource.resourceType === "list") {
          seen.add(key);
          groups.playlists.push(toPlaylist({
            id, name: title, coverImgUrl: imageUrl,
            description: (ui.labelTexts || []).join(" · "), creator: ext.creator,
          }));
        } else if (resource.resourceType === "song" && ext.song) {
          seen.add(key);
          groups.tracks.push(toTrack(ext.song));
        } else if (["album", "digitalAlbum", "ALBUM"].includes(resource.resourceType)) {
          seen.add(key);
          groups.albums.push(toAlbum({ id, name: title, picUrl: imageUrl, artists: ext.artists }));
        } else if (resource.resourceType === "ARTIST") {
          seen.add(key);
          groups.artists.push(toArtist({ id, name: title, img1v1Url: imageUrl }));
        }
      }
    }
    if (groups.playlists.length) add(base, "playlists", groups.playlists);
    if (groups.tracks.length) add(`${base} · 歌曲`, "tracks", groups.tracks);
    if (groups.albums.length) add(`${base} · 专辑`, "albums", groups.albums);
    if (groups.artists.length) add(`${base} · 歌手`, "artists", groups.artists);
  }
  if (!sections.length) sections.push({ empty: "暂时没有首页推荐" });
  return { title: "首页推荐", subtitle: "网易云首页发现", sections };
}

// 导入内容优先用页面输入，旧版宿主没有输入行时退回插件设置。
// 页面只负责建任务、查状态，避免打开时无声地重复建任务，同一段内容只建一次。
async function importPage(page, text) {
  await requireAccount();
  const source = String(text || settingValue("importPlaylist")).trim();
  const sections = [{ input: IMPORT_INPUT }];
  if (!source) {
    sections[0].empty = "粘贴歌曲文字或歌单分享链接，点「导入」开始。旧版宿主可在插件设置里填写。";
    return { title: "歌单导入", sections };
  }
  const links = (source.match(/https?:\/\/[^\s<>"']+/g) || [])
    .map(link => link.replace(/[，。；、！？」』】）]+$/, "")).slice(0, 10);
  const stored = host.storage.get("importTask");
  let taskId = stored && stored.source === source ? String(stored.taskId || "") : "";
  if (!taskId || page.startsWith("import:new:")) {
    const name = `MyGo 导入 ${new Date().toLocaleString()}`;
    const songs = JSON.stringify(links.length
      ? links.map(link => ({ name, type: "", url: encodeURI(link) }))
      : [{ name, type: "", url: encodeURI(`rpc://playlist/import?text=${source}`) }]);
    const created = await eapi("/api/playlist/import/name/task/create", {
      playlistName: name, songs, importStarPlaylist: false, taskIdForLog: "",
    }, { keepSession: true });
    taskId = String(created.data?.taskId || created.taskId || "");
    if (!taskId) throw new Error("网易云未返回导入任务编号，请稍后重试");
    host.storage.set("importTask", { source, taskId });
  }
  const status = await eapi("/api/playlist/import/task/status/v2", {
    taskIds: JSON.stringify([Number(taskId)]),
  }, { keepSession: true });
  const tasks = status.data?.tasks;
  const row = Array.isArray(tasks) ? tasks.find(item => String(item.id) === taskId) : null;
  const state = String(row?.status || "");
  const message = row?.msg || IMPORT_MESSAGES[state] ||
    (IMPORT_FINISHED.has(state) ? "导入已结束，请到「我的歌单」查看" : "任务已提交，等待网易云处理");
  const actions = [];
  if (row?.playlistId) actions.push({ title: "打开导入的歌单", page: `imported:${row.playlistId}` });
  actions.push({ title: "刷新导入状态", page: `import:refresh:${Date.now()}`, subtitle: "稍后再查一次" });
  actions.push({ title: "重新导入", page: `import:new:${Date.now()}`, subtitle: "用当前内容再建一个任务" });
  sections[0].title = "导入状态";
  sections[0].empty = message;
  sections.push({ title: "操作", links: actions });
  return { title: "歌单导入", sections };
}


async function discoverySection() {
  try {
    return { title: "推荐歌单", playlists: await discoveryPlaylists() };
  } catch (error) {
    // Authentication failures still reach the host's sign-in flow. Optional
    // recommendations and cover art must not hide the navigation or radio.
    if (error.code === "signIn") throw error;
    return {
      title: "推荐歌单", empty: "推荐歌单暂时无法加载，点击「查看全部」重试；其他入口仍可使用。",
      morePage: "discovery",
    };
  }
}

// 首页入口打开就是歌曲列表时，用第一首的专辑封面作为卡片图；
// 未登录、接口失败或列表为空时返回空串，入口退回文字样式。
async function firstTrackCover(load) {
  try {
    const page = await load();
    const track = page.sections?.find(section => section.tracks?.length)?.tracks[0];
    return track?.album?.imageUrl || "";
  } catch {
    return "";
  }
}

export async function home() {
  // 未登录时这几个入口没有内容，也避免为了封面去碰会话；登录后并行取，最慢的一个决定打开时间。
  const signedIn = !!currentSession().profile;
  const [recommendations, newSongsCover, newReleasesCover] = await Promise.all([
    discoverySection(),
    signedIn ? firstTrackCover(newSongsPage) : "",
    signedIn ? firstTrackCover(() => newReleasesPage(0)) : "",
  ]);
  // 登录后打开发现页即留档每日推荐；失败不影响首页。
  await recordDaily().catch(() => {});
  return {
    title: "发现音乐", subtitle: "网易云音乐 · 发现喜欢的音乐",
    sections: [
      { title: "我的音乐", links: [
        { title: "最近一周", subtitle: "听歌排行", page: "record:week" },
        { title: "所有时间", subtitle: "听歌排行", page: "record:all" },
        { title: "音乐云盘", subtitle: "我的云盘歌曲", page: "cloud:0" },
        { title: "歌单导入", subtitle: "从文字或分享链接导入", page: "import" },
      ] },
      // 5 个入口固定一行，宿主按此列数压缩卡片宽度。
      { title: "为你推荐", columns: 5, links: [
        { title: "每日推荐", subtitle: "每天更新，为你推荐好音乐", page: "daily", imageUrl: discoveryCover(0) },
        { title: "私人雷达", subtitle: "发现属于你的音乐", page: "radar", imageUrl: discoveryCover(1) },
        { title: "个性化歌单", subtitle: "网易云为你推荐的歌单", page: "recommendations", imageUrl: discoveryCover(2) },
        { title: "推荐新音乐", subtitle: "新歌抢先听", page: "newsongs", imageUrl: newSongsCover },
        { title: "关注新歌", subtitle: "你关注的歌手有新作品", page: "newreleases", imageUrl: newReleasesCover },
      ] },
      { title: "发现", links: [
        { title: "首页推荐", subtitle: "网易云首页发现", page: "homepage" },
        { title: "新碟上架", subtitle: "按地区浏览新专辑", page: "albums:ALL:0" },
        { title: "歌单广场", subtitle: "按分类和热度找歌单", page: "plaza" },
        { title: "精品歌单", subtitle: "编辑精选歌单", page: "highquality:全部:0" },
        { title: "新歌速递", subtitle: "按地区看最新发行的歌", page: "topsongs:0" },
      ] },
      { title: "更多", links: [
        { title: "歌手分类", subtitle: "按地区和类型找歌手", page: "artists:-1:-1:0" },
        { title: "曲风浏览", subtitle: "按曲风找歌、专辑和歌单", page: "styles" },
        { title: "每日风格推荐", subtitle: "按你设置的风格推荐", page: "style-daily" },
        { title: "DIFM 电台", subtitle: "按风格频道持续播放", page: "difm" },
        { title: "播客发现", subtitle: "热门、精选与分类", page: "podcasts" },
        { title: "热搜榜", subtitle: "今天大家在搜什么", page: "hotsearch" },
        { title: "历史日推", subtitle: "回看往期每日推荐", page: "daily-history" },
      ] },
      recommendations,
    ],
  };
}

// 听歌记录被「最近播放」和两个排行页共用，只差 type。
async function recordTracks(profile, week) {
  const data = await request("/api/v1/play/record", { uid: profile.id, type: week ? 1 : 0 }, { keepSession: true });
  const entries = data[week ? "weekData" : "allData"];
  if (!Array.isArray(entries)) throw new Error("网易云未返回有效的听歌排行");
  // 排行接口同时给出每首的播放次数，宿主在时长旁显示。
  return entries.filter(item => item.song?.id).map(item => ({ ...toTrack(item.song), playCount: Number(item.playCount) || 0 }));
}

export async function recent() {
  return recordTracks(await requireAccount(), true);
}

export async function browse({ page }) {
  if (/^cloud:\d+$/.test(page)) {
    await requireAccount();
    const offset = pageOffset(Number(page.slice(6)));
    const data = await request("/api/v1/cloud/get", { limit: PAGE_SIZE, offset }, { keepSession: true });
    if (!Array.isArray(data.data)) throw new Error("网易云未返回有效的云盘列表");
    const tracks = data.data.map(item => {
      // Private cloud songs may not exist in the public detail catalogue.
      const song = item.simpleSong || {};
      const track = toTrack({ ...song, id: item.songId, name: item.songName || song.name });
      if (!song.privilege) track.unavailable = false; // Stream still enforces access/trial checks.
      return track;
    });
    if (data.hasMore && !tracks.length) throw new Error("网易云未返回完整的云盘列表");
    return { title: "音乐云盘", sections: [{ tracks, empty: "云盘暂无歌曲", morePage: data.hasMore ? `cloud:${offset + tracks.length}` : "" }] };
  }
  if (page === "record:week" || page === "record:all") {
    const profile = await requireAccount();
    const week = page === "record:week";
    return { title: week ? "最近一周 · 听歌排行" : "所有时间 · 听歌排行", sections: [{ tracks: await recordTracks(profile, week), empty: "暂无听歌记录" }] };
  }
  if (page === "discovery") {
    return { title: "推荐歌单", sections: [{ playlists: await discoveryPlaylists(), empty: "暂时没有推荐歌单" }] };
  }
  if (page === "radar") {
    // NetEase's dynamic playlist is selected for the signed-in listener.
    // Never label its anonymous response as someone's personal radar.
    await requireAccount();
    const radar = await playlist({ id: PRIVATE_RADAR });
    return { title: "私人雷达", subtitle: radar.name, sections: [{ tracks: radar.tracks }] };
  }
  if (page === "daily") {
    await requireAccount();
    const data = await request("/api/v3/discovery/recommend/songs");
    const songs = data.data?.dailySongs || [];
    const tracks = (await songDetails(songs.map(song => song.id), songs)).map(toTrack);
    // 打开每日推荐就留档，历史日推不再依赖官方黑胶。
    rememberDaily(tracks);
    return { title: "每日推荐", sections: [{ tracks }] };
  }
  if (page === "recommendations") {
    await requireAccount();
    const data = await request("/api/v1/discovery/recommend/resource");
    return { title: "个性化歌单", sections: [{ playlists: (data.recommend || []).map(toPlaylist) }] };
  }
  if (page === "newsongs") return newSongsPage();
  if (page === "newreleases" || page.startsWith("newreleases:")) {
    const cursor = Number(page.split(":")[1] || 0);
    return newReleasesPage(Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0);
  }
  if (page.startsWith("albums:")) {
    const [, rawArea, rawOffset] = page.split(":");
    const area = NEW_ALBUM_AREA_NAMES[rawArea] ? rawArea : "ALL";
    return newAlbumsPage(area, pageOffset(Number(rawOffset)));
  }
  if (page === "plaza-cats") return plazaCategoriesPage();
  if (page === "plaza") return plazaPage("全部", "hot", 0);
  if (page.startsWith("plaza:")) {
    const [, rawCat, rawOrder, rawOffset] = page.split(":");
    const order = rawOrder === "new" ? "new" : "hot";
    return plazaPage(pageValue(rawCat) || "全部", order, pageOffset(Number(rawOffset)));
  }
  if (page.startsWith("highquality:")) {
    const [, rawCat, rawLast] = page.split(":");
    const lasttime = Number(rawLast);
    return highQualityPage(pageValue(rawCat) || "全部", Number.isSafeInteger(lasttime) && lasttime > 0 ? lasttime : 0);
  }
  if (page === "homepage") return homepageBlocksPage();
  if (page === "hotsearch") return hotSearchPage();
  if (page.startsWith("searchq:")) return searchResultsPage(pageValue(page.slice("searchq:".length)));
  if (page === "daily-history") return dailyHistoryPage();
  if (page.startsWith("daily-history:")) return dailyHistoryDetailPage(page.slice("daily-history:".length));
  if (page.startsWith("artists:")) {
    const [, rawArea, rawType, rawOffset] = page.split(":");
    return artistListPage(rawArea || "-1", rawType || "-1", pageOffset(Number(rawOffset)));
  }
  if (page.startsWith("topsongs:")) return topSongsPage(page.split(":")[1] || "0");
  if (page === "styles") return stylesPage();
  if (page.startsWith("style:")) return stylePage(page.slice("style:".length));
  if (page === "style-daily") return styleDailyPage();
  if (page === "style-daily-config") return styleConfigPage();
  if (page.startsWith("style-daily-set:")) {
    const [, categoryId, tagId] = page.split(":");
    return styleConfigSave(categoryId, tagId);
  }
  if (page === "aidj") return privateDjPage();
  if (page === "listen") return listenPage();
  if (page === "podcasts") return podcastPage();
  if (page.startsWith("podcast-category:")) return podcastCategoryPage(page.slice("podcast-category:".length));
  if (page.startsWith("podcast-chart:")) return podcastChartPage(page.slice("podcast-chart:".length));
  if (page === "difm") return difmPage();
  if (page.startsWith("difm-fav:")) {
    const [, channelId, action] = page.split(":");
    return difmFavorite(channelId, action);
  }
  if (page.startsWith("difm:")) return difmChannelPage(page.slice("difm:".length));
  if (page.startsWith("import:input:")) return importPage(page, queryValue(page.slice("import:input:".length)));
  if (page === "import" || page.startsWith("import:")) return importPage(page);
  if (page.startsWith("imported:")) {
    const found = await playlist({ id: page.slice("imported:".length) });
    return { title: found.name, sections: [{ tracks: found.tracks }] };
  }
  if (page !== "charts") throw fail("unsupported", "没有这个页面");
  const data = await request("/api/toplist/detail");
  return { title: "排行榜", sections: [{ playlists: (data.list || []).map(toPlaylist) }] };
}

export async function playlists() {
  const activeSession = currentSession();
  const generation = epoch;
  const profile = await account();
  if (!profile) return [];
  checkAccountSession(activeSession, generation);
  // Return all pages instead of silently dropping subscriptions after 200.
  const result = [];
  for (let offset = 0; ; offset += 200) {
    const data = await request("/api/user/playlist", { uid: profile.id, limit: 200, offset }, {
      session: activeSession, keepSession: true,
    });
    checkAccountSession(activeSession, generation);
    const items = data.playlist || [];
    for (const item of items) {
      const pl = toPlaylist(item);
      if (pl.mine && pl.fixed && likedCache?.uid === profile.id && Date.now() - likedCache.at < 30000) {
        pl.trackCount = likedCache.ids.length;
      }
      result.push(pl);
    }
    if (!data.more || items.length < 200) {
      likedPlaylistID = result.find(pl => pl.mine && pl.fixed)?.id || null;
      return result;
    }
    if (offset >= 1800) throw new Error("账号歌单超过首版支持的 2000 个，暂时无法完整加载");
  }
}

// 一个插件实例内最多保存 8 份短期详情。只有续页复用已完成的快照，显式首屏仍刷新。
async function readPlaylistDetail(id, offset = 0) {
  const pid = idOf(id), active = currentSession(), generation = epoch;
  const uid = active.profile?.id, started = Date.now();
  let entry = playlistPages.get(pid);
  const same = entry && entry.active === active && entry.uid === uid && entry.generation === generation;
  if (same && (entry.pending || (offset > 0 && started - entry.at < 120000))) {
    const via = entry.pending ? "joined" : "memory";
    const source = await entry.promise;
    checkAccountSession(active, generation);
    traceCollection("playlist.detail", via, offset, started);
    return source;
  }
  entry = { active, uid, generation, pending: true };
  playlistPages.delete(pid);
  playlistPages.set(pid, entry);
  if (playlistPages.size > 8) playlistPages.delete(playlistPages.keys().next().value);
  entry.promise = request("/api/v6/playlist/detail", { id: pid, n: PLAYLIST_LIMIT }, { traceOffset: offset }).then(data => {
    checkAccountSession(active, generation);
    const source = data.playlist;
    if (!source || String(source.id) !== pid) throw fail("unavailable", "歌单不存在或当前账号无权访问");
    entry.at = Date.now();
    entry.pending = false;
    if (!Array.isArray(source.trackIds) || source.trackIds.length < source.trackCount) {
      if (playlistPages.get(pid) === entry) playlistPages.delete(pid);
    }
    return source;
  }).catch(error => {
    if (playlistPages.get(pid) === entry) playlistPages.delete(pid);
    throw error;
  });
  return entry.promise;
}

// 歌单详情中的 trackIds 才是云端显示顺序。只取本机没有的曲目资料，不把已缓存曲目重新拉一遍。
function orderedIDs(source) {
  if (!Array.isArray(source.trackIds) || source.trackIds.length < source.trackCount) {
    throw new Error("网易云未返回完整歌单顺序，请稍后刷新");
  }
  const ids = source.trackIds.map(track => idOf(track.id));
  if (new Set(ids).size !== ids.length) throw new Error("歌单顺序包含重复歌曲，请稍后刷新");
  return ids;
}

export async function playlistOrder({ id, known = [], liked = false }) {
  const active = currentSession(), generation = epoch;
  const profile = await requireAccount();
  checkAccountSession(active, generation);
  const source = await readPlaylistDetail(id);
  const pl = toPlaylist(source);
  if (liked && (!pl.mine || !pl.fixed)) throw new Error("无法确认当前账号的喜欢歌单");
  const ids = orderedIDs(source);
  const cached = new Set(known);
  const missing = ids.filter(key => !cached.has(key));
  const tracks = (await songDetails(missing, source.tracks || [])).map(toTrack);
  checkAccountSession(active, generation);
  if (active.profile?.id !== profile.id) throw new Error("账号状态已改变，请重试");
  return { ids, tracks, revision: pl.orderRevision };
}
export async function playlist({ id }) {
  const source = await readPlaylistDetail(id);
  const ids = (source.trackIds || source.tracks || []).slice(0, PLAYLIST_LIMIT).map((track) => track.id);
  const result = toPlaylist(source);
  // 摘要可能落后于 ID 列表。只有预览时，保留平台总数，避免把首屏当整张歌单。
  result.trackCount = Math.max(result.trackCount, source.trackIds?.length || ids.length);
  result.tracks = (await songDetails(ids, source.tracks || [])).map(toTrack);
  // 相关歌单与相似歌单都是可选区块：接口失败或没有结果时，歌单本身照常显示。
  const firstTrack = result.tracks?.[0]?.id;
  const [related, similar] = await Promise.all([
    request("/api/playlist/detail/rcmd/get", { scene: "playlist_head", playlistId: idOf(id), newStyle: "true" }, { keepSession: true }).catch(() => null),
    firstTrack ? request("/api/discovery/simiPlaylist", { songid: firstTrack, limit: 6, offset: 0 }).catch(() => null) : null,
  ]);
  const relatedList = (related?.data?.playlists || related?.data?.recommend || related?.playlists || []).map(toPlaylist);
  const similarList = (similar?.playlists || []).map(toPlaylist);
  result.sections = [];
  if (relatedList.length) result.sections.push({ title: "相关歌单", playlists: relatedList });
  if (similarList.length) result.sections.push({ title: "相似歌单", playlists: similarList });
  return result;
}

// 歌单超过首屏上限时，宿主在歌单内搜不到歌可以按需取下一批。detail 的
// GET 会一次给出全部 trackIds，所以这里只需切片，不必另找分页接口。
export async function playlistTracks({ id, offset = 0 }) {
  const start = pageOffset(Number(offset));
  const source = await readPlaylistDetail(id, start);
  const all = (source.trackIds || source.tracks || []).map((track) => track.id);
  // 仅返回预览时，不能把缺失的下一页报告为空的末页。
  if (!Array.isArray(source.trackIds) && all.length < source.trackCount) {
    throw new Error("网易云未返回完整的歌单曲目，请稍后重试");
  }
  const ids = all.slice(start, start + PLAYLIST_PAGE_SIZE);
  const tracks = (await songDetails(ids, source.tracks || [], { traceOffset: start })).map(toTrack);
  return { tracks, more: start + ids.length < all.length };
}

// Some subscription responses ignore offset. Recover via a larger prefix,
// but only claim completeness when the server explicitly ends the list.
async function completeShowPrefix(previousSize, limit) {
  for (;;) {
    const data = await request("/api/djradio/get/subed", { limit, offset: 0, total: "true" }, { keepSession: true });
    if (!Array.isArray(data.djRadios)) throw new Error("网易云未返回有效的播客订阅列表");
    const unique = new Map(data.djRadios.map(item => [String(item.id), { ...toShow(item), subscribed: true }]));
    if (data.hasMore === false) return [...unique.values()];
    if (unique.size <= previousSize || limit >= 2000) throw new Error("网易云未返回完整的播客订阅列表，请稍后重试");
    previousSize = unique.size;
    limit = Math.min(2000, limit * 2);
  }
}

export async function shows() {
  await requireAccount();
  const result = new Map();
  let duplicatePages = 0;
  for (let offset = 0; offset < 2000;) {
    const data = await request("/api/djradio/get/subed", { limit: 100, offset, total: "true" }, { keepSession: true });
    const items = data.djRadios || [];
    const previousSize = result.size;
    for (const item of items) result.set(String(item.id), { ...toShow(item), subscribed: true });
    if (!data.hasMore) return [...result.values()];
    // A changing subscription list can overlap a page. Advance by the raw
    // count once, then recover via a bounded prefix if offset stays stuck.
    duplicatePages = result.size === previousSize ? duplicatePages + 1 : 0;
    if (!items.length || duplicatePages > 1) {
      return completeShowPrefix(result.size, Math.min(2000, Math.max(200, offset * 2)));
    }
    offset += items.length;
  }
  throw new Error("播客订阅超过本版本支持的 2000 个，暂时无法完整加载");
}

export async function show({ id, offset = 0 }) {
  id = idOf(id);
  offset = pageOffset(offset);
  const [detail, programs] = await Promise.all([
    request("/api/djradio/v2/get", { id }, { keepSession: true }),
    request("/api/dj/program/byradio", { radioId: id, limit: PAGE_SIZE, offset, asc: "false" }, { keepSession: true }),
  ]);
  if (!detail.data || String(detail.data.id) !== id) throw fail("unavailable", "播客不存在或当前账号无权访问");
  return {
    show: toShow(detail.data),
    episodes: (programs.programs || []).map(program => toEpisode(program, detail.data)),
    more: !!programs.more,
  };
}

export async function album({ id }) {
  const activeSession = currentSession();
  const generation = epoch;
  const data = await request(`/api/v1/album/${idOf(id)}`);
  if (!data.album) throw fail("unavailable", "专辑不可用");
  // 专辑基本信息没有当前账号的收藏状态，动态信息失败时仍允许浏览曲目。
  const [songs, state] = await Promise.all([
    songDetails((data.songs || []).map(song => song.id), data.songs || []),
    activeSession.cookies.MUSIC_U
      ? request("/api/album/detail/dynamic", { id }, { session: activeSession, keepSession: true }).catch(() => null)
      : null,
  ]);
  checkAccountSession(activeSession, generation);
  return { album: { ...toAlbum(data.album), saved: state?.isSub === true }, tracks: songs.map(toTrack) };
}

async function artistAlbums(id) {
  // The host has no artist-album pagination action. Collect every page here,
  // advancing by raw page length so overlapping albums do not shift offsets.
  const albums = new Map();
  for (let offset = 0; offset < 10000;) {
    const data = await request(`/api/artist/albums/${id}`, { limit: PAGE_SIZE, offset });
    const items = data.hotAlbums || [];
    const previousSize = albums.size;
    for (const item of items) albums.set(String(item.id), toAlbum(item));
    if (!data.more) return [...albums.values()];
    if (!items.length || albums.size === previousSize) {
      throw new Error("网易云未返回完整的歌手专辑列表，请稍后重试");
    }
    offset += items.length;
  }
  throw new Error("歌手专辑过多，暂时无法完整加载");
}

export async function artist({ id }) {
  id = idOf(id);
  const [detail, albums, similar] = await Promise.all([
    request(`/api/v1/artist/${id}`), artistAlbums(id),
    // 相似歌手是可选区块：未登录或接口失败时不影响歌手页其他内容。
    request("/api/discovery/simiArtist", { artistid: id }, { keepSession: true }).catch(() => null),
  ]);
  if (!detail.artist) throw fail("unavailable", "歌手不可用");
  const similarArtists = (similar?.artists || []).map(toArtist).filter(item => item.id);
  return {
    artist: toArtist(detail.artist), albums,
    tracks: (await songDetails((detail.hotSongs || []).map((song) => song.id), detail.hotSongs || [])).map(toTrack),
    sections: similarArtists.length ? [{ title: "相似歌手", artists: similarArtists }] : [],
  };
}

async function likedIDs(refresh = false, offset = 0) {
  const activeSession = currentSession();
  const generation = epoch;
  const profile = await requireAccount();
  checkAccountSession(activeSession, generation);
  // 第一页代表宿主重新拉取列表；红心批查和后续翻页复用这次快照。
  const started = Date.now(), revision = likedRevision;
  if (pendingLikes?.generation === generation && pendingLikes.uid === profile.id && pendingLikes.revision === revision) {
    const ids = await pendingLikes.promise;
    checkAccountSession(activeSession, generation);
    if (revision !== likedRevision) throw new Error("喜欢状态已更新，请重试");
    traceCollection("liked.ids", "joined", offset, started);
    return ids;
  }
  if (!refresh && likedCache?.uid === profile.id && started - likedCache.at < 30000) {
    // 长列表连续翻页时维持同一份 ID 顺序，红心查询不能无限延长缓存。
    if (offset > 0) likedCache.at = started;
    traceCollection("liked.ids", "memory", offset, started);
    return likedCache.ids;
  }
  const entry = { generation, uid: profile.id, revision };
  entry.promise = eapi("/api/song/like/get", { uid: profile.id }, { session: activeSession, keepSession: true, traceOffset: offset }).then(data => {
    checkAccountSession(activeSession, generation);
    if (revision !== likedRevision) throw new Error("喜欢状态已更新，请重试");
    if (!Array.isArray(data.ids)) throw new Error("网易云未返回有效的喜欢列表");
    const ids = data.ids.map(String);
    if (pendingLikes === entry) likedCache = { uid: profile.id, ids, at: Date.now() };
    return ids;
  });
  pendingLikes = entry;
  try {
    return await entry.promise;
  } finally {
    if (pendingLikes === entry) pendingLikes = null;
  }
}

export async function liked({ offset = 0 }) {
  offset = pageOffset(offset);
  // 已识别本人固定歌单时按歌单顺序分页，不能用红心集合的返回顺序替代。
  let ids;
  if (likedPlaylistID) {
    const source = await readPlaylistDetail(likedPlaylistID, offset);
    const pl = toPlaylist(source);
    if (!pl.mine || !pl.fixed) throw new Error("无法确认当前账号的喜欢歌单");
    ids = orderedIDs(source);
  } else {
    ids = await likedIDs(offset === 0, offset);
  }
  const tracks = await songDetails(ids.slice(offset, offset + PAGE_SIZE), [], { traceOffset: offset });
  return { tracks: tracks.map(toTrack), more: offset + PAGE_SIZE < ids.length, total: ids.length };
}

export async function isLiked({ ids }) {
  const identities = ids.map(id => ({ id, ...trackIdentity(id) }));
  const songs = identities.filter(item => !item.program && !item.voice);
  const result = Object.fromEntries(ids.map(id => [id, false]));
  // The host also asks about episode IDs. This read-only podcast integration
  // does not export likeEpisode and must not query song likes for episodes.
  if (!songs.length) return result;
  currentSession();
  if (!session.cookies.MUSIC_U) return result;
  const liked = new Set(await likedIDs());
  for (const item of songs) result[item.id] = liked.has(item.audio);
  return result;
}

export async function like({ id, on }) {
  const identity = trackIdentity(id);
  if (identity.program) throw fail("unsupported", "暂不支持喜欢或取消喜欢播客节目");
  if (identity.voice) throw fail("unsupported", "暂不支持喜欢 DJ 语音");
  const activeSession = currentSession();
  const generation = epoch;
  await requireAccount();
  checkAccountSession(activeSession, generation);
  await eapi("/api/radio/like", { alg: "itembased", trackId: identity.audio, like: String(!!on), time: "3" }, {
    session: activeSession, keepSession: true,
  });
  checkAccountSession(activeSession, generation);
  invalidatePlaylistTracks(likedPlaylistID);
}

// 已知本人喜欢歌单时，普通歌单写入不影响红心缓存或在途查询。
// 未识别时保守刷新红心；直接点红心又不知道目标歌单时才清空全部分页。
function invalidatePlaylistTracks(pid) {
  if (pid) playlistPages.delete(pid);
  else playlistPages.clear();
  if (!likedPlaylistID || pid === likedPlaylistID) {
    likedRevision++;
    likedCache = null;
  }
}

function checkAccountSession(activeSession, generation) {
  if (generation !== epoch || activeSession !== session) {
    throw new Error("账号状态已改变，请重试");
  }
}

async function submitPlaylistTracks(op, id, ids, activeSession, generation) {
  checkAccountSession(activeSession, generation);
  const form = new URLSearchParams({ op, pid: id, imme: "true", trackIds: JSON.stringify(ids.map(Number)) });
  if (activeSession.cookies.__csrf) form.set("csrf_token", activeSession.cookies.__csrf);
  try {
    const data = await request("/api/playlist/manipulate/tracks", {}, {
      session: activeSession, form: form.toString(), keepSession: true, codes: [200, 502],
    });
    checkAccountSession(activeSession, generation);
    return data;
  } catch (error) {
    // Preserve signIn so the host can offer login; a content 401 keeps session.
    error.message = `${op === "add" ? "添加到歌单" : "移出歌单"}失败：${error.message}`;
    throw error;
  }
}

async function playlistTrackIDs(id, activeSession, generation) {
  checkAccountSession(activeSession, generation);
  const data = await request("/api/v6/playlist/detail", { id, n: PLAYLIST_LIMIT }, {
    session: activeSession, keepSession: true,
  });
  checkAccountSession(activeSession, generation);
  const source = data.playlist;
  if (String(source?.id) !== id || !Array.isArray(source.trackIds) || source.trackIds.length < source.trackCount) {
    throw new Error("无法确认歌单的完整歌曲列表，请刷新后重试");
  }
  return new Set(source.trackIds.map(track => String(track.id)));
}

async function manipulatePlaylistTracks(op, id, trackIds) {
  const pid = String(Number(idOf(id)));
  if (trackIds == null) trackIds = [];
  if (!Array.isArray(trackIds)) throw new Error("无效的歌曲列表");
  const ids = [...new Set(trackIds.map(value => {
    const identity = trackIdentity(value);
    if (identity.program) throw fail("unsupported", "暂不支持将播客节目添加到歌曲歌单或从中移除");
    if (identity.voice) throw fail("unsupported", "暂不支持将 DJ 语音添加到歌单");
    return String(Number(identity.audio));
  }))];
  if (!ids.length) return;
  const activeSession = currentSession();
  const generation = epoch;
  await requireAccount();
  checkAccountSession(activeSession, generation);
  playlistPages.delete(pid);
  let data = await submitPlaylistTracks(op, pid, ids, activeSession, generation);
  if (op === "add" && Number(data.code) === 502) {
    // A duplicate rejects the whole batch. Only retry songs proved absent;
    // never treat an unexplained 502 or a concurrent edit as successful.
    const present = await playlistTrackIDs(pid, activeSession, generation);
    const missing = ids.filter(trackID => !present.has(trackID));
    if (!missing.length) {
      throw fail("duplicate", ids.length === 1 ? "这首歌已经在这个歌单里了" : "这些歌曲已经在这个歌单里了");
    }
    if (missing.length < ids.length) {
      data = await submitPlaylistTracks(op, pid, missing, activeSession, generation);
    }
  }
  if (Number(data.code) !== 200) {
    throw new Error(`${op === "add" ? "添加到歌单" : "移出歌单"}未完成（${data.code}），请刷新歌单后重试`);
  }
  invalidatePlaylistTracks(pid);
}

export async function addToPlaylist({ id, trackIds }) {
  await manipulatePlaylistTracks("add", id, trackIds);
}

export async function removeFromPlaylist({ id, trackIds }) {
  await manipulatePlaylistTracks("del", id, trackIds);
}

// 歌单管理与收藏共用的 web 写请求：同一会话、同一 csrf。
async function writeForm(path, form, activeSession, generation) {
  if (activeSession.cookies.__csrf) form.set("csrf_token", activeSession.cookies.__csrf);
  const data = await request(path, {}, { session: activeSession, form: form.toString(), keepSession: true });
  checkAccountSession(activeSession, generation);
  return data;
}

async function startWrite() {
  const activeSession = currentSession();
  const generation = epoch;
  await requireAccount();
  checkAccountSession(activeSession, generation);
  return { activeSession, generation };
}

function playlistTitle(name) {
  const title = String(name ?? "").trim();
  if (!title) throw new Error("歌单名不能为空");
  return title;
}

export async function createPlaylist({ name }) {
  const title = playlistTitle(name);
  const { activeSession, generation } = await startWrite();
  const form = new URLSearchParams({ name: title, privacy: "0", type: "NORMAL" });
  const data = await writeForm("/api/playlist/create", form, activeSession, generation);
  const id = data.playlist?.id ?? data.id;
  if (!id) throw new Error("网易云未返回新建的歌单，请刷新后查看");
  return toPlaylist(data.playlist || { id, name: title, creator: { userId: session.profile?.id } });
}

export async function renamePlaylist({ id, name }) {
  const title = playlistTitle(name);
  const { activeSession, generation } = await startWrite();
  const form = new URLSearchParams({ id: String(Number(idOf(id))), name: title });
  await writeForm("/api/playlist/update/name", form, activeSession, generation);
}

export async function deletePlaylist({ id }) {
  const pid = String(Number(idOf(id)));
  const { activeSession, generation } = await startWrite();
  const form = new URLSearchParams({ ids: `[${pid}]` });
  await writeForm("/api/playlist/remove", form, activeSession, generation);
  playlistPages.delete(pid);
}

export async function movePlaylistTrack({ id, from, to }) {
  const pid = String(Number(idOf(id)));
  const { activeSession, generation } = await startWrite();
  // 调整顺序必须提交完整列表，否则服务端会丢掉未包含的歌曲。
  const ids = [...await playlistTrackIDs(pid, activeSession, generation)];
  const fromIndex = Number(from);
  const toIndex = Number(to);
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex) ||
      fromIndex < 0 || toIndex < 0 || fromIndex >= ids.length || toIndex >= ids.length) {
    throw new Error("无效的歌曲位置，请刷新歌单后重试");
  }
  if (fromIndex === toIndex) return;
  const [moved] = ids.splice(fromIndex, 1);
  ids.splice(toIndex, 0, moved);
  const form = new URLSearchParams({ op: "update", pid, trackIds: JSON.stringify(ids.map(Number)) });
  await writeForm("/api/playlist/manipulate/tracks", form, activeSession, generation);
  playlistPages.delete(pid);
}

// 收藏、关注与订阅各自使用不同的字段名，不能互相套用。
export async function saveAlbum({ id, on }) {
  const album = String(Number(idOf(id)));
  const { activeSession, generation } = await startWrite();
  await writeForm(`/api/album/${on ? "sub" : "unsub"}`, new URLSearchParams({ id: album }), activeSession, generation);
}

export async function followArtist({ id, on }) {
  const artist = String(Number(idOf(id)));
  const { activeSession, generation } = await startWrite();
  const form = new URLSearchParams({ artistId: artist, artistIds: `[${artist}]` });
  await writeForm(`/api/artist/${on ? "sub" : "unsub"}`, form, activeSession, generation);
}

export async function subscribeShow({ id, on }) {
  const show = String(Number(idOf(id)));
  const { activeSession, generation } = await startWrite();
  await writeForm(`/api/djradio/${on ? "sub" : "unsub"}`, new URLSearchParams({ id: show }), activeSession, generation);
}

export async function savedAlbums({ offset = 0 } = {}) {
  const activeSession = currentSession();
  const generation = epoch;
  await requireAccount();
  checkAccountSession(activeSession, generation);
  // 和 weapi 版一样按表单提交：GET 只回 code=200 的空壳，不带列表。
  const form = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(pageOffset(offset)), total: "true" });
  if (activeSession.cookies.__csrf) form.set("csrf_token", activeSession.cookies.__csrf);
  const data = await request("/api/album/sublist", {}, {
    session: activeSession, form: form.toString(), keepSession: true,
  });
  checkAccountSession(activeSession, generation);
  // 服务端在不同版本里把列表放在顶层或 data 下，两种都要认。
  const albums = [data.albums, data.data, data.data?.albums].find(Array.isArray);
  if (!albums) {
    // 只带字段名，便于定位而不泄露内容。
    throw new Error(`网易云未返回有效的专辑收藏（响应字段：${Object.keys(data).join("、") || "空"}）`);
  }
  const more = data.hasMore ?? data.more ?? data.data?.hasMore;
  return { albums: albums.map(item => ({ ...toAlbum(item), saved: true })), more: !!more };
}

export async function savePlaylist({ id, on }) {
  const pid = String(Number(idOf(id)));
  const { activeSession, generation } = await startWrite();
  await writeForm(`/api/playlist/${on ? "subscribe" : "unsubscribe"}`, new URLSearchParams({ id: pid }), activeSession, generation);
}

// 只上报「开始播放」，让最近播放跟着更新；收听时长拿不到，因此不动排行计数。
export async function played({ id }) {
  const identity = trackIdentity(id);
  if (identity.program || identity.voice) return;
  const activeSession = currentSession();
  if (!activeSession.cookies.MUSIC_U) return;
  const generation = epoch;
  const logs = JSON.stringify([{
    action: "startplay",
    json: { id: identity.audio, type: "song", mainsite: "1", mainsiteWeb: "1", content: `id=${identity.audio}` },
  }]);
  // os=osx 是客户端标识；用会话副本避免把它带进其他请求或持久化。
  const clientSession = { ...activeSession, cookies: { ...activeSession.cookies, os: "osx" } };
  try {
    await eapi("/api/feedback/weblog", { logs }, { session: clientSession, keepSession: true, eapiHost: CLIENT_LOG });
    if (generation !== epoch) return;
  } catch (error) {
    // 上报失败不该打断播放，也不该把用户推到登录页。
    try { console.warn(`playback report skipped: ${error?.code || "failure"}`); } catch { /* 同上。 */ }
  }
}

// 只上报有效播放：播完，或听过整曲的八成；不足门槛的切歌只留 played 的开播记录。
export async function stopped({ id, heard, duration, finished }) {
  const identity = trackIdentity(id);
  if (identity.program || identity.voice) return;
  // 不足八成又没有播完的，不进入听歌排行。
  if (!finished && !(duration > 0 && heard >= duration * 4 / 5)) return;
  const activeSession = currentSession();
  if (!activeSession.cookies.MUSIC_U) return;
  const generation = epoch;
  const seconds = Math.max(1, Math.round((heard || 0) / 1000));
  const logs = JSON.stringify([{
    action: "play",
    json: {
      id: identity.audio,
      type: "song",
      mainsite: "1",
      mainsiteWeb: "1",
      content: `id=${identity.audio}`,
      time: seconds,
      end: finished ? "playend" : "interrupt",
      source: "list",
      wifi: "0",
      download: "0",
    },
  }]);
  // 与开播上报一样，os=osx 只放在这次请求的会话副本里。
  const clientSession = { ...activeSession, cookies: { ...activeSession.cookies, os: "osx" } };
  try {
    await eapi("/api/feedback/weblog", { logs }, { session: clientSession, keepSession: true, eapiHost: CLIENT_LOG });
    if (generation !== epoch) return;
  } catch (error) {
    // 上报失败不该打断播放，也不该把用户推到登录页。
    try { console.warn(`playback finish report skipped: ${error?.code || "failure"}`); } catch { /* 同上。 */ }
  }
}

// 专辑、歌单和播客的评论用资源线程 ID，与歌曲评论共用同一套分页逻辑。
function resourceIdentity(kind, id) {
  const value = idOf(id);
  const prefix = { album: "R_AL_3_", playlist: "A_PL_0_", show: "A_DJ_1_" }[kind];
  if (!prefix) throw fail("unsupported", "不支持这种评论");
  return { thread: prefix + value, rid: value };
}

async function commentsFor(identity, offset) {
  offset = pageOffset(offset);
  const activeSession = currentSession();
  if (!commentSnapshot || commentSnapshot.thread !== identity.thread ||
      commentSnapshot.session !== activeSession || commentSnapshot.epoch !== epoch || offset === 0) {
    const hot = await request(`/api/v1/resource/hotcomments/${identity.thread}`, {
      rid: identity.program || identity.audio || identity.rid, limit: 20, offset: 0, beforeTime: 0,
    }, { session: activeSession, keepSession: true });
    const items = (hot.hotComments || []).slice().sort((a, b) => (b.likedCount || 0) - (a.likedCount || 0)).slice(0, 20);
    const unique = new Map(items.map(item => [String(item.commentId), item]));
    commentSnapshot = { thread: identity.thread, session: activeSession, epoch, items: [...unique.values()], seen: new Set(unique.keys()), cursor: 0, more: true, total: 0 };
  }
  const state = commentSnapshot;
  // Host offsets count displayed comments, not raw chronological records.
  // Retain both cursors so overlap with hot comments never skips a record.
  const pending = (state.pending || Promise.resolve()).catch(() => {}).then(async () => {
    let stagnantPages = 0;
    for (let pages = 0; state.items.length < offset + PAGE_SIZE && state.more; pages++) {
      if (pages >= 50) throw new Error("评论分页过多，请重新打开评论后重试");
      const data = await request(`/api/v1/resource/comments/${identity.thread}`, {
        limit: PAGE_SIZE, offset: state.cursor,
      }, { session: activeSession, keepSession: true });
      if (!Array.isArray(data.comments) || (data.more && !data.comments.length)) throw new Error("网易云未返回完整的评论列表");
      const previousSize = state.items.length;
      for (const item of data.comments) {
        const id = String(item.commentId);
        if (!state.seen.has(id)) { state.seen.add(id); state.items.push(item); }
      }
      stagnantPages = state.items.length === previousSize ? stagnantPages + 1 : 0;
      if (data.more && stagnantPages >= 2) throw new Error("网易云未返回完整的评论列表，请稍后重试");
      state.cursor += data.comments.length;
      state.more = !!data.more;
      state.total = data.total || state.items.length;
    }
  });
  state.pending = pending;
  try { await pending; }
  finally { if (state.pending === pending) state.pending = null; }
  if (state.session !== session || state.epoch !== epoch) throw new Error("账号状态已改变，请重试");
  return { comments: state.items.slice(offset, offset + PAGE_SIZE).map(toComment), total: state.total, more: offset + PAGE_SIZE < state.items.length || state.more };
}

export async function comments({ trackId, offset = 0 }) {
  const identity = trackIdentity(trackId);
  // DJ 语音没有评论线程，直接给空页，不去请求无效的资源地址。
  if (identity.voice) return { comments: [], total: 0, more: false };
  return commentsFor(identity, offset);
}

export async function commentsOf({ kind, id, offset = 0 }) {
  return commentsFor(resourceIdentity(kind, id), offset);
}

// 点赞沿用评论页的 web 会话与 csrf，发布评论走桌面接口。
export async function likeComment({ trackId, kind, id, commentId, on }) {
  const identity = kind ? resourceIdentity(kind, id) : trackIdentity(trackId);
  if (identity.voice) throw fail("unsupported", "DJ 语音没有评论");
  const comment = String(commentId ?? "");
  if (!/^\d+$/.test(comment) || Number(comment) <= 0) throw new Error("无效的评论 ID");
  const activeSession = currentSession();
  const generation = epoch;
  await requireAccount();
  checkAccountSession(activeSession, generation);
  const form = new URLSearchParams({ threadId: identity.thread, commentId: comment });
  if (activeSession.cookies.__csrf) form.set("csrf_token", activeSession.cookies.__csrf);
  await request(`/api/v1/comment/${on ? "like" : "unlike"}`, {}, {
    session: activeSession, form: form.toString(), keepSession: true,
  });
  checkAccountSession(activeSession, generation);
  // 点赞数变了，首屏热门评论不能继续用旧快照。
  commentSnapshot = null;
}

export async function postComment({ trackId, kind, id, text }) {
  const identity = kind ? resourceIdentity(kind, id) : trackIdentity(trackId);
  if (identity.voice) throw fail("unsupported", "DJ 语音没有评论");
  const content = String(text ?? "").trim();
  if (!content) throw new Error("评论内容不能为空");
  const activeSession = currentSession();
  const generation = epoch;
  await requireAccount();
  checkAccountSession(activeSession, generation);
  const data = await eapi("/api/resource/comments/add", { threadId: identity.thread, content }, {
    session: activeSession, keepSession: true,
  });
  checkAccountSession(activeSession, generation);
  if (!data.comment?.commentId) throw new Error("网易云未返回评论结果，请刷新后查看");
  commentSnapshot = null;
  return toComment(data.comment);
}

// 宿主对专辑、歌单和播客评论使用独立的可选接口名。
export const likeCommentOf = (args) => likeComment(args);
export const postCommentOf = (args) => postComment(args);

// Word-timed lyrics (yrc) are served only by the desktop endpoint, and only
// to a signed-in listener: each line carries the span it is sung over, and
// each word, a character for CJK, its own. The web endpoint never carries
// them. A yrc row reads [start, length](start, length, 0)word…, times in
// milliseconds.
function parseYRC(text) {
  const lines = [];
  for (const row of String(text || "").split(/\r?\n/)) {
    const line = /^\[(\d+),(\d+)\](.*)$/.exec(row);
    if (!line) continue;
    const marks = [];
    const pattern = /\((\d+),(\d+),[^)]*\)/g;
    for (let mark; (mark = pattern.exec(line[3])); ) {
      marks.push({ at: mark.index, after: pattern.lastIndex, start: Number(mark[1]), end: Number(mark[1]) + Number(mark[2]) });
    }
    const words = marks
      .map((mark, i) => ({ start: mark.start, end: mark.end, text: line[3].slice(mark.after, marks[i + 1]?.at) }))
      .filter((word) => word.text);
    if (words.length) {
      lines.push({ start: Number(line[1]), end: Number(line[1]) + Number(line[2]), text: words.map((word) => word.text).join(""), words });
    }
  }
  return lines;
}

// A word-timed translation arrives as plain timed lines of its own; the one
// nearest to a line's start, within half a second, is that line's translation.
function alignTranslations(lines, timed) {
  const byTime = [];
  for (const row of String(timed || "").split(/\r?\n/)) {
    const text = row.replace(/\[\d+:\d+(?:\.\d+)?\]/g, "").trim();
    const pattern = /\[(\d+):(\d+)(?:\.(\d+))?\]/g;
    for (let match; (match = pattern.exec(row)); ) {
      byTime.push({ start: Number(match[1]) * 60000 + Number(match[2]) * 1000 + Number((match[3] || "").padEnd(3, "0").slice(0, 3)), text });
    }
  }
  for (const line of lines) {
    const nearest = byTime
      .filter((item) => Math.abs(item.start - line.start) <= 500)
      .sort((a, b) => Math.abs(a.start - line.start) - Math.abs(b.start - line.start))[0];
    if (nearest?.text) line.translation = nearest.text;
  }
  return lines;
}

// What a desktop lyric answer becomes: word-timed lines when it has yrc, with
// the word-timed translation preferred and the line-wise one as the stand-in,
// and plain LRC otherwise.
function lyricAnswer(desktop, translation) {
  const lrc = desktop.lrc?.lyric || "";
  const lines = parseYRC(desktop.yrc?.lyric);
  if (!lines.length) return { lrc, translation };
  return { lines: alignTranslations(lines, desktop.ytlrc?.lyric || translation), lrc, translation };
}

export async function lyrics({ id }) {
  const identity = trackIdentity(id);
  if (identity.program || identity.voice) return { lrc: "", translation: "" };
  const activeSession = currentSession();
  const generation = epoch;
  const params = { id: identity.audio, cp: false, tv: 0, lv: 0, rv: 0, kv: 0, yv: 0, ytv: 0, yrv: 0 };
  const options = { session: activeSession, keepSession: true };
  const checkSession = () => {
    if (activeSession !== session || generation !== epoch) throw new Error("账号状态已改变，请重试");
  };
  const fromDesktop = async (translation = "") => {
    const desktop = await eapi("/api/song/lyric/v1", params, options);
    checkSession();
    return lyricAnswer(desktop, desktop.tlyric?.lyric || translation);
  };
  // Prefer word timing when signed in, but retain web lyrics if the desktop
  // service fails. Authentication and account changes must still propagate.
  let desktopAnswer, desktopError;
  if (activeSession.cookies.MUSIC_U) {
    try {
      desktopAnswer = await fromDesktop();
      if (desktopAnswer.lines || desktopAnswer.lrc.trim()) return desktopAnswer;
    } catch (error) {
      if (error.code === "signIn") throw error;
      checkSession();
      desktopError = error;
    }
  }
  const data = await request("/api/song/lyric", { id: identity.audio, lv: 1, tv: -1 }, options);
  checkSession();
  const lrc = data.lrc?.lyric || "";
  const translation = data.tlyric?.lyric || desktopAnswer?.translation || "";
  if (lrc.trim()) return { lrc, translation };
  // Carry the web translation into the desktop fallback, even when the web
  // response has no original lyrics. Do not retry a failed desktop lookup.
  if (desktopError) throw desktopError;
  if (!desktopAnswer) return fromDesktop(translation);
  return { lrc: "", translation };
}

// ---- 外部 LX 音源（可选） ----
// 只读取脚本里声明的接口，绝不执行脚本：第三方代码一旦运行就能拿到 host 与登录态。
// 任一环节失败都静默回落官方取流，不修改 session、不写 storage（脚本缓存除外）。
const EXTERNAL_SOURCE = "wy";
const EXTERNAL_CACHE = "lx-script:";
const EXTERNAL_SCRIPT_TIMEOUT = 5000;
const EXTERNAL_MUSIC_TIMEOUT = 8000;
const EXTERNAL_SCRIPT_LIMIT = 262144;
const EXTERNAL_UA = "lx-music-desktop/2.99.0";
const QUALITY_ORDER = ["standard", "high", "lossless"];

// LX 脚本的音质档位：关掉「最高音质」时无损只请求普通无损，不请求 24bit。
function externalQuality(quality) {
  if (quality === "lossless") return settingValue("externalNoMaster") === "true" ? "flac" : "master";
  return quality === "standard" ? "128k" : "320k";
}
const EXTERNAL_IPV4 = /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
const EXTERNAL_IPV6 = /^(?:\[::1?\]$|\[::ffff:|\[f[cd][0-9a-f]{0,2}:)/i;

function settingValue(key) {
  // 旧宿主没有 settings API 时必须视为未配置，播放不能被配置读取卡住。
  try { return String(host.setting(key) ?? ""); } catch { return ""; }
}

// 用户设置的档位是上限，既不抬高档位，也不因为没设置就改变宿主的选择。
function cappedQuality(quality) {
  const limit = QUALITY_ORDER.indexOf(settingValue("qualityCeiling"));
  if (limit < 0) return quality;
  const index = QUALITY_ORDER.indexOf(quality);
  return index < 0 ? QUALITY_ORDER[limit] : QUALITY_ORDER[Math.min(index, limit)];
}

function externalSourceOn() {
  return settingValue("externalSourceEnabled") === "true";
}

function externalScriptURLs() {
  if (settingValue("externalSourceEnabled") !== "true") return [];
  // 主脚本失败时按顺序再试备用脚本；同一地址只保留一份，避免重复请求。
  return [...new Set([settingValue("externalSourceScript"), settingValue("externalSourceBackupScript")])]
    // 脚本地址只能走 HTTPS：官方路径才是唯一可信的回落目标。
    .filter(script => /^https:\/\/\S+$/.test(script));
}

function externalSafeURL(value) {
  // 宿主会直接 GET 这个地址，放行内网地址等于把 SSRF 送进本机。
  if (typeof value !== "string" || !value || value.length > 16384) throw new Error("unsafe url");
  let url;
  try { url = new URL(value); } catch { throw new Error("unsafe url"); }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("unsafe url");
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost")) throw new Error("unsafe url");
  if (EXTERNAL_IPV4.test(hostname) || EXTERNAL_IPV6.test(hostname)) throw new Error("unsafe url");
  return value;
}

function externalParseScript(text) {
  if (typeof text !== "string" || !text || text.length > EXTERNAL_SCRIPT_LIMIT) return null;
  const apiUrl = /\bAPI_URL\s*=\s*["'`](https?:\/\/[^"'`\s]+)["'`]/.exec(text)?.[1];
  if (!apiUrl) return null;
  try { externalSafeURL(apiUrl); } catch { return null; }
  const key = /\bAPI_KEY\s*=\s*["'`]([^"'`\s]+)["'`]/.exec(text)?.[1] || "";
  // 平台名在对象字面量与 JSON.parse 两种写法里都带引号，一个正则即可判定。
  // 两种 LX 服务协议：POST + musicId（如 c.wwwweb.top）与 GET + songId。
  const protocol = /method:\s*["'`]POST["'`]/i.test(text) && /\bmusicId\b/.test(text) ? "post" : "get";
  return { apiUrl, key, supported: /["']wy["']\s*:/.test(text), protocol };
}

function externalURLKey(script) {
  try { return new URL(script).searchParams.get("key") || ""; } catch { return ""; }
}

async function externalReadBytes(reply, limit) {
  const reader = reply.body.getReader();
  const bytes = new Uint8Array(limit);
  let length = 0;
  try {
    while (length < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, limit - length);
      bytes.set(chunk, length);
      length += chunk.length;
    }
    return bytes.subarray(0, length);
  } finally {
    // 不信任服务一定遵守 Range 或 Content-Length，读取足够数据即停止。
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
}

async function externalLoadScript(script) {
  // 缓存键含脚本地址：换地址（含换 key）即换键，自然会重新拉取。
  const cacheKey = EXTERNAL_CACHE + host.crypto.md5(script);
  let cached;
  try { cached = host.storage.get(cacheKey); } catch { /* 缓存故障时重新拉取。 */ }
  // 旧缓存没有期限，不能把一次断网永久保存为失败。
  if (cached?.v === 1 && Number.isFinite(cached.expiresAt) && cached.expiresAt > Date.now()) return cached;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXTERNAL_SCRIPT_TIMEOUT);
  let entry;
  try {
    const reply = await fetch(script, {
      method: "GET", redirect: "error", signal: controller.signal,
      headers: { "User-Agent": EXTERNAL_UA },
    });
    if (!reply || reply.status !== 200) throw new Error("script status");
    const bytes = reply.body?.getReader ? await externalReadBytes(reply, EXTERNAL_SCRIPT_LIMIT + 1) : null;
    const text = bytes ? (bytes.length > EXTERNAL_SCRIPT_LIMIT ? '' : new TextDecoder().decode(bytes)) : await reply.text();
    const parsed = externalParseScript(text);
    entry = parsed
      ? { v: 1, ok: true, apiUrl: parsed.apiUrl, key: parsed.key || externalURLKey(script), supported: parsed.supported, protocol: parsed.protocol }
      : { v: 1, ok: false, reason: "script" };
  } catch (error) {
    // 失败也缓存，避免每首歌重复拉同一份坏脚本。
    entry = { v: 1, ok: false, reason: error && error.name === "AbortError" ? "timeout" : "script", transient: true };
  } finally {
    clearTimeout(timer);
  }
  const ttl = entry.ok && entry.supported ? 86400000 : entry.transient ? 60000 : 600000;
  entry.expiresAt = Date.now() + ttl;
  try { host.storage.set(cacheKey, entry); } catch { /* 缓存失败不能丢弃已解析音源。 */ }
  return entry;
}

async function externalVerify(url) {
  // 接口回 code=200 不代表链接能播（实测见过给死链），取前 8KB 认容器再决定交给宿主。
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXTERNAL_MUSIC_TIMEOUT);
  try {
    const reply = await fetch(url, { headers: { Range: "bytes=0-8191" }, redirect: "error", signal: controller.signal });
    if (!reply || (reply.status !== 200 && reply.status !== 206)) return null;
    // 宿主支持响应流；即使 CDN 忽略 Range，也取消余下音频以免整曲预下载。
    const bytes = reply.body?.getReader ? await externalReadBytes(reply, 12) : new Uint8Array(await reply.arrayBuffer());
    if (bytes.length < 8) return null;
    const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (tag === "fLaC") return "flac";
    if (tag === "OggS") return "ogg";
    if (tag === "RIFF") return "wav";
    if (String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === "ftyp") return "m4a";
    // MP3 可能带 ID3 头，也可能直接是帧同步；两种都要认。
    if (tag.startsWith("ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return "mp3";
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function externalResolve(entry, id, quality) {
  const target = new URL(entry.apiUrl.replace(/\/+$/, "") + "/music/url");
  const headers = { "User-Agent": EXTERNAL_UA, "Content-Type": "application/json" };
  if (entry.key) headers["X-API-Key"] = entry.key;
  let init = { method: "GET", headers };
  if (entry.protocol === "post") {
    // 备用服务按 LX 官方插件约定：POST + musicId，GET 会 404。
    init = { method: "POST", headers, body: JSON.stringify({ source: EXTERNAL_SOURCE, musicId: id, quality: externalQuality(quality) }) };
  } else {
    target.searchParams.set("source", EXTERNAL_SOURCE);
    target.searchParams.set("songId", id);
    target.searchParams.set("quality", externalQuality(quality));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXTERNAL_MUSIC_TIMEOUT);
  try {
    const reply = await fetch(target.href, { ...init, signal: controller.signal });
    if (!reply || reply.status !== 200) throw new Error("music status");
    const payload = await reply.json();
    if (!payload || payload.code !== 200 || typeof payload.url !== "string" || !payload.url) throw new Error("music payload");
    // 网易云 CDN 返回的是 http 直链；同主机换 https 仍可下载（实测 206），
    // 保持只接受 https 才能和官方路径的安全约定一致。
    const url = externalSafeURL(payload.url.replace(/^http:\/\//i, "https://"));
    // 容器以字节为准：请求 master 时服务会按歌降档，响应里的标签并不可信。
    const type = await externalVerify(url);
    if (!type) throw new Error("unplayable");
    const lossless = type === "flac";
    return { url, type, quality: lossless ? "lossless" : quality === "standard" ? "standard" : "high" };
  } finally {
    clearTimeout(timer);
  }
}

async function externalStream(id, quality) {
  const scripts = externalScriptURLs();
  if (!scripts.length) return null;
  for (const script of scripts) {
    try {
      const entry = await externalLoadScript(script);
      if (!entry.ok) throw Object.assign(new Error("script"), { reason: entry.reason });
      if (!entry.supported) throw Object.assign(new Error("unsupported"), { reason: "unsupported" });
      return await externalResolve(entry, id, quality);
    } catch (error) {
      // 宿主只给了 console；只记录归一化原因，绝不带出 key、脚本地址或带签名的直链。
      const reason = (error && error.reason) || (error && error.name === "AbortError" ? "timeout" : "failure");
      try { console.warn(`external source fallback: ${reason}`); } catch { /* 日志不是播放前提。 */ }
    }
  }
  return null;
}

export async function stream({ id, quality = "high" }) {
  // 私人DJ 的语音是签名直链，不在歌曲版权库里，直接交给宿主。
  if (/^aidj:/.test(String(id))) {
    const voiceURL = aidjVoiceURL(id);
    if (!voiceURL) throw fail("unavailable", "这段 DJ 语音已过期，请重新打开私人 DJ");
    return { url: voiceURL, type: "mp3", quality: "standard", bitRate: 128000 };
  }
  id = trackIdentity(id).audio;
  if (!id) throw fail("unavailable", "该播客节目没有可播放的音频");
  quality = cappedQuality(quality);
  const external = await externalStream(id, quality);
  if (external) return external;
  const generation = epoch;
  const key = `${generation}:${id}:${quality}`;
  const pending = pendingStreams.get(key) || loadStream(id, quality, generation);
  pendingStreams.set(key, pending);
  try {
    const result = await pending;
    // Every waiter must recheck after resuming, including shared requests.
    if (generation !== epoch) throw new Error("账号状态已改变，请重试");
    return result;
  } catch (error) {
    // DIFM 曲目不在歌曲版权库里。先走普通取流，失败后才用频道直链，
    // 避免 DIFM 的数字 ID 与普通歌曲撞号时播错。
    const difmChannel = difmChannelOf(id);
    if (!difmChannel) throw error;
    return difmStream(id, difmChannel);
  }
  finally { if (pendingStreams.get(key) === pending) pendingStreams.delete(key); }
}

async function loadStream(id, quality, generation) {
  const level = { standard: "standard", high: "exhigh", lossless: "lossless" }[quality] || "exhigh";
  let data;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (generation !== epoch) throw new Error("账号状态已改变，请重试");
    try {
      data = await eapi("/api/song/enhance/player/url/v1", {
        ids: JSON.stringify([Number(id)]), level, encodeType: level === "lossless" ? "flac" : "mp3",
      });
      break;
    } catch (error) {
      if (![460, -460].includes(error.neteaseCode)) throw error;
      if (attempt === 1) {
        const refused = new Error(`[${error.neteaseCode}] 网易云仍拒绝播放请求，请稍后再试，并在官方客户端确认该歌曲可正常播放`);
        refused.neteaseCode = error.neteaseCode;
        throw refused;
      }
      // One delayed retry of this read only, with the same device/account and
      // quality. Never retry account mutations or turn permission failures
      // into a different source, a preview, or a lower-quality success.
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  const audio = (data.data || []).find((item) => String(item.id) === id);
  if (!audio || !audio.url || (audio.code !== undefined && audio.code !== 200) || audio.freeTrialInfo != null) {
    throw fail("unavailable", "当前账号无完整播放权限，或歌曲在当前地区不可用");
  }
  const url = new URL(secureURL(audio.url));
  if (url.protocol !== "https:" || !/^(?:[a-z0-9-]+\.)*music\.126\.net$/i.test(url.hostname)) {
    throw fail("unavailable", "网易云返回了不支持的音频地址");
  }
  const type = String(audio.type || "mp3").toLowerCase();
  if (!["mp3", "flac", "ogg", "m4a", "mp4", "aac"].includes(type)) throw fail("unavailable", "该歌曲的音频格式暂不支持");
  return {
    url: url.toString(), type, size: audio.size || 0, bitRate: audio.br || 0,
    quality: ["lossless", "hires"].includes(audio.level) ? "lossless" : audio.level === "standard" ? "standard" : "high",
    gain: audio.gain || 0, peak: audio.peak || 0,
    headers: { "User-Agent": UA, Referer: `${SITE}/` },
  };
}

// The host asks stationNext again as the queue runs out. These modes are
// NetEase's own recommendations, not a shuffle of the current local list.
function stationList() {
  const stations = [
    { id: "DEFAULT", name: "私人漫游", description: "随心听，持续推荐你可能喜欢的歌曲" },
    { id: "FAMILIAR", name: "熟悉的歌", description: "回到熟悉的旋律" },
    { id: "EXPLORE", name: "新发现", description: "探索还没听过的音乐" },
    // 心动模式走智能推荐接口并从喜欢歌单取种子，与上面三种电台模式不同。
    { id: "HEART", name: "心动模式", description: "从喜欢的音乐出发，持续生成心动推荐" },
  ].map((station, index) => ({
    ...station,
    // Older hosts replace source errors with a generic toast, so keep the
    // prerequisite visible on the station card as well.
    description: `${station.description}。需在网易云 App 中开启「个性化服务」。`,
    imageUrl: discoveryCover(index + 3),
  }));
  // 私人DJ 走自己的推荐接口，不依赖上面四个漫游电台的个性化开关；
  // 放在最后，避免改变默认点「开始」时进入的电台。
  stations.push({
    id: AIDJ_STATION, name: AIDJ_NAME,
    description: "按你的口味连续推荐，DJ 会穿插讲解",
    imageUrl: discoveryCover(0),
  });
  return stations;
}

export async function stations() {
  if (discoveryCovers === null) await discoverySection();
  return stationList();
}

// Heart mode uses NetEase's intelligence API seeded from the liked playlist,
// never the FAMILIAR radio or a local shuffle as a substitute.
function checkHeartAccount(activeSession, generation) {
  if (activeSession !== session || generation !== epoch) {
    throw new Error("账号状态已改变，请重试");
  }
}

async function startHeart(activeSession, generation, profile) {
  let likedPlaylist;
  for (let offset = 0; offset < 2000; offset += 200) {
    const data = await request("/api/user/playlist", { uid: profile.id, limit: 200, offset }, {
      session: activeSession, keepSession: true,
    });
    checkHeartAccount(activeSession, generation);
    if (!Array.isArray(data.playlist)) throw new Error("无法读取喜欢的音乐歌单");
    likedPlaylist = data.playlist.find(item => item && Number(item.specialType) === 5 &&
      String(item.creator?.userId) === profile.id);
    if (likedPlaylist) break;
    if (!data.more || data.playlist.length < 200) break;
  }
  if (!likedPlaylist) throw fail("unavailable", "未找到当前账号的喜欢歌单，暂时无法开启心动模式");
  const playlistID = idOf(likedPlaylist.id);
  const data = await request("/api/v6/playlist/detail", { id: playlistID, n: 1 }, {
    session: activeSession, keepSession: true,
  });
  checkHeartAccount(activeSession, generation);
  const playlist = data.playlist;
  if (!playlist || String(playlist.id) !== playlistID || Number(playlist.specialType) !== 5 ||
      String(playlist.creator?.userId) !== profile.id) {
    throw fail("unavailable", "无法确认当前账号的喜欢歌单");
  }
  const tracks = playlist.trackIds || playlist.tracks;
  if (!Array.isArray(tracks)) throw new Error("网易云未返回喜欢歌单的歌曲列表");
  if (!tracks.length) throw fail("unavailable", "喜欢歌单为空，请先在网易云喜欢一首歌曲");
  const seedTrack = tracks.find(track => track && /^\d+$/.test(String(track.id)) &&
    Number.isSafeInteger(Number(track.id)) && Number(track.id) > 0);
  if (!seedTrack) throw fail("unavailable", "喜欢歌单没有可用的种子歌曲");
  const seed = idOf(seedTrack.id);
  return { uid: profile.id, generation, playlistID, seed, last: seed, seen: [] };
}

async function loadHeart(activeSession, generation) {
  const profile = await requireAccount();
  checkHeartAccount(activeSession, generation);
  const state = heartState?.generation === generation && heartState.uid === profile.id
    ? heartState : await startHeart(activeSession, generation, profile);
  checkHeartAccount(activeSession, generation);
  const seen = new Set(state.seen);
  let cursor = state.last;
  // Advance over repeated batches, but do not loop indefinitely if the
  // service cannot supply a new recommendation or stops advancing its cursor.
  for (let attempt = 0; attempt < 3; attempt++) {
    const data = await eapi("/api/playmode/intelligence/list", {
      songId: cursor, startMusicId: state.seed, playlistId: state.playlistID,
      type: "fromPlayOne", count: 1,
    }, { session: activeSession, keepSession: true });
    checkHeartAccount(activeSession, generation);
    if (!Array.isArray(data.data)) throw new Error("网易云未返回有效的心动推荐列表");
    const songs = [];
    let nextCursor = cursor;
    for (const item of data.data) {
      // Removed songs can leave null entries or empty songInfo records.
      if (item == null) continue;
      if (typeof item !== "object") throw new Error("网易云返回了无效的心动推荐歌曲");
      if (item.songInfo == null) continue;
      const id = idOf(item.songInfo.id);
      nextCursor = id;
      if (!seen.has(id)) { seen.add(id); songs.push(item.songInfo); }
    }
    if (songs.length) {
      const ids = songs.map(song => idOf(song.id));
      const tracks = (await songDetails(ids, songs, { session: activeSession, keepSession: true })).map(toTrack);
      checkHeartAccount(activeSession, generation);
      heartState = { ...state, last: nextCursor, seen: [...seen].slice(-200) };
      return tracks;
    }
    // No new tracks need resolving; retain the service's cursor so the next
    // invocation does not restart at the original repeated batch.
    heartState = { ...state, last: nextCursor };
    if (nextCursor === cursor) break;
    cursor = nextCursor;
  }
  throw fail("unavailable", "网易云暂未返回新的心动推荐，请稍后重试");
}

async function heartNext() {
  const activeSession = currentSession();
  const generation = epoch;
  if (pendingHeart?.session === activeSession && pendingHeart.generation === generation) {
    return pendingHeart.promise;
  }
  const pending = { session: activeSession, generation, promise: loadHeart(activeSession, generation) };
  pendingHeart = pending;
  try { return await pending.promise; }
  finally { if (pendingHeart === pending) pendingHeart = null; }
}

export async function stationNext({ id }) {
  // 私人DJ 是持续生成模式：每批混合歌曲和主持语音，宿主播到末尾会再来要下一批。
  if (id === AIDJ_STATION) {
    await requireAccount();
    const { resources } = await aidjBatch();
    const tracks = aidjTracks(resources);
    if (!tracks.length) throw fail("unavailable", "私人 DJ暂时没有新的推荐，请稍后重试");
    return tracks;
  }
  if (id === "HEART") return heartNext();
  if (!["DEFAULT", "FAMILIAR", "EXPLORE"].includes(id)) throw fail("unsupported", "没有这个漫游模式");
  await requireAccount();
  const data = await eapi("/api/v1/radio/get", { mode: id, limit: 3 });
  const songs = data.data || [];
  if (songs.length === 0) {
    let personalizationDisabled = false;
    try {
      const preferences = await request("/api/user/setting", {}, { keepSession: true });
      personalizationDisabled = preferences.setting?.personalServiceSetting === 2;
    } catch (error) {
      // A diagnostic lookup must not turn a transient empty batch into a new
      // failure, but an expired session still needs the normal sign-in flow.
      if (error.code === "signIn") throw error;
    }
    if (personalizationDisabled) {
      throw fail("unavailable", "网易云的「个性化服务」已关闭。请在官方 App 的「设置 → 消息和隐私 → 个性化服务」中开启后重试。");
    }
  }
  return (await songDetails(songs.map(song => song.id), songs)).map(toTrack);
}
