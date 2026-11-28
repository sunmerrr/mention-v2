/** Server profiles and authenticated transport. No website access or fallback. */
export function serverEndpoint(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("서버 주소를 http:// 또는 https://로 입력해주세요.");
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw new Error("서버 주소에 계정 정보, 쿼리 또는 #을 넣을 수 없습니다.");
  if (
    url.protocol === "http:" &&
    !["127.0.0.1", "localhost"].includes(url.hostname)
  )
    throw new Error("다른 PC의 서버는 HTTPS 주소를 사용해주세요.");
  const endpoint = url.href.replace(/\/+$/, "");
  if (endpoint.length > 500) throw new Error("서버 주소가 너무 깁니다.");
  return { endpoint, permission: `${url.protocol}//${url.hostname}/*` };
}
const sessionKeys = [
  "monitor",
  "trial",
  "controlInstance",
  "controlReceipt",
  "managedTabId",
  "lastManualStopRequestedAt",
  "controlConnection",
  "localControlEnabled",
  "lastResult",
];
function tokenValue(value) {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9._~+/-]{16,2048}={0,2}$/.test(value)
  )
    throw new Error("서버에서 발급한 인증 토큰을 입력해주세요.");
  return value;
}
export function createConnections({
  chrome,
  loadDefault = async () => null,
  fetchImpl = fetch,
  makeId = () => crypto.randomUUID(),
  makeEventId = () => crypto.randomUUID(),
}) {
  async function settings() {
    const saved = (await chrome.storage.local.get("serverSettings"))
      .serverSettings;
    if (saved !== undefined && saved !== null) {
      if (
        saved.version !== 1 ||
        !Array.isArray(saved.profiles) ||
        saved.profiles.length > 10 ||
        (saved.activeId !== null && typeof saved.activeId !== "string")
      )
        throw new Error("저장된 서버 설정을 확인해주세요.");
      const ids = new Set(),
        endpoints = new Set();
      for (const p of saved.profiles) {
        if (
          !p ||
          typeof p.id !== "string" ||
          !p.id ||
          ids.has(p.id) ||
          typeof p.name !== "string" ||
          !p.name.trim() ||
          p.name.length > 80
        )
          throw new Error("저장된 서버 설정을 확인해주세요.");
        const { endpoint } = serverEndpoint(p.endpoint);
        if (endpoint !== p.endpoint || endpoints.has(endpoint))
          throw new Error("저장된 서버 설정을 확인해주세요.");
        tokenValue(p.token);
        ids.add(p.id);
        endpoints.add(endpoint);
      }
      if (saved.activeId !== null && !ids.has(saved.activeId))
        throw new Error("선택한 서버 설정을 찾을 수 없습니다.");
      return { version: 1, activeId: saved.activeId, profiles: saved.profiles };
    }
    // Optional compatibility bootstrap; configured remote profiles never read it.
    const bundled = await loadDefault();
    if (!bundled) return { version: 1, activeId: null, profiles: [] };
    const initial = {
      id: "default",
      name: "이 PC (기본)",
      endpoint: serverEndpoint(bundled.endpoint).endpoint,
      token: tokenValue(bundled.token),
    };
    return { version: 1, activeId: "default", profiles: [initial] };
  }
  const write = (value) => chrome.storage.local.set({ serverSettings: value });
  async function selected(id) {
    const state = await settings();
    const profile = state.profiles.find((p) => p.id === (id || state.activeId));
    if (!profile) throw new Error("서버를 선택해주세요.");
    return { state, profile };
  }
  async function idle() {
    const data = await chrome.storage.local.get(["monitor", "trial"]);
    if (data.monitor?.status === "running" || data.trial?.status === "running")
      throw new Error("수집을 먼저 중지한 뒤 서버를 변경해주세요.");
  }
  async function requestProfile(profile, path, body) {
    if (
      !/^\/(?:status|plan|strategy\?cycle=[1-9][0-9]{0,11}|capture|search\/plan|control\/(?:poll|ack))$/.test(
        path,
      )
    )
      throw new Error("허용되지 않은 수집 요청입니다.");
    const { endpoint, permission } = serverEndpoint(profile.endpoint);
    if (!(await chrome.permissions.contains({ origins: [permission] })))
      throw new Error("선택한 서버의 접근 권한을 허용해주세요.");
    // Submission identity only; no queue, persisted raw buffer or automatic retry.
    const submittedBody =
      body && path === "/capture" ? { ...body, eventId: makeEventId() } : body;
    const response = await fetchImpl(endpoint + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${profile.token}`,
        "Content-Type": "application/json",
        "X-Mention-Extension": chrome.runtime.id,
      },
      body: submittedBody ? JSON.stringify(submittedBody) : undefined,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const error = new Error(
        `서버 연결에 실패했습니다 (HTTP ${response.status}).`,
      );
      error.code = `LOCAL_${response.status}`;
      throw error;
    }
    return response.json();
  }
  async function test(id) {
    const { profile } = await selected(id);
    const result = await requestProfile(profile, "/status");
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error(
        "Mention 수집 서버 응답이 아닙니다. 수집용 주소를 확인해주세요.",
      );
    if (result.protocolVersion !== undefined && result.protocolVersion !== 1)
      throw new Error("지원하지 않는 수집 서버 계약 버전입니다.");
    if (
      !Number.isSafeInteger(result.threads) ||
      result.threads < 0 ||
      !Number.isSafeInteger(result.matched) ||
      result.matched < 0 ||
      result.matched > result.threads
    )
      throw new Error(
        "Mention 수집 서버 응답이 아닙니다. 수집용 주소를 확인해주세요.",
      );
    return { threads: result.threads, matched: result.matched };
  }
  async function state() {
    const value = await settings();
    const jobs = await chrome.storage.local.get([
      "monitor",
      "trial",
      "localControlEnabled",
    ]);
    return {
      activeId: value.activeId,
      profiles: value.profiles.map(({ token, ...p }) => ({
        ...p,
        hasToken: !!token,
      })),
      running:
        jobs.monitor?.status === "running" || jobs.trial?.status === "running",
      controlEnabled: !!jobs.localControlEnabled,
    };
  }
  async function save(input) {
    const value = await settings();
    const old = input.id ? value.profiles.find((p) => p.id === input.id) : null;
    if (input.id && !old) throw new Error("서버 설정을 찾을 수 없습니다.");
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 80)
      throw new Error("서버 이름을 80자 이내로 입력해주세요.");
    const endpoint = serverEndpoint(input.endpoint).endpoint;
    if (value.profiles.some((p) => p.endpoint === endpoint && p.id !== old?.id))
      throw new Error("이미 등록된 서버 주소입니다.");
    if (old?.id === value.activeId && endpoint !== old.endpoint)
      throw new Error("사용 중인 서버 주소는 새 서버로 등록해주세요.");
    const token = input.token
      ? tokenValue(input.token)
      : old?.endpoint === endpoint
        ? old.token
        : tokenValue(input.token);
    if (old?.id === value.activeId && token !== old.token) await idle();
    if (!old && value.profiles.length >= 10)
      throw new Error("서버는 최대 10개까지 등록할 수 있습니다.");
    const profile = { id: old?.id || makeId(), name, endpoint, token };
    if (old)
      value.profiles = value.profiles.map((p) =>
        p.id === old.id ? profile : p,
      );
    else value.profiles.push(profile);
    if (old && old.endpoint !== endpoint) {
      const saved = await chrome.storage.local.get("serverSessions");
      const sessions = saved.serverSessions || {};
      // Keep old evidence under its prior destination; never restore it to a new URL.
      if (sessions[old.id]) {
        sessions[`retired:${makeId()}`] = sessions[old.id];
        delete sessions[old.id];
        await chrome.storage.local.set({ serverSessions: sessions });
      }
    }
    await write(value);
    return { id: profile.id, ...(await state()) };
  }
  async function activate(id) {
    const { state: value, profile } = await selected(id);
    if (id === value.activeId) return state();
    await idle();
    await test(id); // Validate this exact saved destination before committing selection.
    const data = await chrome.storage.local.get([
      ...sessionKeys,
      "serverSessions",
    ]);
    const sessions = data.serverSessions || {};
    const previous = value.profiles.find((p) => p.id === value.activeId);
    const previousValues = Object.fromEntries(
      sessionKeys
        .filter((k) => data[k] !== undefined && data[k] !== null)
        .map((k) => [k, data[k]]),
    );
    if (previous)
      sessions[previous.id] = {
        endpoint: previous.endpoint,
        values: previousValues,
      };
    else if (Object.keys(previousValues).length)
      sessions[`unassigned:${makeId()}`] = {
        endpoint: null,
        values: previousValues,
      };
    const restored =
      sessions[id]?.endpoint === profile.endpoint ? sessions[id].values : {};
    if (
      restored.monitor?.status === "running" ||
      restored.trial?.status === "running"
    )
      throw new Error("저장된 서버 수집 상태를 먼저 확인해주세요.");
    await chrome.alarms.clear("mention-pokergosu-monitor");
    await chrome.alarms.clear("mention-pokergosu-trial");
    await chrome.alarms.clear("mention-pokergosu-control");
    value.activeId = id;
    // A new destination cannot execute queued control commands until explicitly enabled.
    await chrome.storage.local.set({
      serverSessions: sessions,
      ...Object.fromEntries(sessionKeys.map((key) => [key, null])),
      ...restored,
      localControlEnabled: false,
      serverSettings: value,
    });
    return state();
  }
  async function remove(id) {
    const value = await settings();
    if (id === "default" || id === value.activeId)
      throw new Error("기본 서버와 사용 중인 서버는 삭제할 수 없습니다.");
    value.profiles = value.profiles.filter((p) => p.id !== id);
    await write(value);
    return state();
  }
  return {
    state,
    save,
    activate,
    remove,
    test,
    request: async (path, body) =>
      requestProfile((await selected()).profile, path, body),
  };
}
