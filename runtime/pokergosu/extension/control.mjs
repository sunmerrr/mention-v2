/** Receiver commands require one explicit persistent-site permission grant. */
import { afterQuietHours, allowedMonitorUrl } from "./monitor.mjs";
import { boardTab, reloadBoard } from "./trial.mjs";
export const CONTROL_ALARM = "mention-pokergosu-control";
export const SITE_PERMISSION = { origins: ["https://www.pokergosu.com/*"] };
const BOARD = "https://www.pokergosu.com/free";
const SECURITY_HOLDS = new Set([
  "LOGIN_REQUIRED",
  "BOT_CHALLENGE",
  "ACCESS_DENIED",
  "RATE_LIMITED",
  "ACCOUNT_RESTRICTION_NOTICE",
  "ACCESS_RESTRICTED",
]);

export function createControl({
  chrome,
  local,
  monitor,
  show,
  now = Date.now,
  navigate = (id, url) => reloadBoard(chrome, id, url),
  settle = () => new Promise((resolve) => setTimeout(resolve, 1500)),
}) {
  let busy = false;
  const read = async (key) => (await chrome.storage.local.get(key))[key];
  const put = (key, value) => chrome.storage.local.set({ [key]: value });
  async function instance() {
    let id = await read("controlInstance");
    if (!id) {
      id = crypto.randomUUID();
      await put("controlInstance", id);
    }
    return id;
  }
  async function ack(receipt) {
    await local("/control/ack", {
      instance: await instance(),
      id: receipt.command.id,
      result: receipt.result,
    });
    await chrome.storage.local.remove("controlReceipt");
  }
  async function recover() {
    const receipt = await read("controlReceipt");
    if (!receipt) return;
    if (!receipt.result) {
      receipt.result =
        receipt.command.action === "reload" &&
        chrome.runtime.getManifest().version === receipt.command.targetVersion
          ? { ok: true, code: "RELOADED" }
          : { ok: false, code: "INTERRUPTED_UNKNOWN_NO_RETRY" };
      await put("controlReceipt", receipt);
    }
    await ack(receipt);
  }
  async function ensureTab() {
    const state = await read("monitor");
    const managed = await read("managedTabId");
    for (const id of [
      ...new Set([managed, state?.tabId].filter(Number.isInteger)),
    ]) {
      let tab;
      try {
        tab = await chrome.tabs.get(id);
      } catch {
        continue;
      }
      const lastTarget = state?.history?.at(-1)?.url;
      if (
        !allowedMonitorUrl(tab.url) ||
        (tab.url !== state?.expectedUrl &&
          tab.url !== lastTarget &&
          !(id === managed && boardTab(tab)))
      )
        continue;
      await put("managedTabId", id);
      if (!boardTab(tab)) {
        await navigate(id, BOARD);
        await settle();
        tab = await chrome.tabs.get(id);
      }
      return tab;
    }
    const created = await chrome.tabs.create({
      url: "about:blank",
      active: false,
    });
    await put("managedTabId", created.id);
    await navigate(created.id, BOARD);
    await settle();
    return chrome.tabs.get(created.id);
  }
  async function apply(command) {
    if (now() > command.expiresAt)
      return { ok: false, code: "COMMAND_EXPIRED_NO_ACTION" };
    if (command.action === "stop") {
      await put("lastManualStopRequestedAt", command.createdAt);
      await monitor.stop("USER_STOP");
      return { ok: true, code: "STOPPED" };
    }
    if (command.action === "reload") {
      if (chrome.runtime.getManifest().version === command.targetVersion)
        return { ok: true, code: "ALREADY_CURRENT" };
      await chrome.runtime.reload();
      return null; // The next worker acknowledges only after checking its version.
    }
    if (command.action === "inspect-search") {
      if (!(await chrome.permissions.contains(SITE_PERMISSION)))
        return { ok: false, code: "SITE_PERMISSION_REQUIRED" };
      const state = await read("monitor");
      const tab = state && (await chrome.tabs.get(state.tabId));
      if (!tab || !boardTab(tab))
        return { ok: false, code: "BOARD_NOT_LOADED" };
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [command.targetVersion || null],
        func: async (asset) => ({
          assets: await Promise.all(
            (asset
              ? [asset]
              : Array.from(document.querySelectorAll("script[src]")).map(
                  (e) => e.src,
                )
            )
              .filter(
                (u) =>
                  new URL(u).origin === location.origin &&
                  /^\/pokergosu\/[\w-]+\.js$/.test(new URL(u).pathname),
              )
              .slice(0, 1)
              .map(async (url) => {
                const response = await fetch(url, {
                  signal: AbortSignal.timeout(10000),
                  redirect: "error",
                });
                if (!response.ok) return { url, source: "" };
                return {
                  url,
                  source: (await response.text()).slice(0, 600000),
                };
              }),
          ),
          controls: Array.from(
            document.querySelectorAll(
              "select,input:not([type=password]):not([type=hidden]),button",
            ),
          )
            .slice(0, 60)
            .map((e) => ({
              tag: e.tagName,
              type: e.type || "",
              name: e.name || "",
              placeholder: e.getAttribute("placeholder") || "",
              label:
                e.tagName === "BUTTON"
                  ? (e.textContent || "").trim().slice(0, 100)
                  : "",
              options:
                e.tagName === "SELECT"
                  ? Array.from(e.options)
                      .slice(0, 20)
                      .map((o) => ({ value: o.value, label: o.textContent }))
                  : [],
            })),
          scripts: Array.from(document.querySelectorAll("script[src]"))
            .map((e) => e.src)
            .filter((u) => u.startsWith(`${location.origin}/`))
            .slice(0, 30),
        }),
      });
      await local("/capture", {
        operation: "search-inspection",
        page_url: BOARD,
        data: result.result,
      });
      return { ok: true, code: "SEARCH_CONTROLS_INSPECTED" };
    }
    if (!["start", "resume"].includes(command.action))
      return { ok: false, code: "UNKNOWN_COMMAND" };
    if (!(await chrome.permissions.contains(SITE_PERMISSION)))
      return { ok: false, code: "SITE_PERMISSION_REQUIRED" };
    const trial = await read("trial");
    if (trial?.status === "running")
      return { ok: false, code: "TRIAL_RUNNING" };
    const state = await read("monitor");
    if (state?.status === "running")
      return { ok: true, code: "ALREADY_RUNNING" };
    if (SECURITY_HOLDS.has(state?.reason))
      return { ok: false, code: "HUMAN_ACCESS_CHECK_REQUIRED" };
    const stoppedAt =
      (await read("lastManualStopRequestedAt")) ??
      (state?.reason === "USER_STOP" ? state.finishedAt : 0);
    if (stoppedAt >= command.createdAt)
      return { ok: false, code: "USER_STOP_SUPERSEDES_COMMAND" };
    if (afterQuietHours(now()) > now())
      return { ok: false, code: "QUIET_HOURS_NO_START" };
    const tab = await ensureTab();
    if (now() > command.expiresAt)
      return { ok: false, code: "COMMAND_EXPIRED_NO_ACTION" };
    if (((await read("lastManualStopRequestedAt")) || 0) >= command.createdAt)
      return { ok: false, code: "USER_STOP_SUPERSEDES_COMMAND" };
    await monitor.start(tab);
    const after = await read("monitor");
    return after?.status === "running"
      ? { ok: true, code: "STARTED" }
      : { ok: false, code: "START_DID_NOT_COMPLETE" };
  }
  async function poll() {
    if (busy || !(await read("localControlEnabled"))) return;
    busy = true;
    try {
      await recover();
      const permission = await chrome.permissions.contains(SITE_PERMISSION);
      if (!permission && (await read("monitor"))?.status === "running")
        await monitor.stop("SITE_PERMISSION_REVOKED");
      const reply = await local("/control/poll", {
        instance: await instance(),
        version: chrome.runtime.getManifest().version,
        permission,
        enabled: true,
      });
      const at = now();
      const state = await read("monitor");
      const previous = await read("recoveryHeartbeat") || state?.history?.at(-1)?.finishedAt || state?.startedAt;
      const idleFrom = state?.finishedAt || previous;
      if (previous && at - previous >= 3 * 3600000)
        await put("recoverySearch", { index: 0 });
      await put("recoveryHeartbeat", at);
      if (!reply.command) {
        if (state?.status === "paused" && ["TAB_CLOSED", "LOCAL_503", "LOCAL_UNAVAILABLE", "WORKER_INTERRUPTED", "LOCAL_PLAN_FAILED"].includes(state.reason)
          && permission && afterQuietHours(at) <= at && at - (await read("lastAutoResume") || 0) >= 300000) {
          if (idleFrom && at - idleFrom >= 3 * 3600000) await put("recoverySearch", { index: 0 });
          await put("lastAutoResume", at);
          await apply({ action: "resume", createdAt: at, expiresAt: at + 60000 });
        }
        return;
      }
      const command = reply.command;
      if (
        typeof command.id !== "string" ||
        !Number.isFinite(command.expiresAt) ||
        !Number.isFinite(command.createdAt) ||
        !["start", "resume", "stop", "reload", "inspect-search"].includes(
          command.action,
        )
      )
        throw new Error("INVALID_COMMAND");
      const receipt = { command, result: null };
      await put("controlReceipt", receipt);
      try {
        receipt.result = await apply(command);
      } catch {
        receipt.result = { ok: false, code: "COMMAND_EXECUTION_FAILED" };
      }
      if (receipt.result) {
        await put("controlReceipt", receipt);
        await ack(receipt);
      }
    } catch {
      await put("controlConnection", { at: now(), state: "LOCAL_UNAVAILABLE" });
    } finally {
      busy = false;
    }
  }
  async function restore() {
    if (!(await read("localControlEnabled"))) {
      await chrome.alarms.clear(CONTROL_ALARM);
      return;
    }
    await chrome.alarms.create(CONTROL_ALARM, { periodInMinutes: 0.5 });
    await poll();
  }
  // permissions.request must be invoked directly inside the native user gesture.
  async function grant(granted) {
    if (!granted) {
      await show("포커고수 지속 권한이 허용되지 않았습니다.", "!");
      return;
    }
    await put("localControlEnabled", true);
    await restore();
    await show(
      "수집 제어 연결됨. 선택한 서버에서 시작·재개할 수 있습니다.",
      "연결",
    );
  }
  async function disable() {
    await put("localControlEnabled", false);
    await chrome.alarms.clear(CONTROL_ALARM);
    await put("lastManualStopRequestedAt", now());
    await monitor.stop("USER_STOP");
    await chrome.permissions.remove(SITE_PERMISSION);
    await show("수집 제어를 해제하고 수집을 중지했습니다.", "중지");
  }
  return { poll, restore, grant, disable };
}
