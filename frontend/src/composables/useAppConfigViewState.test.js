// The detached Lightbox window carries the main window's sort in its URL
// (?vfs=), applied on the first route tick before the config read lands. The
// config is the same user's but can lag a just-changed sort, so while the URL
// says it is authoritative the config must not overwrite it.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { setActivePinia, createPinia } from "pinia";

vi.mock("../api/config", () => ({
  getUserConfig: vi.fn(),
  patchUserConfig: vi.fn(async () => ({})),
}));

vi.mock("../utils/apiClient", () => ({
  isReadOnly: { value: false },
  onSessionReset: () => () => {},
}));

import { getUserConfig } from "../api/config";
import { useAppConfig } from "./useAppConfig";
import { useSortStore } from "../stores/useSortStore";
import { VIEW_STATE_QUERY, buildViewStateToken } from "../utils/viewFilterState";

// Answered, so the telemetry prompt stays out of the way.
const BASE = { telemetry_consent_prompted: true };

function urlWith(viewState) {
  const query = new URLSearchParams();
  if (viewState != null) query.set(VIEW_STATE_QUERY, viewState);
  window.history.replaceState(null, "", `/?${query.toString()}`);
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("the sort a vfs token already set", () => {
  it("is not overwritten by the server config", async () => {
    useSortStore().selectedSort = "SCORE";
    urlWith(buildViewStateToken());
    // The config still names an older sort.
    getUserConfig.mockResolvedValue({ ...BASE, sort: "DATE", descending: true });
    await useAppConfig({}).fetchConfig();
    expect(useSortStore().selectedSort).toBe("SCORE");
  });

  it("is kept together with its random seed", async () => {
    const sort = useSortStore();
    sort.selectedSort = "RANDOM";
    sort.randomSeed = 42;
    urlWith(buildViewStateToken());
    getUserConfig.mockResolvedValue({ ...BASE, sort: "RANDOM", descending: true });
    await useAppConfig({}).fetchConfig();
    expect(sort.selectedSort).toBe("RANDOM");
    // No fresh roll, no rseed inheritance: the main window's shuffle is kept.
    expect(sort.randomSeed).toBe(42);
  });

  it("still comes from the config on an ordinary load (no vfs)", async () => {
    urlWith(null);
    getUserConfig.mockResolvedValue({ ...BASE, sort: "DATE", descending: false });
    await useAppConfig({}).fetchConfig();
    expect(useSortStore().selectedSort).toBe("DATE");
    expect(useSortStore().selectedDescending).toBe(false);
  });
});
