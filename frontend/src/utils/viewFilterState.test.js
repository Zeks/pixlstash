// The detached Lightbox's `vfs` query param: the grid's in-memory filter and
// sort state, carried to the window and back, so the filmstrip honours the
// same view as the grid.

import { describe, it, expect, beforeEach } from "vitest";
import { setActivePinia, createPinia } from "pinia";

import {
  VIEW_STATE_QUERY,
  buildViewStateToken,
  applyViewStateToken,
} from "./viewFilterState";
import { useFilterStore } from "../stores/useFilterStore";
import { useSortStore } from "../stores/useSortStore";

beforeEach(() => {
  setActivePinia(createPinia());
});

describe("buildViewStateToken", () => {
  it("is a URL-safe token", () => {
    const filters = useFilterStore();
    filters.unscoredOnlyFilter = true;
    filters.tagFilter = ["a", "ünïcode"];
    const token = buildViewStateToken();
    expect(typeof token).toBe("string");
    expect(token.length).toBeGreaterThan(0);
    expect(token).not.toMatch(/[+/=]/);
  });

  it("uses the agreed query key", () => {
    expect(VIEW_STATE_QUERY).toBe("vfs");
  });
});

describe("applyViewStateToken", () => {
  it("round-trips the filter and sort state into fresh stores", () => {
    const filters = useFilterStore();
    const sort = useSortStore();
    filters.mediaTypeFilter = "images";
    filters.minScoreFilter = 0;
    filters.maxScoreFilter = 4;
    filters.unscoredOnlyFilter = true;
    filters.favouriteOnlyFilter = true;
    filters.tagFilter = ["keep", "ünïcode"];
    filters.tagRejectedFilter = ["drop"];
    filters.colourFilter = ["red"];
    filters.dateFromFilter = "2026-01-01";
    filters.faceBboxFilter = "with_face";
    filters.stackStateFilter = "stacked";
    filters.workflowFilter = [{ id: "w1", name: "SDXL" }];
    filters.faceClusterFilter = { cluster: 2, threshold: 0.91, label: "c" };
    sort.selectedSort = "SCORE";
    sort.selectedDescending = false;
    sort.selectedSimilarityCharacter = 7;
    sort.stackThreshold = "0.97";
    sort.randomSeed = 42;

    const token = buildViewStateToken();

    // A fresh pinia stands in for the window's own stores.
    setActivePinia(createPinia());
    expect(applyViewStateToken(token)).toBe(true);
    const f = useFilterStore();
    expect(f.mediaTypeFilter).toBe("images");
    expect(f.minScoreFilter).toBe(0);
    expect(f.maxScoreFilter).toBe(4);
    expect(f.unscoredOnlyFilter).toBe(true);
    expect(f.favouriteOnlyFilter).toBe(true);
    expect(f.tagFilter).toEqual(["keep", "ünïcode"]);
    expect(f.tagRejectedFilter).toEqual(["drop"]);
    expect(f.colourFilter).toEqual(["red"]);
    expect(f.dateFromFilter).toBe("2026-01-01");
    expect(f.faceBboxFilter).toBe("with_face");
    expect(f.stackStateFilter).toBe("stacked");
    expect(f.workflowFilter).toEqual([{ id: "w1", name: "SDXL" }]);
    expect(f.faceClusterFilter).toEqual({ cluster: 2, threshold: 0.91, label: "c" });
    const s = useSortStore();
    expect(s.selectedSort).toBe("SCORE");
    expect(s.selectedDescending).toBe(false);
    expect(s.selectedSimilarityCharacter).toBe(7);
    expect(s.stackThreshold).toBe("0.97");
    expect(s.randomSeed).toBe(42);
  });

  it("restores the defaults when the grid has no filters set", () => {
    const token = buildViewStateToken();
    setActivePinia(createPinia());
    const f = useFilterStore();
    f.unscoredOnlyFilter = true;
    applyViewStateToken(token);
    expect(f.unscoredOnlyFilter).toBe(false);
    expect(useSortStore().randomSeed).toBeNull();
  });

  it("leaves the stores alone for a missing or invalid token", () => {
    expect(applyViewStateToken(null)).toBe(false);
    expect(applyViewStateToken("!!!not-base64!!!")).toBe(false);
    const f = useFilterStore();
    f.unscoredOnlyFilter = true;
    applyViewStateToken("!!!");
    expect(f.unscoredOnlyFilter).toBe(true);
  });
});
