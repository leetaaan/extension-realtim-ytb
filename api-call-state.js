// Quản lý state gọi API A / API B — Telegram chỉ khi chuyển phase (ok ↔ error).
// importScripts-safe IIFE.

(function () {
  const API_STATE_STORAGE_KEY = "apiCallState";

  const DEFAULT_SLOT = {
    phase: "ok",
    status: 0,
    message: "",
    errorCode: null,
    checkedAt: null,
  };

  let updateChain = Promise.resolve();

  function defaultState() {
    return {
      apiA: { ...DEFAULT_SLOT },
      apiB: { ...DEFAULT_SLOT },
    };
  }

  function apiKeyFromLabel(apiLabel) {
    return String(apiLabel || "").includes("API A") ? "apiA" : "apiB";
  }

  async function loadState() {
    const data = await chrome.storage.local.get({
      [API_STATE_STORAGE_KEY]: null,
      serverHealth: null,
    });

    if (data[API_STATE_STORAGE_KEY]?.apiA && data[API_STATE_STORAGE_KEY]?.apiB) {
      return data[API_STATE_STORAGE_KEY];
    }

    const state = defaultState();
    const legacy = data.serverHealth;
    if (legacy?.apiA === "down") state.apiA.phase = "error";
    if (legacy?.apiB === "down") state.apiB.phase = "error";
    return state;
  }

  async function persistState(state) {
    await chrome.storage.local.set({
      [API_STATE_STORAGE_KEY]: state,
      serverHealth: {
        apiA: state.apiA.phase === "error" ? "down" : "ok",
        apiB: state.apiB.phase === "error" ? "down" : "ok",
      },
    });
  }

  /**
   * @param {"apiA"|"apiB"} apiKey
   * @param {{ ok: boolean, status?: number, message?: string, apiLabel?: string, errorCode?: *, isTest?: boolean, forceNotify?: boolean, notifyOnTransition?: boolean }} outcome
   * @param {object} notifyDetails — context cho Telegram (activeChannels, …)
   */
  async function applyApiCallOutcomeImpl(apiKey, outcome, notifyDetails) {
    const state = await loadState();
    const prev = state[apiKey] || { ...DEFAULT_SLOT };
    const prevPhase = prev.phase === "error" ? "error" : "ok";
    const newPhase = outcome.ok ? "ok" : "error";
    const now = new Date().toISOString();
    const notifyOnTransition = outcome.notifyOnTransition !== false;

    state[apiKey] = {
      phase: newPhase,
      status: outcome.status ?? (outcome.ok ? 200 : 0),
      message: String(outcome.message || "").slice(0, 500),
      errorCode: outcome.errorCode ?? null,
      checkedAt: now,
    };

    let telegram = { sent: false, skipped: true, error: null };
    const transitioned = prevPhase !== newPhase;
    const apiLabel =
      outcome.apiLabel ||
      (apiKey === "apiA"
        ? "API A — GET realtime-view-orders"
        : "API B — POST realtime-view-data/batch");

    if (outcome.isTest) {
      if (!outcome.ok) {
        telegram = await notifyServerFailure(apiLabel, {
          ...notifyDetails,
          isTest: true,
        });
      }
      await persistState(state);
      return { apiKey, prevPhase, newPhase, transitioned, telegram };
    }

    if (outcome.forceNotify && newPhase === "error") {
      telegram = await notifyServerFailure(apiLabel, {
        ...notifyDetails,
        skipStateHealthWrite: true,
      });
    } else if (notifyOnTransition && transitioned && newPhase === "error") {
      console.warn(
        `[ApiCallState] ${apiKey}: ok → error — gửi Telegram`,
        notifyDetails.message,
      );
      telegram = await notifyServerFailure(apiLabel, {
        ...notifyDetails,
        skipStateHealthWrite: true,
      });
    } else if (notifyOnTransition && transitioned && newPhase === "ok") {
      console.warn(`[ApiCallState] ${apiKey}: error → ok`);
      await notifyServerRecovered(apiLabel, {
        ...notifyDetails,
        skipStateHealthWrite: true,
      });
    } else {
      console.warn(
        `[ApiCallState] ${apiKey}: giữ ${newPhase} — không gửi Telegram`,
        `(status=${state[apiKey].status})`,
      );
    }

    await persistState(state);
    return { apiKey, prevPhase, newPhase, transitioned, telegram };
  }

  function applyApiCallOutcome(apiKey, outcome, notifyDetails) {
    const job = updateChain.then(() =>
      applyApiCallOutcomeImpl(apiKey, outcome, notifyDetails),
    );
    updateChain = job.catch(() => {});
    return job;
  }

  function applyFromApiLabel(apiLabel, outcome, notifyDetails) {
    return applyApiCallOutcome(apiKeyFromLabel(apiLabel), outcome, notifyDetails);
  }

  /** Reset state (sau reload extension / trước khi test URL API mới). */
  async function resetAllToOk() {
    const state = defaultState();
    await persistState(state);
    console.warn("[ApiCallState] Đã reset apiA/apiB → ok");
    return state;
  }

  globalThis.ApiCallState = {
    API_STATE_STORAGE_KEY,
    KEYS: { A: "apiA", B: "apiB" },
    apiKeyFromLabel,
    loadState,
    resetAllToOk,
    applyApiCallOutcome,
    applyFromApiLabel,
  };
})();
